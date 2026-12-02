const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { criarConexaoWhatsapp } = require('../lib/whatsapp');

const ID_MSG = 'false_5511999999999@c.us_3EB0ABCDEF123456';

function clienteFalso() {
  const c = new EventEmitter();
  c.envios = [];
  c.info = { wid: { _serialized: '5577900000000@c.us' } };
  c.initialize = async () => {};
  c.destroy = async () => {};
  c.logout = async () => {};
  c.getNumberId = async (id) => ({ _serialized: id });
  c.sendMessage = async (...args) => { c.envios.push(args); return { id: { _serialized: 'true_5577999990000@c.us_AAA' }, timestamp: 1790000000 }; };
  c.getChats = async () => [];
  c.getContactLidAndPhone = async () => [];
  return c;
}

async function criar(t, extras = {}) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-teste-'));
  const client = clienteFalso();
  const conexao = criarConexaoWhatsapp('teste', pasta, { criarClient: () => client, ...extras });
  t.after(async () => { await conexao.parar(); fs.rmSync(pasta, { recursive: true, force: true }); });
  return { client, conexao };
}
const pausa = () => new Promise((resolver) => setImmediate(resolver));

test('evento conexao dispara a cada mudança de estado, com o erro quando houver', async (t) => {
  const eventos = [];
  const { client, conexao } = await criar(t, { aoMudarConexao: (e) => eventos.push(e) });
  await conexao.iniciar();
  client.emit('qr', 'qr-falso');
  await new Promise((resolver) => setTimeout(resolver, 20));
  client.emit('ready');
  client.emit('disconnected', 'NAVIGATION');
  assert.deepEqual(eventos, [
    { status: 'conectando', erro: null },
    { status: 'aguardando_qr', erro: null },
    { status: 'conectado', erro: null },
    { status: 'desconectado', erro: 'NAVIGATION' },
  ]);
});

test('conexao não repete o evento quando o estado não muda', async (t) => {
  const eventos = [];
  const { client, conexao } = await criar(t, { aoMudarConexao: (e) => eventos.push(e.status) });
  await conexao.iniciar();
  client.emit('ready');
  client.emit('ready');
  assert.deepEqual(eventos, ['conectando', 'conectado']);
});

test('mensagem_ack entrega {mensagem_id, ack} só das mensagens enviadas e com ack válido', async (t) => {
  const acks = [];
  const { client, conexao } = await criar(t, { aoMudarAck: (e) => acks.push(e) });
  await conexao.iniciar();
  client.emit('message_ack', { fromMe: true, id: { _serialized: 'true_x_1' } }, 2);
  client.emit('message_ack', { fromMe: true, id: { _serialized: 'true_x_1' } }, 3);
  client.emit('message_ack', { fromMe: true, id: { _serialized: 'true_x_2' } }, -1);
  client.emit('message_ack', { fromMe: false, id: { _serialized: 'false_x_3' } }, 4);
  client.emit('message_ack', { fromMe: true, id: { _serialized: 'true_x_4' } }, 9);
  client.emit('message_ack', { fromMe: true }, 2);
  assert.deepEqual(acks, [
    { mensagem_id: 'true_x_1', ack: 2 },
    { mensagem_id: 'true_x_1', ack: 3 },
    { mensagem_id: 'true_x_2', ack: -1 },
  ]);
});

test('sem os callbacks novos nada é assinado no client (contrato antigo)', async (t) => {
  const { client, conexao } = await criar(t);
  await conexao.iniciar();
  assert.equal(client.listenerCount('message_ack'), 0);
});

test('enviarMensagem devolve mensagem_id e em; mídia, voz e resposta chegam ao sendMessage', async (t) => {
  const { client, conexao } = await criar(t);
  await conexao.iniciar();
  client.emit('ready');
  const r = await conexao.enviarMensagem('77999990000', 'oi');
  assert.deepEqual(r, { mensagem_id: 'true_5577999990000@c.us_AAA', em: new Date(1790000000 * 1000).toISOString() });
  assert.deepEqual(client.envios[0], ['5577999990000@c.us', 'oi']);

  await conexao.enviarMensagem('77999990000', null, undefined, { midia: { base64: 'b2xh', mimetype: 'audio/ogg', nome: 'v.ogg' }, voz: true, responderA: ID_MSG });
  const [chatId, midia, opcoes] = client.envios[1];
  assert.equal(chatId, '5577999990000@c.us');
  assert.equal(midia.mimetype, 'audio/ogg');
  assert.equal(midia.data, 'b2xh');
  assert.deepEqual(opcoes, { sendAudioAsVoice: true, quotedMessageId: ID_MSG });

  await conexao.enviarMensagem('77999990000', 'legenda', { base64: 'b2xh', mimetype: 'image/png', nome: 'f.png' });
  assert.deepEqual(client.envios[2][2], { caption: 'legenda' });
});

test('listarMensagens exige conexão ativa', async (t) => {
  const { client, conexao } = await criar(t);
  await assert.rejects(conexao.listarMensagens(1790000000, 10), { statusCode: 503 });
  await conexao.iniciar();
  client.emit('ready');
  assert.deepEqual(await conexao.listarMensagens(1790000000, 10), []);
});
