# Regras do projeto para o Claude Code

Stack de traqueamento server-side: Cloudflare Workers + D1 + Meta Conversions API
+ webhooks Kiwify/Hotmart/Eduzz + dashboard com senha. Sem instalador: o dono
edita wrangler.jsonc e public/config.js no VS Code e coloca os secrets na
Cloudflare; o código lê de env.*. Leia o README.md antes de alterar qualquer coisa.

## Segurança (não negociável)

- Token nunca em código, commit, log, página ou resposta de chat. Secrets só via
  `wrangler secret put` e acesso por `env.NOME_DO_SECRET`.
- `Purchase` só entra pelos webhooks autenticados (`/webhooks/kiwify`,
  `/webhooks/hotmart`, `/webhooks/eduzz`), cada um com sua validação.
  Nunca aceite Purchase, valor de venda ou status de pagamento vindos do navegador.
- `/api/track` só aceita `PageView`, `ViewContent` e `InitiateCheckout`, com
  checagem de origem, rate limit e valor definido no servidor.
- Webhook: valide a assinatura HMAC antes de qualquer escrita. Idempotência por
  `order_id` e por `event_id` sempre.
- Dados pessoais para a Meta só em SHA-256 normalizado. `fbp`, `fbc`, IP e
  user-agent sem hash. Nunca logue e-mail, telefone ou token.
- Dashboard só com senha grande (secret ADMIN_PASSWORD, 16+) e sessão assinada,
  ou Cloudflare Access com JWT validado. Sem nenhum dos dois, responde 503 —
  nunca abra o dashboard "temporariamente" nem enfraqueça a senha.
- Rode `npm run verify` antes de qualquer commit/deploy.

## Cloudflare / Wrangler

- `wrangler.jsonc` é a fonte da verdade (bindings, rotas, crons, vars públicas).
- D1 só pelo binding `env.DB`, sempre `prepare().bind()`. Nunca monte SQL com
  concatenação de entrada do usuário.
- Mudança de schema = nova migration numerada em `migrations/`. Aplique local
  (`npm run db:migrate:local`) e teste antes de aplicar remoto.
- Nunca aponte teste local para o D1 de produção.
- Deploy de produção só via GitHub Actions a partir da `main`, ou com
  confirmação explícita do dono do projeto.

## Meta / eventos

- Pixel e CAPI com o mesmo `event_name` + `event_id` (no navegador é
  `{ eventID }`, no servidor é `event_id`). Sem isso, duplica conversão.
- `event_id` do Purchase é determinístico: `purchase_<order_id>`.
- Envie `fbc`, `fbp`, IP, user-agent e `external_id` sempre que existirem:
  é o que sustenta a qualidade de correspondência (EMQ).
- Falha de envio vai para `meta_deliveries` e o cron reenvia. Não descarte evento.

## Antes de entregar qualquer alteração

1. `npm run verify`
2. `npm run typecheck`
3. `npm test`
4. Se mexeu em payload da Kiwify/Meta, adicione ou atualize teste com payload
   real anonimizado.
5. Descreva o que mudou, o que foi testado e o que ainda precisa de validação
   manual (Test Events, compra-teste). Nunca afirme que está funcionando em
   produção sem evidência.
