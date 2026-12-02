// Persistência de estado por cliente: escrita atômica (tmp + rename) com 0600.
const fs = require('fs');
const path = require('path');

function gravarJsonAtomico(arquivo, dados) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
  const temporario = `${arquivo}.${process.pid}.tmp`;
  fs.writeFileSync(temporario, JSON.stringify(dados), { mode: 0o600 });
  fs.renameSync(temporario, arquivo);
  fs.chmodSync(arquivo, 0o600);
}

// Arquivo ausente devolve `padrao`. Arquivo ilegível é posto de lado (para
// diagnóstico) em vez de derrubar o serviço ou ser sobrescrito às cegas.
function lerJson(arquivo, padrao) {
  let texto;
  try { texto = fs.readFileSync(arquivo, 'utf8'); }
  catch (erro) { if (erro.code === 'ENOENT') return padrao; throw erro; }
  try { return JSON.parse(texto); }
  catch (erro) {
    const destino = `${arquivo}.corrompido-${Date.now()}`;
    try { fs.renameSync(arquivo, destino); fs.chmodSync(destino, 0o600); } catch (e) { /* segue com o padrão */ }
    console.error(`Arquivo de estado ilegível movido para ${path.basename(destino)}.`);
    return padrao;
  }
}

module.exports = { gravarJsonAtomico, lerJson };
