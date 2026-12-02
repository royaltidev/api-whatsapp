/**
 * Fila persistente de webhooks de um cliente (clientes com `eventos_extra`).
 *
 * Grava em disco antes de entregar, entrega na ordem e um item por vez (o
 * primeiro com falha segura os demais), e retoma do arquivo no boot. O `id` do
 * item é o mesmo em todas as tentativas, para o receptor deduplicar; o
 * timestamp assinado é gerado a cada tentativa (ver `tentarEntrega`).
 * Contrato em docs do Like (tickets próprios, Task A1).
 */
const crypto = require('crypto');
const { gravarJsonAtomico, lerJson } = require('./json-atomico');

const ATRASOS_FILA_MS = [2000, 10000, 30000, 120000, 600000];
const VALIDADE_FILA_MS = 72 * 3600 * 1000;
const TETO_FILA = 5000;

/**
 * `tentar(item)` faz UMA tentativa e resolve { ok } ou { ok:false, definitivo, erro }.
 * `definitivo` descarta o item; qualquer outra falha repete mais tarde.
 */
function criarFilaWebhooks({
  arquivo, tentar,
  agora = Date.now, agendar = setTimeout, cancelar = clearTimeout,
  atrasosMs = ATRASOS_FILA_MS, validadeMs = VALIDADE_FILA_MS, teto = TETO_FILA,
}) {
  let itens = [];
  let timer = null;
  let bombeando = false;
  let atual = Promise.resolve();
  let encerrada = false;
  let emTentativa = null;

  function salvar() {
    if (encerrada) return;
    try { gravarJsonAtomico(arquivo, itens); }
    catch (erro) { console.error(`Falha ao gravar a fila de webhooks: ${erro.message}`); }
  }
  function remover(item) {
    const indice = itens.indexOf(item);
    if (indice !== -1) { itens.splice(indice, 1); salvar(); }
  }
  const atrasoApos = (tentativas) => atrasosMs[Math.min(tentativas, atrasosMs.length) - 1];

  function aplicarTeto() {
    let removidos = false;
    while (itens.length > teto) {
      const candidato = itens.find((i) => i !== emTentativa && i.evento === 'mensagem_ack') || itens.find((i) => i !== emTentativa);
      if (!candidato) break;
      itens.splice(itens.indexOf(candidato), 1);
      removidos = true;
    }
    return removidos;
  }

  function agendarEm(ms) {
    if (timer) cancelar(timer);
    timer = agendar(() => { timer = null; bombear(); }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function bombear() {
    if (bombeando || encerrada) return atual;
    bombeando = true;
    atual = (async () => {
      try {
        while (!encerrada && itens.length) {
          const item = itens[0];
          const t = agora();
          if (t - item.criado_em >= validadeMs) { remover(item); continue; }
          if (item.proxima_em > t) { agendarEm(item.proxima_em - t); break; }
          emTentativa = item;
          let resultado;
          try { resultado = await tentar(item); }
          catch (erro) { resultado = { ok: false, erro: erro.message }; }
          emTentativa = null;
          if (!itens.includes(item)) continue;
          if (resultado?.ok || resultado?.definitivo) { remover(item); continue; }
          item.tentativas += 1;
          item.proxima_em = agora() + atrasoApos(item.tentativas);
          salvar();
        }
      } finally { bombeando = false; emTentativa = null; }
    })();
    return atual;
  }

  function carregar() {
    const lido = lerJson(arquivo, []);
    itens = (Array.isArray(lido) ? lido : []).filter((i) => i && typeof i.id === 'string' && typeof i.evento === 'string'
      && Number.isFinite(i.criado_em)).map((i) => ({
      id: i.id, evento: i.evento, dados: i.dados, criado_em: i.criado_em,
      tentativas: Number(i.tentativas) || 0, proxima_em: Number(i.proxima_em) || 0,
    }));
  }

  carregar();

  return {
    enfileirar(evento, dados) {
      const t = agora();
      const item = { id: crypto.randomUUID(), evento, dados, criado_em: t, tentativas: 0, proxima_em: t };
      itens.push(item);
      aplicarTeto();
      salvar();
      bombear();
      return item.id;
    },
    // Itens gravados por uma execução anterior já foram lidos na criação.
    retomar() { return bombear(); },
    processar() { return bombear(); },
    limpar() {
      itens = [];
      if (timer) { cancelar(timer); timer = null; }
      salvar();
    },
    encerrar() {
      encerrada = true;
      if (timer) { cancelar(timer); timer = null; }
    },
    tamanho: () => itens.length,
    itens: () => itens.map((i) => ({ ...i })),
  };
}

module.exports = { criarFilaWebhooks, ATRASOS_FILA_MS, VALIDADE_FILA_MS, TETO_FILA };
