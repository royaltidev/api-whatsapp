// Download de mídia de mensagens recebidas. O webhook só entrega metadados.
const LIMITE_PADRAO_BYTES = 16 * 1024 * 1024;
const TIMEOUT_PADRAO_MS = 30000;
// Formato serializado do whatsapp-web.js: <true|false>_<chat>_<id>[_<participante>].
// Só conversa individual (c.us/lid) e grupo (g.us); status@broadcast não casa.
const ID_MENSAGEM = /^(true|false)_\d{5,20}(-\d{1,20})?@(c\.us|g\.us|lid)_[A-Za-z0-9]{1,64}(_\d{5,20}@(c\.us|lid))?$/;

function erroHttp(statusCode, mensagem) {
  const erro = new Error(mensagem); erro.statusCode = statusCode; return erro;
}

function idMensagemValido(id) {
  return typeof id === 'string' && id.length <= 200 && ID_MENSAGEM.test(id);
}

async function baixarMidiaMensagem(client, id, { limiteBytes = LIMITE_PADRAO_BYTES, timeoutMs = TIMEOUT_PADRAO_MS } = {}) {
  if (!idMensagemValido(id)) throw erroHttp(400, 'Identificador de mensagem inválido');
  if (!client) throw erroHttp(503, 'WhatsApp não está conectado');

  let timer;
  const expirou = new Promise((_, rejeitar) => { timer = setTimeout(() => rejeitar(erroHttp(504, 'Tempo esgotado ao baixar a mídia')), timeoutMs); });
  try {
    return await Promise.race([expirou, (async () => {
      const msg = await client.getMessageById(id);
      if (!msg || !msg.hasMedia) throw erroHttp(404, 'Mensagem não encontrada ou sem mídia');
      const media = await msg.downloadMedia();
      if (!media || !media.data) throw erroHttp(404, 'Mensagem não encontrada ou sem mídia');
      const tamanho = Buffer.from(media.data, 'base64').length;
      if (tamanho > limiteBytes) throw erroHttp(413, 'Mídia acima do limite permitido');
      return { mensagem_id: id, mimetype: media.mimetype || 'application/octet-stream', filename: media.filename || null, tamanho, data: media.data };
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { baixarMidiaMensagem, idMensagemValido };
