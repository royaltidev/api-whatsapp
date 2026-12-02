const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { criarFilaWebhooks, ATRASOS_FILA_MS } = require('../lib/fila-webhooks');

function pastaTemporaria(t) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'fila-teste-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  return pasta;
}

// Relógio e agendador falsos: o teste decide quando o tempo anda.
function ambiente(t, extras = {}) {
  const arquivo = path.join(pastaTemporaria(t), 'cli', 'webhook-fila.json');
  const relogio = { agora: 1_800_000_000_000 };
  const agendados = [];
  const base = {
    arquivo,
    agora: () => relogio.agora,
    agendar: (fn, ms) => { const tarefa = { fn, ms, ativo: true }; agendados.push(tarefa); return tarefa; },
    cancelar: (tarefa) => { if (tarefa) { tarefa.ativo = false; tarefa.cancelado = true; } },
  };
  const disparar = async (ms) => {
    const tarefa = [...agendados].reverse().find((item) => item.ativo);
    assert.ok(tarefa, 'deveria haver um reenvio agendado');
    relogio.agora += ms ?? tarefa.ms;
    tarefa.ativo = false;
    await tarefa.fn();
  };
  return { arquivo, relogio, agendados, disparar, opcoes: { ...base, ...extras } };
}
const pausa = () => new Promise((resolver) => setImmediate(resolver));

test('grava em disco (0600) antes de entregar e remove depois do 2xx', async (t) => {
  const { arquivo, opcoes } = ambiente(t);
  let visto = null;
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async (item) => {
    visto = JSON.parse(fs.readFileSync(arquivo, 'utf8')).map((i) => i.id);
    assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
    return { ok: true };
  } });
  const id = fila.enfileirar('mensagem_recebida', { a: 1 });
  await fila.processar();
  assert.deepEqual(visto, [id]);
  assert.deepEqual(JSON.parse(fs.readFileSync(arquivo, 'utf8')), []);
  assert.deepEqual(fs.readdirSync(path.dirname(arquivo)), ['webhook-fila.json']);
});

test('entrega na ordem e um por vez; o primeiro com falha segura os demais', async (t) => {
  const { opcoes, disparar } = ambiente(t);
  const ordem = [];
  let simultaneas = 0;
  let maxSimultaneas = 0;
  let falhar = true;
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async (item) => {
    simultaneas++; maxSimultaneas = Math.max(maxSimultaneas, simultaneas);
    await pausa();
    simultaneas--;
    ordem.push(item.dados.n);
    if (item.dados.n === 1 && falhar) { falhar = false; return { ok: false, erro: 'Webhook respondeu 503' }; }
    return { ok: true };
  } });
  fila.enfileirar('mensagem_recebida', { n: 1 });
  fila.enfileirar('mensagem_recebida', { n: 2 });
  fila.enfileirar('conexao', { n: 3 });
  await fila.processar();
  assert.deepEqual(ordem, [1], '2 e 3 esperam o 1');
  assert.equal(fila.tamanho(), 3);
  await disparar();
  await fila.processar();
  assert.deepEqual(ordem, [1, 1, 2, 3]);
  assert.equal(fila.tamanho(), 0);
  assert.equal(maxSimultaneas, 1);
});

test('reenvia com 2 s, 10 s, 30 s, 2 min e depois 10 min, sempre com o mesmo id', async (t) => {
  assert.deepEqual(ATRASOS_FILA_MS, [2000, 10000, 30000, 120000, 600000]);
  const { opcoes, disparar, agendados } = ambiente(t);
  const ids = [];
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async (item) => { ids.push(item.id); return { ok: false, erro: 'x' }; } });
  const id = fila.enfileirar('mensagem_recebida', {});
  await fila.processar();
  for (let i = 0; i < 6; i++) { await disparar(); await fila.processar(); }
  assert.deepEqual(agendados.filter((a) => !a.cancelado).map((a) => a.ms), [2000, 10000, 30000, 120000, 600000, 600000, 600000]);
  assert.equal(ids.length, 7);
  assert.ok(ids.every((x) => x === id));
});

test('4xx definitivo descarta e segue; falha transitória mantém', async (t) => {
  const { opcoes } = ambiente(t);
  const vistos = [];
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async (item) => {
    vistos.push(item.dados.n);
    return item.dados.n === 1 ? { ok: false, definitivo: true, erro: 'Webhook respondeu 401' } : { ok: true };
  } });
  fila.enfileirar('mensagem_recebida', { n: 1 });
  fila.enfileirar('mensagem_recebida', { n: 2 });
  await fila.processar();
  assert.deepEqual(vistos, [1, 2]);
  assert.equal(fila.tamanho(), 0);
});

test('tentar que lança erro conta como falha transitória', async (t) => {
  const { opcoes, agendados } = ambiente(t);
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async () => { throw new Error('boom'); } });
  fila.enfileirar('mensagem_recebida', {});
  await fila.processar();
  assert.equal(fila.tamanho(), 1);
  assert.equal(agendados.at(-1).ms, 2000);
});

test('descarta item com mais de 72 h', async (t) => {
  const { opcoes, relogio } = ambiente(t);
  let chamadas = 0;
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async () => { chamadas++; return { ok: false, erro: 'x' }; } });
  fila.enfileirar('mensagem_recebida', {});
  await fila.processar();
  assert.equal(chamadas, 1);
  relogio.agora += 72 * 3600 * 1000;
  await fila.processar();
  assert.equal(fila.tamanho(), 0);
  assert.equal(chamadas, 1);
});

test('teto de itens descarta mensagem_ack antes dos demais', async (t) => {
  const { opcoes } = ambiente(t);
  const fila = criarFilaWebhooks({ ...opcoes, teto: 3, tentar: async () => ({ ok: false, erro: 'x' }) });
  fila.enfileirar('mensagem_recebida', { n: 1 });
  fila.enfileirar('mensagem_ack', { n: 2 });
  fila.enfileirar('mensagem_recebida', { n: 3 });
  await fila.processar();
  fila.enfileirar('mensagem_recebida', { n: 4 });
  assert.deepEqual(fila.itens().map((i) => i.dados.n), [1, 3, 4], 'o ack saiu');
  fila.enfileirar('mensagem_ack', { n: 5 });
  assert.deepEqual(fila.itens().map((i) => i.dados.n), [1, 3, 4], 'o ack novo não ocupa o lugar de mensagem');
  fila.enfileirar('conexao', { n: 6 });
  assert.deepEqual(fila.itens().map((i) => i.dados.n), [3, 4, 6], 'sem ack, sai o mais antigo que não está em tentativa');
  assert.equal(JSON.parse(fs.readFileSync(opcoes.arquivo, 'utf8')).length, 3);
});

test('retoma no boot, mantendo ids, ordem e contagem de tentativas', async (t) => {
  const { opcoes, relogio } = ambiente(t);
  const primeira = criarFilaWebhooks({ ...opcoes, tentar: async () => ({ ok: false, erro: 'x' }) });
  const a = primeira.enfileirar('mensagem_recebida', { n: 1 });
  const b = primeira.enfileirar('mensagem_ack', { n: 2 });
  await primeira.processar();
  primeira.encerrar();

  relogio.agora += 60_000;
  const recebidos = [];
  const segunda = criarFilaWebhooks({ ...opcoes, tentar: async (item) => { recebidos.push([item.id, item.tentativas]); return { ok: true }; } });
  await segunda.retomar();
  assert.deepEqual(recebidos, [[a, 1], [b, 0]]);
  assert.equal(segunda.tamanho(), 0);
});

test('arquivo corrompido vai para quarentena e a fila recomeça vazia', async (t) => {
  const { arquivo, opcoes } = ambiente(t);
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, '[{quebrado');
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async () => ({ ok: true }) });
  await fila.retomar();
  assert.equal(fila.tamanho(), 0);
  assert.ok(fs.readdirSync(path.dirname(arquivo)).some((nome) => nome.startsWith('webhook-fila.json.corrompido')));
});

test('limpar esvazia a fila, inclusive durante uma tentativa; encerrar não grava mais', async (t) => {
  const { arquivo, opcoes } = ambiente(t);
  let destravar;
  const fila = criarFilaWebhooks({ ...opcoes, tentar: () => new Promise((resolver) => { destravar = () => resolver({ ok: false, erro: 'x' }); }) });
  fila.enfileirar('mensagem_recebida', {});
  const andamento = fila.processar();
  await pausa();
  fila.limpar();
  destravar();
  await andamento;
  assert.equal(fila.tamanho(), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(arquivo, 'utf8')), []);

  fs.rmSync(path.dirname(arquivo), { recursive: true });
  fila.encerrar();
  fila.enfileirar('mensagem_recebida', {});
  assert.equal(fs.existsSync(path.dirname(arquivo)), false);
});

test('o payload entregue contém só o necessário (sem mídia em base64)', async (t) => {
  const { arquivo, opcoes } = ambiente(t);
  const fila = criarFilaWebhooks({ ...opcoes, tentar: async () => ({ ok: false, erro: 'x' }) });
  fila.enfileirar('mensagem_recebida', { mensagem_id: 'x', tem_midia: true });
  await fila.processar();
  const [item] = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  assert.deepEqual(Object.keys(item).sort(), ['criado_em', 'dados', 'evento', 'id', 'proxima_em', 'tentativas']);
});
