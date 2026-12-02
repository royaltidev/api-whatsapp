const test = require('node:test');
const assert = require('node:assert/strict');
const { consultarHistorico } = require('../lib/historico-contato');

const TEL = '5577999990000';
const chatCom = (msgs, chamadas = {}) => ({
  fetchMessages: async (opcoes) => { chamadas.opcoes = opcoes; return msgs; },
});
const falso = (msgs, { id = `${TEL}@c.us`, chamadas = {} } = {}) => ({
  getNumberId: async (numero) => { chamadas.numero = numero; return id ? { _serialized: id } : null; },
  getChatById: async (chatId) => { chamadas.chatId = chatId; return chatCom(msgs, chamadas); },
});
const travado = () => ({ getNumberId: () => new Promise(() => {}) });

test('recebida torna conhecido', async () => assert.deepEqual(
  await consultarHistorico(falso([{ fromMe: false, type: 'chat', timestamp: 1700000000 }]), TEL),
  { conhecido: true, ultima_recebida_em: '2023-11-14T22:13:20.000Z' }));

test('só enviada ou só sistema não torna conhecido', async () => {
  for (const m of [{ fromMe: true, type: 'chat', timestamp: 1 }, { fromMe: false, type: 'e2e_notification', timestamp: 1 }]) {
    assert.deepEqual(await consultarHistorico(falso([m]), TEL), { conhecido: false, ultima_recebida_em: null });
  }
});

test('usa a recebida mais recente e ignora sistema e enviadas', async () => {
  const msgs = [
    { fromMe: false, type: 'chat', timestamp: 1700000000 },
    { fromMe: false, type: 'ptt', timestamp: 1700000500 },
    { fromMe: false, type: 'gp2', timestamp: 1700009999 },
    { fromMe: true, type: 'chat', timestamp: 1700009999 },
  ];
  assert.equal((await consultarHistorico(falso(msgs), TEL)).ultima_recebida_em, '2023-11-14T22:21:40.000Z');
});

test('pede só as recebidas, limitadas a 50, e nunca devolve texto', async () => {
  const chamadas = {};
  const r = await consultarHistorico(falso([{ fromMe: false, type: 'chat', body: 'segredo', timestamp: 1700000000 }], { chamadas }), TEL);
  assert.deepEqual(chamadas.opcoes, { limit: 50, fromMe: false });
  assert.deepEqual(Object.keys(r), ['conhecido', 'ultima_recebida_em']);
});

test('número fora do WhatsApp ou conversa inexistente não é conhecido', async () => {
  const vazio = { conhecido: false, ultima_recebida_em: null };
  assert.deepEqual(await consultarHistorico(falso([], { id: null }), TEL), vazio);
  const semConversa = { getNumberId: async () => ({ _serialized: `${TEL}@c.us` }), getChatById: async () => undefined };
  assert.deepEqual(await consultarHistorico(semConversa, TEL), vazio);
});

test('normaliza o telefone e acrescenta o DDI 55 quando falta', async () => {
  const chamadas = {};
  await consultarHistorico(falso([], { chamadas }), '(77) 99999-0000');
  assert.equal(chamadas.numero, TEL);
  await consultarHistorico(falso([], { chamadas }), '7733334444');
  assert.equal(chamadas.numero, '557733334444');
});

test('id @lid devolvido pelo getNumberId é usado na conversa', async () => {
  const chamadas = {};
  const r = await consultarHistorico(falso([{ fromMe: false, type: 'chat', timestamp: 1700000000 }], { id: '98765432100@lid', chamadas }), TEL);
  assert.equal(chamadas.chatId, '98765432100@lid');
  assert.equal(r.conhecido, true);
});

test('conversa @lid inexistente tenta o chat @c.us do telefone', async () => {
  const consultados = [];
  const client = {
    getNumberId: async () => ({ _serialized: '98765432100@lid' }),
    getChatById: async (id) => { consultados.push(id); return id.endsWith('@c.us') ? chatCom([{ fromMe: false, type: 'chat', timestamp: 1700000000 }]) : undefined; },
  };
  assert.equal((await consultarHistorico(client, TEL)).conhecido, true);
  assert.deepEqual(consultados, ['98765432100@lid', `${TEL}@c.us`]);
});

test('erros', async () => {
  await assert.rejects(consultarHistorico(null, TEL), { statusCode: 409 });
  await assert.rejects(consultarHistorico(falso([]), 'abc'), { statusCode: 400 });
  await assert.rejects(consultarHistorico(travado(), TEL, { timeoutMs: 20 }), { statusCode: 504 });
});

test('telefone inválido vence a falta de conexão (400 antes de 409)', async () => {
  for (const ruim of ['', 'abc', '123', '12345678901234', '55779999x0000', null, 42, undefined]) {
    await assert.rejects(consultarHistorico(null, ruim), { statusCode: 400 });
  }
});

test('conversa @lid vazia não esconde o histórico do telefone', async () => {
  const client = {
    getNumberId: async () => ({ _serialized: '98765432100@lid' }),
    getChatById: async (id) => chatCom(id.endsWith('@lid') ? [] : [{ fromMe: false, type: 'chat', timestamp: 1700000000 }]),
  };
  assert.equal((await consultarHistorico(client, TEL)).conhecido, true);
});
