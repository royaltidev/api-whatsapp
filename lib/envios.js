/**
 * Envio de mensagens com idempotência por `referencia`.
 *
 * O registro (`envios.json` por cliente) guarda só referência, id da mensagem
 * e horário: nunca o conteúdo nem mídia em base64. A reserva é gravada ANTES
 * de enviar; se o serviço cair no meio, a referência fica sem resultado e a
 * próxima tentativa recebe 409 `resultado_desconhecido` em vez de duplicar a
 * mensagem ao cliente. Contrato em docs do Like (tickets próprios, Task A1).
 */
const { gravarJsonAtomico, lerJson } = require('./json-atomico');
const { idMensagemValido } = require('./midia');

const REFERENCIA = /^[A-Za-z0-9_-]{1,80}$/;
const MIME = /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/;
const AUDIO_OGG = /^audio\/ogg(\s*;.*)?$/i;
const VALIDADE_ENVIO_MS = 48 * 3600 * 1000;
const ERRO_LEGADO = 'Informe telefone e texto';

function validarEnvio(body) {
  const { telefone, texto, imagemBase64, imagemMime, imagemNome, referencia, midiaBase64, midiaMime, midiaNome, voz, responderA } = body || {};
  const falha = (erro) => ({ ok: false, erro });

  let midia = null;
  if (midiaBase64 !== undefined && midiaBase64 !== null) {
    if (typeof midiaBase64 !== 'string' || !midiaBase64) return falha('midiaBase64 inválida');
    if (typeof midiaMime !== 'string' || !MIME.test(midiaMime)) return falha('Informe midiaMime (ex.: image/png)');
    if (midiaNome !== undefined && midiaNome !== null && typeof midiaNome !== 'string') return falha('midiaNome inválido');
    midia = { base64: midiaBase64, mimetype: midiaMime, nome: midiaNome ?? undefined };
  }
  if (!telefone || (!texto && !midia)) return falha(ERRO_LEGADO);
  if (texto !== undefined && texto !== null && typeof texto !== 'string') return falha('texto inválido');

  if (referencia !== undefined && referencia !== null && (typeof referencia !== 'string' || !REFERENCIA.test(referencia))) {
    return falha('referencia deve ter 1 a 80 caracteres: letras, números, _ e -');
  }
  if (voz !== undefined && typeof voz !== 'boolean') return falha('voz deve ser verdadeiro ou falso');
  if (voz) {
    if (!midia) return falha('voz exige midiaBase64 em audio/ogg');
    if (!AUDIO_OGG.test(midia.mimetype)) return falha('voz exige midiaMime audio/ogg');
    if (texto) return falha('nota de voz não aceita texto');
  }
  if (responderA !== undefined && responderA !== null && !idMensagemValido(responderA)) return falha('responderA inválido');

  const imagem = !midia && imagemBase64 ? { base64: imagemBase64, mimetype: imagemMime, nome: imagemNome } : undefined;
  return {
    ok: true,
    dados: { telefone, texto: texto || null, referencia: referencia || null, midia, imagem, voz: voz === true, responderA: responderA || null },
  };
}

function criarRegistroEnvios({ arquivo, agora = Date.now, validadeMs = VALIDADE_ENVIO_MS }) {
  let encerrado = false;
  const emAndamento = new Set();
  const lido = lerJson(arquivo, {});
  const dados = lido && typeof lido === 'object' && !Array.isArray(lido) ? lido : {};

  function podar() {
    const limite = agora() - validadeMs;
    for (const [ref, item] of Object.entries(dados)) if (!(item?.reservado_em > limite)) delete dados[ref];
  }
  function salvar() {
    if (encerrado) return;
    podar();
    gravarJsonAtomico(arquivo, dados);
  }
  podar();

  return {
    reservar(referencia) {
      const atual = dados[referencia];
      if (atual && agora() - atual.reservado_em < validadeMs) {
        if (atual.resposta) return { tipo: 'repetida', resposta: atual.resposta };
        return { tipo: emAndamento.has(referencia) ? 'em_envio' : 'desconhecido' };
      }
      dados[referencia] = { reservado_em: agora() };
      try { salvar(); } catch (erro) { delete dados[referencia]; throw erro; }
      emAndamento.add(referencia);
      return { tipo: 'nova' };
    },
    concluir(referencia, resposta) {
      emAndamento.delete(referencia);
      if (!dados[referencia]) dados[referencia] = { reservado_em: agora() };
      dados[referencia].resposta = { mensagem_id: resposta.mensagem_id, em: resposta.em };
      salvar();
    },
    liberar(referencia) {
      emAndamento.delete(referencia);
      delete dados[referencia];
      salvar();
    },
    encerrar() { encerrado = true; },
  };
}

// Só texto puro mantém a chamada de dois argumentos usada antes dos campos novos.
async function executarEnvio(client, chatId, { texto, media, voz = false, responderA }) {
  const opcoes = {};
  if (media && texto && !voz) opcoes.caption = texto;
  if (voz) opcoes.sendAudioAsVoice = true;
  if (responderA) opcoes.quotedMessageId = responderA;
  const conteudo = media || texto;
  const msg = Object.keys(opcoes).length
    ? await client.sendMessage(chatId, conteudo, opcoes)
    : await client.sendMessage(chatId, conteudo);
  return {
    mensagem_id: msg?.id?._serialized ?? null,
    em: new Date((msg?.timestamp || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
  };
}

// Devolve { status, corpo, auditoria } para o servidor responder e auditar.
async function processarEnvio({ body, registro, obterConexao }) {
  const validacao = validarEnvio(body);
  if (!validacao.ok) return { status: 400, corpo: { erro: validacao.erro }, auditoria: null };
  const { telefone, texto, referencia, midia, imagem, voz, responderA } = validacao.dados;

  let reservada = false;
  try {
    if (referencia) {
      const reserva = registro.reservar(referencia);
      if (reserva.tipo === 'repetida') return { status: 200, corpo: { ok: true, ...reserva.resposta, repetida: true }, auditoria: 'envio_repetido' };
      if (reserva.tipo === 'em_envio') return { status: 409, corpo: { erro: 'Já existe um envio em andamento com esta referência.' }, auditoria: null };
      if (reserva.tipo === 'desconhecido') {
        return { status: 409, corpo: { erro: 'O serviço reiniciou durante o envio desta referência e não há como saber se a mensagem saiu. Confira no WhatsApp ou use outra referência.', codigo: 'resultado_desconhecido' }, auditoria: null };
      }
      reservada = true;
    }
    const conexao = await obterConexao();
    const resposta = await conexao.enviarMensagem(telefone, texto, imagem, { midia, voz, responderA });
    const { mensagem_id, em } = resposta || {};
    if (reservada) {
      try { registro.concluir(referencia, { mensagem_id, em }); }
      catch (erro) { console.error(`Falha ao gravar o resultado do envio: ${erro.message}`); }
    }
    return { status: 200, corpo: { ok: true, mensagem_id: mensagem_id ?? null, em: em ?? null }, auditoria: 'mensagem_enviada' };
  } catch (erro) {
    if (reservada) {
      try { registro.liberar(referencia); } catch (e) { console.error(`Falha ao liberar a referência: ${e.message}`); }
    }
    return { status: erro.statusCode || 500, corpo: { erro: erro.message || 'Erro ao enviar mensagem' }, auditoria: null };
  }
}

module.exports = { validarEnvio, criarRegistroEnvios, executarEnvio, processarEnvio, VALIDADE_ENVIO_MS };
