# Stack de Traqueamento — Cloudflare + GitHub + Claude Code

Esqueleto reutilizável para qualquer projeto/funil, sem instalador: você abre
no **VS Code**, edita 2 arquivos de configuração, coloca os **secrets na
Cloudflare** (o Worker lê automaticamente) e sobe o repositório no **GitHub**.

O que ele faz: página no seu domínio, eventos à Meta pela **Conversions API
(servidor)** + Pixel no navegador com deduplicação, vendas via **webhook
assinado da Kiwify, Hotmart ou Eduzz**, tudo gravado em **banco próprio
(Cloudflare D1)** e **dashboard com senha** de vendas/leads.

```
Anúncio → sua página (Cloudflare)
            ├─ Pixel: PageView / ViewContent / InitiateCheckout (com event_id)
            ├─ /api/track → grava no D1 → mesmo evento via CAPI (Meta deduplica)
            ├─ clique no checkout leva o click_id assinado (src/sck/xcod/code1)
            ├─ /webhooks/kiwify | /webhooks/hotmart | /webhooks/eduzz
            │     → valida assinatura/token → grava a venda → Purchase via CAPI
            │       com o valor total pago
            ├─ /api/lead → grava lead → evento Lead via CAPI
            └─ /admin → dashboard com senha grande (secret na Cloudflare)
Cron: reenvia eventos que falharam + sincroniza gasto da Meta (CPA/ROAS)
```

## Passo a passo no VS Code

Pré-requisitos: Node.js 20+, conta Cloudflare com o domínio adicionado,
Pixel/dataset e token da CAPI no Gerenciador de Eventos, checkout numa das
plataformas (Kiwify, Hotmart ou Eduzz).

**1. Instale e faça login**

```bash
npm install
npx wrangler login
```

**2. Edite os 2 arquivos de configuração** (só dados públicos, sem segredo)

- `wrangler.jsonc` — nome do Worker, domínio (routes), nome do banco D1 e as
  vars: `PROJECT_SLUG`, `SITE_DOMAIN`, `META_PIXEL_ID`, `PRODUCT_NAME`,
  `PRODUCT_PRICE`, `CHECKOUT_URL`, `CHECKOUT_PLATFORM`, `MAX_ORDER_VALUE`.
- `public/config.js` — os mesmos dados públicos para a página: `pixelId`,
  `productName`, `productPrice`, `checkoutUrl`, `checkoutPlatform`.

**3. Crie o banco D1 e as tabelas**

```bash
npx wrangler d1 create meu-projeto-tracking-db
# copie o database_id retornado para o wrangler.jsonc
npm run db:migrate:remote
```

**4. Coloque os secrets na Cloudflare**

Você coloca os valores na Cloudflare e o código lê de `env.NOME`
automaticamente — nenhum valor entra no código nem no GitHub.
Pelo painel: Workers & Pages → seu Worker → Settings → Variables and Secrets.
Ou pelo terminal do VS Code, um por vez:

```bash
npx wrangler secret put META_CAPI_ACCESS_TOKEN
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ADMIN_PASSWORD
```

- `META_CAPI_ACCESS_TOKEN` — token da Conversions API do seu dataset.
- `SESSION_SECRET` — texto aleatório longo (ex.: 40+ caracteres). Assina o
  clique do checkout e a sessão do dashboard.
- `ADMIN_PASSWORD` — **senha grande do dashboard** (mínimo 16 caracteres;
  use uma frase longa). É com ela que você entra em `/admin`.
- Da plataforma que você usa (só a sua):
  - Kiwify: `KIWIFY_WEBHOOK_TOKEN` (token do webhook em Apps > Webhooks)
  - Hotmart: `HOTMART_HOTTOK` (hottok da configuração de webhook)
  - Eduzz: `EDUZZ_WEBHOOK_SECRET` (chave de acesso do webhook no Developer Hub)
- Opcionais: `META_ADS_ACCESS_TOKEN` (só leitura, para gasto/CPA/ROAS no
  dashboard; junto com `META_AD_ACCOUNT_ID` nas vars), `TURNSTILE_SECRET` e
  `GA4_API_SECRET` (com `GA4_MEASUREMENT_ID` nas vars, para enviar
  Lead/InitiateCheckout/Purchase também ao GA4).

**5. Deploy**

```bash
npm run verify && npm run typecheck && npm test
npm run deploy
```

**6. Cadastre o webhook na plataforma**

- Kiwify (Apps > Webhooks): `https://SEU-DOMINIO/webhooks/kiwify`
  — eventos: compra aprovada, reembolso, chargeback.
- Hotmart (Ferramentas > Webhook, versão 2.0.0):
  `https://SEU-DOMINIO/webhooks/hotmart` — compra aprovada, reembolso, chargeback.
- Eduzz (Developer Hub > Webhook): `https://SEU-DOMINIO/webhooks/eduzz`
  — `myeduzz.invoice_paid`, `myeduzz.invoice_refunded`, `myeduzz.invoice_chargeback`.

Envie o webhook de teste da plataforma e confira no dashboard (`/admin`).

**7. GitHub**

Suba a pasta como repositório **privado**. Para deploy automático a cada push
na `main`, crie em Settings > Secrets > Actions: `CLOUDFLARE_API_TOKEN`
(escopo mínimo: Workers + D1) e `CLOUDFLARE_ACCOUNT_ID`.
Os tokens da Meta/plataformas **não** vão para o GitHub — ficam só na Cloudflare.

**8. Valide antes de ligar tráfego**

1. Gerenciador de Eventos > Test Events: PageView/ViewContent por navegador e
   servidor, deduplicados. (Use `META_TEST_EVENT_CODE` nas vars durante o
   teste e limpe depois.)
2. Compra-teste: plataforma × dashboard × Gerenciador de Eventos com o mesmo
   valor total, uma única vez.
3. Só então avalie desligar o Purchase do Pixel configurado dentro da
   plataforma de checkout, para não duplicar. Mudança em campanha é decisão sua.

## Atribuição (o que sustenta o EMQ)

- Se o Pixel for bloqueado ou o Safari cortar o cookie, o servidor gera
  `_fbp`/`_fbc` first-party de 400 dias e guarda a sessão no D1.
- O click_id assinado vai no campo que cada plataforma devolve: Kiwify `sck`,
  Hotmart `xcod` (com as UTMs empacotadas em `sck`), Eduzz `trk`.
  Detalhes em `docs/plataformas.md`.
- Venda sem clique casado também é enviada à Meta; o casamento só enriquece.
- O dashboard mostra saúde do traqueamento: % de eventos com `_fbp`/`_fbc`,
  % de Pixel bloqueado, entregas à Meta e última sincronização de gasto.
- Para conferir tudo depois do deploy, peça ao Claude Code:
  "verifica meu traqueamento" (skill em `.claude/skills/verify-tracking`).
- Páginas prontas em `examples/pagina-vendas/` e `examples/pagina-lead/`
  (copie para `public/index.html` e edite os textos).
- Skills do Claude Code em `.claude/skills/`: `deploy-stack`, `add-page`,
  `add-sales-platform` e `verify-tracking`.
- API da Meta na versão `v25.0` (constante `META_API_VERSION` em
  `src/meta.ts`); valide no Test Events antes de ligar tráfego.

## Segurança — como compra falsa é bloqueada

- **Purchase não existe no navegador.** `/api/track` só aceita PageView,
  ViewContent e InitiateCheckout, com checagem de origem, rate limit e valor
  definido no servidor.
- **Venda só pelo webhook autenticado de cada plataforma**: Kiwify HMAC-SHA1,
  Hotmart hottok em tempo constante, Eduzz HMAC-SHA256. Sem o secret
  configurado na Cloudflare, o webhook fica fechado.
- **Valor vem do webhook**, nunca do navegador. Acima do `MAX_ORDER_VALUE`
  vai para revisão manual, sem enviar à Meta.
- **Click_id assinado** no link do checkout (`src`/`sck`/`xcod`/`code1`):
  ninguém inventa clique para colar venda em sessão alheia.
- **Idempotência** por pedido e por `event_id`: webhook repetido não duplica.
- **Dashboard com senha grande** (secret `ADMIN_PASSWORD`), sessão em cookie
  assinado HttpOnly/Secure, limite de tentativas de login. Sem senha
  configurada, `/admin` fica fechado (503). Cloudflare Access continua
  disponível como camada extra opcional (vars `CF_ACCESS_*`).
- **Sem vazamento**: `npm run verify` bloqueia segredo no repositório; a
  outbox guarda só payload com hash; erro para fora é genérico; dado pessoal
  para a Meta só em SHA-256.
- Bump da Hotmart vem como transação separada: entra na receita do dashboard,
  mas por padrão não vira um segundo Purchase (não conta 2 conversões).
  Para enviar, mude `HOTMART_SEND_BUMP_PURCHASE` para `"true"` nas vars.

Limite honesto: PageView/Lead de navegador sempre podem ser simulados por um
robô bem feito, como em qualquer site. As travas protegem principalmente o
que decide otimização e dinheiro: a venda.

## Estrutura

```
├─ CLAUDE.md                  regras para o Claude Code trabalhar no repo
├─ wrangler.jsonc             você edita: domínio, D1, vars públicas
├─ migrations/0001_init.sql   schema do D1
├─ scripts/verify.mjs         varredura anti-segredo (roda no CI)
├─ src/
│  ├─ index.ts                rotas: track, lead, webhooks, admin, cron
│  ├─ payments.ts             adaptadores Kiwify / Hotmart / Eduzz
│  ├─ security.ts             hash, assinaturas, origem, cookies
│  ├─ admin-auth.ts           senha do dashboard + sessão assinada
│  ├─ access.ts               Cloudflare Access opcional (JWT)
│  ├─ meta.ts                 payload CAPI, envio e retry
│  └─ dashboard.ts            consultas do dashboard + gasto da Meta
├─ public/
│  ├─ config.js               você edita: Pixel, produto, checkout (público)
│  ├─ tracker.js              Pixel + cópia para o servidor, mesmo event_id
│  ├─ index.html              página de exemplo (troque pela sua)
│  ├─ login.html              tela de senha do dashboard
│  └─ admin.html              dashboard
└─ .github/workflows/deploy.yml
```

## Usar em outro projeto

Copie a pasta, edite `wrangler.jsonc` + `public/config.js`, crie um D1 novo,
coloque os secrets do novo projeto na Cloudflare e suba num repo privado novo.
Cada projeto tem Worker, banco, Pixel e secrets separados — nada mistura.

## Trocar a página de exemplo pela sua

Mantenha `<script src="/config.js">`, `<script src="/tracker.js">` e
`data-checkout` nos botões de compra. É o `tracker.js` que coloca o click_id
assinado e as UTMs no link do checkout, em qualquer plataforma.

## Desenvolvimento local

```bash
cp .dev.vars.example .dev.vars   # valores de TESTE, nunca commite
npm run db:migrate:local
npm run dev
```

## Custos

Plano Free da Cloudflare cobre o teste. Ao ligar tráfego pago, Workers Paid
(US$ 5/mês) remove o teto de CPU do Free.
