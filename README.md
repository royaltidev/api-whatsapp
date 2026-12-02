# API WhatsApp

Serviço standalone que expõe conexões de WhatsApp (via [whatsapp-web.js](https://wwebjs.dev/)) por HTTP, para qualquer aplicação disparar mensagens — lembretes/alertas de sistema ou campanhas de marketing — sem precisar rodar um Chromium no próprio processo.

Extraído do projeto **onboarding-app** (sistema Like) em 2026-08-18, onde esse mesmo código resolvia o problema de "hospedagem compartilhada não suporta Chromium" (ver `whatsapp-servidor-remoto.js` / `whatsapp-cliente-remoto.js` naquele repo). Aqui ele vira um serviço independente, para ser reutilizado por qualquer sistema.

## O que isso NÃO é

Não é a API oficial do WhatsApp Business — é automação sobre o WhatsApp Web (parear escaneando QR code, como vários CRMs pequenos fazem). O WhatsApp pode bloquear/banir números usados assim, principalmente em volume alto ou mandando para quem nunca conversou com esse número.

## Instalar e rodar

Funciona tanto em Linux quanto em Windows (o Chromium do Puppeteer roda embutido; os flags de otimização de processo que dependem de Linux só são aplicados quando `process.platform === 'linux'` — ver `lib/whatsapp.js`).

1. Instale as dependências:
   ```
   npm install
   ```
2. Copie `.env.example` para `.env` e defina:
   - `WHATSAPP_API_KEY`: chave compartilhada que os clientes HTTP vão enviar no header `X-API-Key` (gere algo aleatório e longo).
   - `WHATSAPP_SERVICO_PORT` (opcional, padrão `4000`).
3. Rode:
   ```
   npm start
   ```
4. Escaneie o QR: hoje não há endpoint HTTP pra buscar o QR (ele fica em `status().qr`, como data URL) — a forma mais simples é adaptar um endpoint temporário ou reaproveitar a tela de admin do sistema cliente (ex.: a tela Ajustes > Gerais > Whatsapp do onboarding-app, se estiver consumindo daqui). Ver "Próximos passos" abaixo.
5. Exponha a porta para a internet via túnel (ex.: [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), `cloudflared`) — **nunca diretamente**. O servidor já escuta só em `127.0.0.1` de propósito (ver `server.js`).

## Endpoints

Cada linha legada (`lembretes`, `envios`) tem seus próprios endpoints e exige o header administrativo `X-Admin-API-Key: <sua chave>`. Para novas integrações, use os endpoints multi-cliente descritos abaixo.

- `GET /:linha/status` — status atual (`desconectado` | `conectando` | `aguardando_qr` | `conectado`), QR (data URL) quando aplicável, número conectado, erro, etc.
- `POST /:linha/reconectar` — força uma nova tentativa de conexão (reaproveita sessão salva se ainda for válida).
- `POST /:linha/desconectar` — desconecta de vez e apaga a sessão salva (próxima conexão pede QR novo).
- `POST /:linha/enviar` — body `{ telefone, texto, imagemBase64?, imagemMime?, imagemNome? }`.

## Vários softwares (multi-cliente)

A chave configurada em `WHATSAPP_API_KEY` é agora a **chave administrativa**. Use-a exclusivamente no header `X-Admin-API-Key` para criar, listar ou revogar integrações.

Crie um software com `POST /v1/clientes`, body `{ "id": "sistema-like", "nome": "Sistema Like" }`. A resposta devolve um `token` uma única vez. Entregue esse token somente ao software correspondente, que passa a chamar:

- `GET /v1/whatsapp/status`
- `POST /v1/whatsapp/reconectar`
- `POST /v1/whatsapp/desconectar`
- `POST /v1/whatsapp/enviar`
- `GET /v1/whatsapp/midia/:mensagemId`
- `GET /v1/whatsapp/mensagens`
- `GET /v1/whatsapp/contatos/:telefone/historico`

usando `X-API-Key: <token-do-software>`. A sessão é isolada em disco por cliente e o token não escolhe uma linha pela URL: ele só pode operar a própria conexão. Por padrão são permitidas até 10 conexões Chromium simultâneas; ajuste `WHATSAPP_MAX_CLIENTES` no `.env` conforme a memória disponível.

As rotas antigas `/:linha/*` continuam disponíveis para as sessões existentes, mas agora exigem `X-Admin-API-Key`; novas integrações devem usar `/v1/whatsapp`.

## Envio (`POST /v1/whatsapp/enviar`)

Body legado: `{ telefone, texto, imagemBase64?, imagemMime?, imagemNome? }` (texto obrigatório). Resposta: `{ ok: true, mensagem_id, em }`; `mensagem_id` e `em` (ISO 8601 UTC) são acréscimos, quem lia só `ok` segue funcionando.

Campos opcionais (todos novos; sem eles o comportamento é o antigo):

- `referencia` — 1 a 80 caracteres `[A-Za-z0-9_-]`. A mesma referência do mesmo cliente em 48 h não reenvia: devolve a resposta gravada com `repetida: true`. Se o primeiro envio ainda está em andamento, `409`. Se o envio falha, a reserva é apagada e a referência pode ser reutilizada. O registro fica em `data/clientes/<id>/envios.json` (0600, escrita atômica, só referência, `mensagem_id` e horário, nunca o conteúdo nem mídia). Se o serviço reiniciar com um envio sem resultado, a referência devolve `409 { erro, codigo: "resultado_desconhecido" }`: não há como saber se a mensagem saiu.
- `midiaBase64`, `midiaMime`, `midiaNome` — anexo; com mídia, `texto` vira legenda opcional. (`imagemBase64` continua exigindo `texto`.)
- `voz: true` — envia como nota de voz (`sendAudioAsVoice`); exige `midiaMime` `audio/ogg`, mídia e nenhum `texto`.
- `responderA` — `mensagem_id` (formato serializado) da mensagem a citar.

## Recuperação por data (`GET /v1/whatsapp/mensagens`)

`?desde=<unix s>&limite=<1..200>` (`limite` padrão 200). Devolve `{ mensagens: [...] }` no formato v2 do webhook (com ou sem `WHATSAPP_ENTREGAR_TODAS`), das conversas com atividade desde `desde`, da mais antiga para a mais nova; passando de `limite`, vêm as mais antigas e quem consulta avança `desde`. Em cada conversa são lidas as últimas `limite` mensagens. `503` se o WhatsApp não estiver conectado.

## Webhook de mensagens recebidas

Cada integração pode cadastrar uma URL para ser avisada quando a sua sessão receber uma mensagem de conversa individual (grupos, status, listas de transmissão e canais são ignorados). Rotas, todas com `X-API-Key: <token-do-software>`:

- `PUT /v1/whatsapp/webhook` — body `{ "url": "https://..." }`. Devolve `{ configurado, url, segredo }`; o `segredo` aparece **só nesta resposta**, e cada PUT gera um novo.
- `GET /v1/whatsapp/webhook` — `{ configurado, url }` (sem o segredo).
- `DELETE /v1/whatsapp/webhook` — remove o webhook (e esvazia a fila persistente, se houver).

### Eventos extras e fila persistente (`eventos_extra`)

`PUT /v1/whatsapp/webhook` aceita `eventos_extra: true|false` (omitido, mantém o valor atual; a resposta e o `GET` trazem `eventos_extra`). Para o cliente com `eventos_extra: true`:

- `mensagem_ack` — `dados: { mensagem_id, ack }`, `ack` de -1 (erro) a 4 (reproduzida), só das mensagens enviadas pelo número.
- `conexao` — `dados: { status, erro }` a cada mudança de estado da conexão (`desconectado`, `conectando`, `aguardando_qr`, `conectado`).
- Todos os eventos, inclusive `mensagem_recebida`, passam por uma fila persistente em `data/clientes/<id>/webhook-fila.json` (0600, escrita atômica): grava antes de entregar, entrega na ordem e um por vez, retoma no boot e mantém o mesmo `id` em todas as tentativas. Reenvio após 2 s, 10 s, 30 s, 2 min e depois a cada 10 min, por até 72 h. `4xx` (exceto 408 e 429) descarta o item e segue. Teto de 5000 itens: saem primeiro os `mensagem_ack`, depois os mais antigos. O `X-Webhook-Timestamp` assinado é o da tentativa; o `id` identifica a entrega para deduplicar.

Clientes sem `eventos_extra` continuam com o reenvio em memória descrito abaixo.

**Todas as mensagens (payload v2, opcional):** com `WHATSAPP_ENTREGAR_TODAS=true` o evento `mensagem_recebida` passa a incluir também as mensagens enviadas pelo número (celular ou API) e as de grupo, com os campos extras `versao: 2`, `direcao` (`recebida`/`enviada`), `grupo`, `participante`, `tem_midia`, `legenda`, `duracao_s` e `em` (ISO 8601 UTC). Os campos antigos (`mensagem_id`, `telefone`, `tipo`, `texto`, `recebido_em`) continuam; em grupo, `telefone` é o id do grupo. Padrão desligado: ligue só depois que o software cliente tratar `direcao`, senão uma mensagem enviada seria lida como recebida. Texto limitado a 4096 caracteres; status e listas de transmissão ficam de fora.

A URL precisa ser HTTPS e não pode resolver para a rede interna da VPS (`WHATSAPP_WEBHOOK_PERMITIR_LOCAL=true` libera isso só para desenvolvimento). Redirecionamentos não são seguidos.

Cada entrega é um `POST` JSON:

```json
{
  "id": "uuid-da-entrega",
  "evento": "mensagem_recebida",
  "dados": {
    "mensagem_id": "false_5577999990000@c.us_ABC",
    "telefone": "5577999990000",
    "tipo": "chat",
    "texto": "Pode sim",
    "recebido_em": "2026-10-03T15:00:00.000Z"
  }
}
```

`texto` só vem preenchido para `tipo: "chat"`; áudio, imagem etc. chegam com `texto: null`. Contatos que o WhatsApp identifica por LID têm o telefone resolvido antes do envio; se não for possível, a mensagem não é entregue.

Headers: `X-Webhook-Id`, `X-Webhook-Evento`, `X-Webhook-Timestamp` (segundos Unix) e `X-Webhook-Assinatura: sha256=<hex>`, onde o hex é o HMAC-SHA256 de `"<timestamp>.<corpo bruto>"` com o `segredo`. O receptor deve recalcular a assinatura sobre o corpo bruto, comparar em tempo constante e recusar timestamps antigos (ex.: mais de 5 minutos).

Responda `2xx` para confirmar. Em erro de rede, timeout (5 s), `408`, `429` ou `5xx`, a entrega é repetida após 2 s, 10 s e 30 s; outros `4xx` não são repetidos. Os reenvios ficam em memória — um reinício do serviço no meio deles perde o evento (use `eventos_extra` para a fila persistente). O conteúdo das mensagens nunca vai para o log, só o resultado da entrega.

## Download de mídia

O webhook traz só metadados (`tem_midia`, `tipo`, `legenda`, `mensagem_id`). Para baixar o arquivo: `GET /v1/whatsapp/midia/:mensagemId` com `X-API-Key: <token-do-software>`, usando o `mensagem_id` recebido (formato serializado, ex.: `false_5511999999999@c.us_3EB0...`, máx. 200 caracteres; só conversa individual ou grupo).

- `200` — `{ mensagem_id, mimetype, filename | null, tamanho (bytes), data (base64) }`
- `400` id inválido · `401` chave inválida · `404` mensagem inexistente ou sem mídia · `413` mídia acima de 16 MB · `503` WhatsApp não conectado · `504` download acima de 30 s

## Histórico do contato (`GET /v1/whatsapp/contatos/:telefone/historico`)

Diz se o contato já escreveu para o número conectado, sem devolver texto de mensagens. `X-API-Key: <token-do-software>`; `:telefone` com 10 a 13 dígitos (sem DDI, o `55` é acrescentado).

- `200` — `{ conhecido: boolean, ultima_recebida_em: string | null }` (ISO 8601 UTC). `conhecido` é `true` quando há ao menos uma mensagem recebida que não seja de sistema entre as últimas 50 recebidas da conversa. Número fora do WhatsApp ou sem conversa: `conhecido: false`, `ultima_recebida_em: null`.
- `400` telefone inválido · `401` chave inválida · `409` WhatsApp não conectado · `504` consulta acima de 15 s

A consulta é auditada como `historico_consultado`, sem o telefone.

## Testes

```
npm test
```
