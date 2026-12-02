// Diz se um contato já escreveu para o número conectado. Nunca devolve texto de mensagens.
const { TIPOS_DE_SISTEMA } = require('./mensagem-recebida');

const TIMEOUT_PADRAO_MS = 15000;
const LIMITE_MENSAGENS = 50;

function erroHttp(statusCode, mensagem) {
  const erro = new Error(mensagem); erro.statusCode = statusCode; return erro;
}

function normalizarTelefone(telefone) {
  if (typeof telefone !== 'string' || !/^[\d\s().+-]{1,30}$/.test(telefone)) return null;
  const digitos = telefone.replace(/\D/g, '');
  if (digitos.length < 10 || digitos.length > 13) return null;
  // Até 11 dígitos é número brasileiro sem DDI.
  return digitos.length <= 11 ? `55${digitos}` : digitos;
}

function ultimaRecebida(mensagens) {
  let ultima = 0;
  for (const msg of mensagens || []) {
    if (msg.fromMe || TIPOS_DE_SISTEMA.has(msg.type)) continue;
    const instante = Number(msg.timestamp);
    if (instante > ultima) ultima = instante;
  }
  return ultima;
}

async function consultarHistorico(client, telefone, { timeoutMs = TIMEOUT_PADRAO_MS } = {}) {
  const numero = normalizarTelefone(telefone);
  if (!numero) throw erroHttp(400, 'Telefone inválido');
  if (!client) throw erroHttp(409, 'WhatsApp não está conectado');

  let timer;
  const expirou = new Promise((_, rejeitar) => { timer = setTimeout(() => rejeitar(erroHttp(504, 'Tempo esgotado ao consultar o histórico')), timeoutMs); });
  try {
    return await Promise.race([expirou, (async () => {
      const desconhecido = { conhecido: false, ultima_recebida_em: null };
      const wid = await client.getNumberId(numero);
      if (!wid) return desconhecido;
      // O WhatsApp pode devolver o id como @lid; a conversa antiga fica no @c.us do telefone.
      const candidatos = [...new Set([wid._serialized, `${numero}@c.us`].filter(Boolean))];
      for (const id of candidatos) {
        // getChatById pode criar a conversa vazia, então conversa encontrada não basta.
        const chat = await client.getChatById(id);
        const mensagens = chat ? await chat.fetchMessages({ limit: LIMITE_MENSAGENS, fromMe: false }) : [];
        const ultima = ultimaRecebida(mensagens);
        if (ultima) return { conhecido: true, ultima_recebida_em: new Date(ultima * 1000).toISOString() };
      }
      return desconhecido;
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { consultarHistorico };
