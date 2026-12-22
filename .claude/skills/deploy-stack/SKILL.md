---
name: deploy-stack
description: Guia o deploy manual desta stack no VS Code — configurar wrangler.jsonc e public/config.js, criar o D1, aplicar migrations, cadastrar secrets na Cloudflare, subir no GitHub e publicar o Worker. Use quando o dono disser "instala", "faz o deploy", "sobe isso" ou "primeira configuração".
---

# Deploy da stack (manual, sem instalador)

Regras que não mudam: nenhum secret no código, no GitHub ou no chat; o dono
cola os secrets direto na Cloudflare; nada de alterar campanha.

1. **Configuração pública** — peça domínio, Pixel ID, produto, preço,
   checkout e plataforma. Edite só `wrangler.jsonc` e `public/config.js`.
2. **D1** — `npx wrangler login`, depois
   `npx wrangler d1 create <projeto>-tracking-db`. Copie o `database_id`
   retornado para o `wrangler.jsonc` e rode `npm run db:migrate:remote`.
   Se o banco já existia com schema antigo, pare e pergunte antes de migrar.
3. **Secrets na Cloudflare** — oriente o dono a cadastrar no painel
   (Workers & Pages > Worker > Settings > Variables and Secrets) ou com
   `npx wrangler secret put NOME`: `META_CAPI_ACCESS_TOKEN`, `SESSION_SECRET`,
   `ADMIN_PASSWORD` (16+ caracteres) e o da plataforma
   (`KIWIFY_WEBHOOK_TOKEN`, `HOTMART_HOTTOK` ou `EDUZZ_WEBHOOK_SECRET`).
   Opcionais: `META_ADS_ACCESS_TOKEN`, `GA4_API_SECRET`, `TURNSTILE_SECRET`.
   Nunca peça os valores no chat.
4. **Verificação local** — `npm run verify && npm run typecheck && npm test`.
   Só prossiga se passar.
5. **GitHub** — confirme que `.dev.vars` e `node_modules` estão fora do commit
   (o `.gitignore` já cobre) e suba o repositório.
6. **Deploy** — `npm run deploy`. Depois confira `/health` e `/admin`
   (login com a senha grande) no domínio.
7. **Webhooks** — cadastre na plataforma a URL
   `https://<dominio>/webhooks/<plataforma>` com o token/secret combinando
   com o secret da Cloudflare, e envie o webhook de teste.
8. **Validação** — rode a skill `verify-tracking` antes de ligar tráfego.
