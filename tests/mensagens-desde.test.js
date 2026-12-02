const test = require('node:test');
const assert = require('node:assert/strict');
const { listarMensagensDesde } = require('../lib/mensagem-recebida');

const msg = (id, timestamp, extra = {}) => ({ id: { _serialized: id }, timestamp, type: 'chat', body: `texto ${id}`, ...extra });
const chat = (timestamp, mensagens, quebrar = false) => ({
  timestamp,
  fetchMessages: async ({ limit }) => { if (quebrar) throw new Error('falha'); return mensagens.slice(-limit); },
});
const client = (chats) => ({ getChats: async () => chats, getContactLidAndPhone: async () => [] });

test('devolve o formato v2 das conversas com atividade desde o instante, em ordem cronológica', async () => {
  const c = client([
    chat(1790000500, [msg('b1', 1790000100, { from: '5577911110000@c.us' }), msg('b2', 1790000500, { fromMe: true, to: '5577911110000@c.us' })]),
    chat(1790000300, [msg('a1', 1790000300, { from: '5577922220000@c.us' })]),
    chat(1789999000, [msg('velha', 1789999000, { from: '5577933330000@c.us' })]),
  ]);
  const lista = await listarMensagensDesde(c, { desde: 1790000000, limite: 200 });
  assert.deepEqual(lista.map((m) => m.mensagem_id), ['b1', 'a1', 'b2']);
  assert.equal(lista[0].versao, 2);
  assert.equal(lista[0].direcao, 'recebida');
  assert.equal(lista[2].direcao, 'enviada');
  assert.equal(lista[0].em, new Date(1790000100 * 1000).toISOString());
});

test('ignora mensagens anteriores a desde dentro da conversa, tipos de sistema e conversa que falha', async () => {
  const c = client([
    chat(1790000400, [msg('antes', 1789999999, { from: '5577911110000@c.us' }), msg('sis', 1790000100, { from: '5577911110000@c.us', type: 'e2e_notification' }), msg('ok', 1790000200, { from: '5577911110000@c.us' })]),
    chat(1790000400, [], true),
  ]);
  const lista = await listarMensagensDesde(c, { desde: 1790000000, limite: 200 });
  assert.deepEqual(lista.map((m) => m.mensagem_id), ['ok']);
});

test('limite devolve as mensagens mais antigas entre as lidas, depois de desde', async () => {
  const deConversa = (prefixo, base) => [1, 2, 3].map((n) => msg(`${prefixo}${n}`, base + n, { from: '5577911110000@c.us' }));
  const c = client([chat(1790000013, deConversa('b', 1790000010)), chat(1790000003, deConversa('a', 1790000000))]);
  const lista = await listarMensagensDesde(c, { desde: 1790000000, limite: 4 });
  assert.deepEqual(lista.map((m) => m.mensagem_id), ['a1', 'a2', 'a3', 'b1']);
});

test('inclui grupos e traduz LID para telefone', async () => {
  const c = {
    getChats: async () => [chat(1790000100, [msg('g1', 1790000100, { from: '1203630@g.us', author: '777@lid' })])],
    getContactLidAndPhone: async () => [{ lid: '777@lid', pn: '5577911112222@c.us' }],
  };
  const [g] = await listarMensagensDesde(c, { desde: 1790000000, limite: 10 });
  assert.equal(g.grupo, true);
  assert.equal(g.participante, '5577911112222');
});
