export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;

  // Variáveis públicas (wrangler.jsonc) — não são segredo.
  PROJECT_SLUG: string;
  PROJECT_NAME: string;
  SITE_DOMAIN: string;
  META_PIXEL_ID: string;
  PRODUCT_NAME: string;
  PRODUCT_PRICE: string;
  CURRENCY: string;
  CHECKOUT_URL: string;
  CHECKOUT_PLATFORM?: string; // kiwify | hotmart | eduzz (só informativo)
  MAX_ORDER_VALUE: string;
  META_TEST_EVENT_CODE?: string;
  META_AD_ACCOUNT_ID?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ADMIN_EMAILS?: string;
  TURNSTILE_SITE_KEY?: string;
  GA4_MEASUREMENT_ID?: string;
  HOTMART_SEND_BUMP_PURCHASE?: string; // "true" para enviar bump da Hotmart como Purchase separado

  // Secrets: você coloca na Cloudflare (Workers > seu Worker > Settings >
  // Variables and Secrets, ou `npx wrangler secret put NOME` no terminal do
  // VS Code). O Worker lê daqui automaticamente. Nenhum valor vai para o
  // código, para a página ou para o GitHub.
  META_CAPI_ACCESS_TOKEN?: string;
  SESSION_SECRET?: string;
  ADMIN_PASSWORD?: string; // senha grande do dashboard (mínimo 16 caracteres)
  KIWIFY_WEBHOOK_TOKEN?: string;
  HOTMART_HOTTOK?: string;
  EDUZZ_WEBHOOK_SECRET?: string;
  META_ADS_ACCESS_TOKEN?: string;
  TURNSTILE_SECRET?: string;
  GA4_API_SECRET?: string;
}
