const test = require('node:test');
const assert = require('node:assert/strict');
const { baixarMidiaMensagem, idMensagemValido } = require('../lib/midia');

const ID = 'false_5511999999999@c.us_3EB0ABCDEF123456';
const falso = (msg) => ({ getMessageById: async () => msg });
const comMidia = (data = Buffer.from('ola').toString('base64')) => ({
  hasMedia: true,
  downloadMedia: async () => ({ mimetype: 'image/jpeg', filename: 'foto.jpg', data }),
});

test('baixa a mídia com sucesso', async () => {
  const r = await baixarMidiaMensagem(falso(comMidia()), ID);
  assert.deepEqual(r, { mensagem_id: ID, mimetype: 'image/jpeg', filename: 'foto.jpg', tamanho: 3, data: 'b2xh' });
});

test('filename ausente vira null', async () => {
  const msg = { hasMedia: true, downloadMedia: async () => ({ mimetype: 'audio/ogg', data: 'b2xh' }) };
  assert.equal((await baixarMidiaMensagem(falso(msg), ID)).filename, null);
});

test('aceita id de grupo e rejeita ids inválidos com 400', async () => {
  assert.ok(idMensagemValido('true_120363012345678901@g.us_3EB0AAAA_5511999999999@c.us'));
  for (const ruim of ['', 'abc', 'status@broadcast', 'false_status@broadcast_3EB0AA', '../etc/passwd', `false_5511999999999@c.us_${'A'.repeat(200)}`, null, 42]) {
    await assert.rejects(baixarMidiaMensagem(falso(comMidia()), ruim), { statusCode: 400 });
  }
});

test('mensagem inexistente retorna 404', async () => {
  await assert.rejects(baixarMidiaMensagem(falso(null), ID), { statusCode: 404 });
});

test('mensagem sem mídia retorna 404', async () => {
  await assert.rejects(baixarMidiaMensagem(falso({ hasMedia: false }), ID), { statusCode: 404 });
});

test('mídia acima do limite retorna 413', async () => {
  const grande = Buffer.alloc(100).toString('base64');
  await assert.rejects(baixarMidiaMensagem(falso(comMidia(grande)), ID, { limiteBytes: 50 }), { statusCode: 413 });
});

test('timeout retorna 504', async () => {
  const msg = { hasMedia: true, downloadMedia: () => new Promise(() => {}) };
  await assert.rejects(baixarMidiaMensagem(falso(msg), ID, { timeoutMs: 20 }), { statusCode: 504 });
});

test('sem cliente conectado retorna 503', async () => {
  await assert.rejects(baixarMidiaMensagem(null, ID), { statusCode: 503 });
});
