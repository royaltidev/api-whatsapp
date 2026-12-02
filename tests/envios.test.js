const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validarEnvio, criarRegistroEnvios, executarEnvio, processarEnvio } = require('../lib/envios');

function pastaTemporaria(t) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'envios-teste-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  return pasta;
}
const OGG = 'audio/ogg';
const MIDIA = { midiaBase64: 'b2xh', midiaMime: 'image/png', midiaNome: 'a.png' };
const ID_MSG = 'false_5511999999999@c.us_3EB0ABCDEF123456';

test('validarEnvio mantém o contrato legado', () => {
  const ok = validarEnvio({ telefone: '5577999990000', texto: 'oi' });
  assert.equal(ok.ok, true);
  assert.equal(ok.dados.referencia, null);
  assert.equal(ok.dados.voz, false);
  assert.equal(ok.dados.midia, null);
  assert.deepEqual(validarEnvio({ texto: 'oi' }), { ok: false, erro: 'Informe telefone e texto' });
  assert.deepEqual(validarEnvio({ telefone: '5577999990000' }), { ok: false, erro: 'Informe telefone e texto' });
  assert.deepEqual(validarEnvio(undefined), { ok: false, erro: 'Informe telefone e texto' });
  // imagemBase64 legada continua exigindo texto (legenda).
  assert.equal(validarEnvio({ telefone: '1', imagemBase64: 'b2xh', imagemMime: 'image/png' }).ok, false);
  const legado = validarEnvio({ telefone: '1', texto: 'x', imagemBase64: 'b2xh', imagemMime: 'image/png', imagemNome: 'f.png' });
  assert.deepEqual(legado.dados.imagem, { base64: 'b2xh', mimetype: 'image/png', nome: 'f.png' });
});

test('validarEnvio aceita mídia sem texto e valida os campos novos', () => {
  const comMidia = validarEnvio({ telefone: '1', ...MIDIA });
  assert.equal(comMidia.ok, true);
  assert.deepEqual(comMidia.dados.midia, { base64: 'b2xh', mimetype: 'image/png', nome: 'a.png' });
  assert.equal(comMidia.dados.texto, null);
  assert.equal(validarEnvio({ telefone: '1', midiaBase64: 'b2xh' }).ok, false, 'sem midiaMime');
  assert.equal(validarEnvio({ telefone: '1', midiaBase64: '', midiaMime: 'image/png' }).ok, false);
  assert.equal(validarEnvio({ telefone: '1', midiaBase64: 42, midiaMime: 'image/png' }).ok, false);
  assert.equal(validarEnvio({ telefone: '1', midiaBase64: 'b2xh', midiaMime: 'sem barra' }).ok, false);

  for (const ruim of ['', 'a b', 'a/b', 'x'.repeat(81), 123, {}, 'ação']) {
    assert.equal(validarEnvio({ telefone: '1', texto: 'x', referencia: ruim }).ok, false, String(ruim));
  }
  for (const boa of ['a', 'abc_-1', 'X'.repeat(80)]) {
    assert.equal(validarEnvio({ telefone: '1', texto: 'x', referencia: boa }).dados.referencia, boa);
  }

  assert.equal(validarEnvio({ telefone: '1', texto: 'x', responderA: ID_MSG }).dados.responderA, ID_MSG);
  assert.equal(validarEnvio({ telefone: '1', texto: 'x', responderA: '../etc' }).ok, false);
  assert.equal(validarEnvio({ telefone: '1', texto: 'x', responderA: 5 }).ok, false);
});

test('validarEnvio: voz exige audio/ogg, mídia, booleano e ausência de texto', () => {
  assert.equal(validarEnvio({ telefone: '1', voz: true, midiaBase64: 'b2xh', midiaMime: OGG }).dados.voz, true);
  assert.equal(validarEnvio({ telefone: '1', voz: true, midiaBase64: 'b2xh', midiaMime: 'audio/ogg; codecs=opus' }).ok, true);
  assert.equal(validarEnvio({ telefone: '1', voz: true, midiaBase64: 'b2xh', midiaMime: 'audio/mpeg' }).ok, false);
  assert.equal(validarEnvio({ telefone: '1', voz: true, texto: 'x' }).ok, false, 'sem mídia');
  assert.equal(validarEnvio({ telefone: '1', voz: true, texto: 'x', midiaBase64: 'b2xh', midiaMime: OGG }).ok, false, 'voz não leva texto');
  assert.equal(validarEnvio({ telefone: '1', voz: 'sim', midiaBase64: 'b2xh', midiaMime: OGG }).ok, false);
  assert.equal(validarEnvio({ telefone: '1', voz: false, texto: 'x' }).dados.voz, false);
});

test('registro: reserva, repete, libera e expira em 48 h', (t) => {
  const arquivo = path.join(pastaTemporaria(t), 'cli', 'envios.json');
  let agora = 1_000_000;
  const registro = criarRegistroEnvios({ arquivo, agora: () => agora });
  assert.deepEqual(registro.reservar('ref-1'), { tipo: 'nova' });
  assert.deepEqual(registro.reservar('ref-1'), { tipo: 'em_envio' });
  registro.concluir('ref-1', { mensagem_id: 'm1', em: '2026-12-02T10:00:00.000Z' });
  assert.deepEqual(registro.reservar('ref-1'), { tipo: 'repetida', resposta: { mensagem_id: 'm1', em: '2026-12-02T10:00:00.000Z' } });

  assert.deepEqual(registro.reservar('ref-2'), { tipo: 'nova' });
  registro.liberar('ref-2');
  assert.deepEqual(registro.reservar('ref-2'), { tipo: 'nova' }, 'falha apaga a reserva');

  agora += 48 * 3600 * 1000 - 1;
  assert.equal(registro.reservar('ref-1').tipo, 'repetida');
  agora += 2;
  assert.equal(registro.reservar('ref-1').tipo, 'nova');
});

test('registro persiste em disco (0600, atômico) e reserva sem resultado vira desconhecida após reinício', (t) => {
  const arquivo = path.join(pastaTemporaria(t), 'cli', 'envios.json');
  const antes = criarRegistroEnvios({ arquivo });
  antes.reservar('pendente');
  antes.reservar('pronta');
  antes.concluir('pronta', { mensagem_id: 'm9', em: '2026-12-02T10:00:00.000Z' });
  assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(arquivo)), ['envios.json'], 'sem .tmp sobrando');

  const depois = criarRegistroEnvios({ arquivo });
  assert.deepEqual(depois.reservar('pendente'), { tipo: 'desconhecido' });
  assert.equal(depois.reservar('pronta').tipo, 'repetida');
  assert.deepEqual(depois.reservar('outra'), { tipo: 'nova' });
});

test('registro com arquivo corrompido recomeça vazio sem derrubar o envio', (t) => {
  const pasta = pastaTemporaria(t);
  const arquivo = path.join(pasta, 'envios.json');
  fs.writeFileSync(arquivo, '{quebrado');
  const registro = criarRegistroEnvios({ arquivo });
  assert.deepEqual(registro.reservar('a'), { tipo: 'nova' });
  assert.ok(fs.readdirSync(pasta).some((nome) => nome.startsWith('envios.json.corrompido')));
});

test('registro encerrado não volta a gravar em disco', (t) => {
  const pasta = pastaTemporaria(t);
  const arquivo = path.join(pasta, 'cli', 'envios.json');
  const registro = criarRegistroEnvios({ arquivo });
  registro.reservar('a');
  fs.rmSync(path.dirname(arquivo), { recursive: true });
  registro.encerrar();
  registro.concluir('a', { mensagem_id: 'm', em: 'x' });
  assert.equal(fs.existsSync(path.dirname(arquivo)), false);
});

test('executarEnvio: texto puro chama sendMessage com dois argumentos (como antes)', async () => {
  const chamadas = [];
  const client = { sendMessage: async (...args) => { chamadas.push(args); return { id: { _serialized: 'true_x_1' }, timestamp: 1790000000 }; } };
  const r = await executarEnvio(client, '5577@c.us', { texto: 'oi' });
  assert.deepEqual(chamadas, [['5577@c.us', 'oi']]);
  assert.deepEqual(r, { mensagem_id: 'true_x_1', em: new Date(1790000000 * 1000).toISOString() });
});

test('executarEnvio: legenda, resposta e nota de voz', async () => {
  const chamadas = [];
  const client = { sendMessage: async (...args) => { chamadas.push(args); return { id: { _serialized: 'true_x_2' }, timestamp: 1790000000 }; } };
  const media = { mimetype: 'image/png', data: 'b2xh' };
  await executarEnvio(client, 'c', { texto: 'legenda', media });
  await executarEnvio(client, 'c', { texto: null, media });
  await executarEnvio(client, 'c', { texto: 'oi', responderA: ID_MSG });
  await executarEnvio(client, 'c', { texto: null, media: { mimetype: OGG, data: 'b2xh' }, voz: true });
  assert.deepEqual(chamadas[0], ['c', media, { caption: 'legenda' }]);
  assert.deepEqual(chamadas[1], ['c', media], 'mídia sem texto não leva legenda');
  assert.deepEqual(chamadas[2], ['c', 'oi', { quotedMessageId: ID_MSG }]);
  assert.deepEqual(chamadas[3][2], { sendAudioAsVoice: true });
});

function conexaoFalsa(comportamento) {
  const chamadas = [];
  return {
    chamadas,
    obterConexao: async () => ({
      enviarMensagem: async (...args) => {
        chamadas.push(args);
        return comportamento ? comportamento(args, chamadas.length) : { mensagem_id: `true_x_${chamadas.length}`, em: '2026-12-02T10:00:00.000Z' };
      },
    }),
  };
}

test('processarEnvio sem referencia mantém {ok:true} e acrescenta mensagem_id e em', async (t) => {
  const registro = criarRegistroEnvios({ arquivo: path.join(pastaTemporaria(t), 'e.json') });
  const { chamadas, obterConexao } = conexaoFalsa();
  const r = await processarEnvio({ body: { telefone: '5577999990000', texto: 'oi' }, registro, obterConexao });
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true, mensagem_id: 'true_x_1', em: '2026-12-02T10:00:00.000Z' });
  assert.deepEqual(chamadas[0].slice(0, 3), ['5577999990000', 'oi', undefined]);
  const invalido = await processarEnvio({ body: { texto: 'oi' }, registro, obterConexao });
  assert.deepEqual([invalido.status, invalido.corpo], [400, { erro: 'Informe telefone e texto' }]);
});

test('processarEnvio: mesma referencia não reenvia e devolve repetida:true', async (t) => {
  const registro = criarRegistroEnvios({ arquivo: path.join(pastaTemporaria(t), 'e.json') });
  const { chamadas, obterConexao } = conexaoFalsa();
  const body = { telefone: '5577999990000', texto: 'oi', referencia: 'tkt-1' };
  const primeira = await processarEnvio({ body, registro, obterConexao });
  const segunda = await processarEnvio({ body, registro, obterConexao });
  assert.equal(chamadas.length, 1);
  assert.deepEqual(primeira.corpo, { ok: true, mensagem_id: 'true_x_1', em: '2026-12-02T10:00:00.000Z' });
  assert.deepEqual(segunda.corpo, { ok: true, mensagem_id: 'true_x_1', em: '2026-12-02T10:00:00.000Z', repetida: true });
  assert.equal(segunda.status, 200);
});

test('processarEnvio: referencia ainda em envio devolve 409 e a falha apaga a reserva', async (t) => {
  const registro = criarRegistroEnvios({ arquivo: path.join(pastaTemporaria(t), 'e.json') });
  let liberar;
  const trava = new Promise((resolver) => { liberar = resolver; });
  const { obterConexao } = conexaoFalsa(async () => { await trava; throw Object.assign(new Error('WhatsApp fora'), { statusCode: 503 }); });
  const body = { telefone: '5577999990000', texto: 'oi', referencia: 'tkt-2' };
  const emVoo = processarEnvio({ body, registro, obterConexao });
  await new Promise((resolver) => setImmediate(resolver));
  const concorrente = await processarEnvio({ body, registro, obterConexao });
  assert.equal(concorrente.status, 409);
  assert.equal(concorrente.corpo.codigo, undefined);
  liberar();
  const falha = await emVoo;
  assert.deepEqual([falha.status, falha.corpo], [503, { erro: 'WhatsApp fora' }]);
  const nova = conexaoFalsa();
  const retentativa = await processarEnvio({ body, registro, obterConexao: nova.obterConexao });
  assert.equal(retentativa.status, 200);
  assert.equal(nova.chamadas.length, 1);
});

test('processarEnvio: após reinício, reserva sem resultado devolve 409 resultado_desconhecido', async (t) => {
  const arquivo = path.join(pastaTemporaria(t), 'e.json');
  criarRegistroEnvios({ arquivo }).reservar('tkt-3');
  const registro = criarRegistroEnvios({ arquivo });
  const { chamadas, obterConexao } = conexaoFalsa();
  const r = await processarEnvio({ body: { telefone: '1', texto: 'oi', referencia: 'tkt-3' }, registro, obterConexao });
  assert.equal(r.status, 409);
  assert.equal(r.corpo.codigo, 'resultado_desconhecido');
  assert.equal(typeof r.corpo.erro, 'string');
  assert.equal(chamadas.length, 0);
});

test('processarEnvio nunca grava base64 de mídia no envios.json', async (t) => {
  const arquivo = path.join(pastaTemporaria(t), 'e.json');
  const registro = criarRegistroEnvios({ arquivo });
  const base64 = Buffer.from('conteudo-secreto-da-midia'.repeat(50)).toString('base64');
  const { obterConexao } = conexaoFalsa();
  const r = await processarEnvio({ body: { telefone: '1', referencia: 'tkt-4', midiaBase64: base64, midiaMime: 'image/png' }, registro, obterConexao });
  assert.equal(r.status, 200);
  const conteudo = fs.readFileSync(arquivo, 'utf8');
  assert.ok(!conteudo.includes(base64.slice(0, 40)));
  assert.ok(conteudo.includes('tkt-4'));
});

test('processarEnvio repassa mídia, voz e responderA à conexão', async (t) => {
  const registro = criarRegistroEnvios({ arquivo: path.join(pastaTemporaria(t), 'e.json') });
  const { chamadas, obterConexao } = conexaoFalsa();
  await processarEnvio({ body: { telefone: '1', voz: true, midiaBase64: 'b2xh', midiaMime: OGG, responderA: ID_MSG }, registro, obterConexao });
  const [telefone, texto, imagem, opcoes] = chamadas[0];
  assert.equal(telefone, '1');
  assert.equal(texto, null);
  assert.equal(imagem, undefined);
  assert.deepEqual(opcoes, { midia: { base64: 'b2xh', mimetype: OGG, nome: undefined }, voz: true, responderA: ID_MSG });
});
