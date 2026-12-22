import type { Env } from "./env";
import { verifyAccessRequest } from "./access";
import { getDashboardStats, syncAdSpend } from "./dashboard";
import {
  adminPasswordConfigured,
  checkAdminPassword,
  clearAdminSessionCookie,
  createAdminSessionCookie,
  hasValidAdminSession,
} from "./admin-auth";
import { parsePaymentWebhook, splitName, type PaymentPlatform } from "./payments";
import { queueAndSendMetaEvent, retryFailedDeliveries } from "./meta";
import { sendGa4Event } from "./ga4";
import {
  cleanFbc,
  cleanFbp,
  cleanText,
  fbcFromFbclid,
  isObviousBot,
  isSameOrigin,
  isValidEmail,
  isValidEventId,
  jsonResponse,
  parseCookies,
  readBodyLimited,
  SECURITY_HEADERS,
  sha256Hex,
  signClickId,
  signVisitorId,
  timingSafeEqual,
  verifyHmacHex,
  verifyKiwifySignature,
  verifySignedClickId,
  verifyVisitorCookie,
} from "./security";

// Eventos que o navegador pode mandar. Purchase NÃO está aqui de propósito:
// compra só entra pelo webhook autenticado da plataforma. É isso que impede compra falsa.
const BROWSER_EVENTS = new Set(["PageView", "ViewContent", "InitiateCheckout"]);

interface SessionRow {
  click_id: string;
  visitor_id: string;
  fbp: string | null;
  fbc: string | null;
  ip: string | null;
  user_agent: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  landing_url: string | null;
  ga_client_id?: string | null;
  fbp_source?: string;
  fbc_source?: string;
  pixel_blocked?: number;
  setCookies?: string[];
}

function productPrice(env: Env): number {
  const value = Number(env.PRODUCT_PRICE);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function rateLimit(env: Env, request: Request, route: string, limitPerMinute: number): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const windowStart = Math.floor(Date.now() / 60000);
  const keyHash = await sha256Hex(`${route}:${ip}:${windowStart}`);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key_hash, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(key_hash) DO UPDATE SET count = count + 1
     RETURNING count`,
  )
    .bind(keyHash, windowStart)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limitPerMinute;
}

async function resolveVisitor(
  request: Request,
  env: Env,
): Promise<{ visitorId: string; setCookie?: string }> {
  const secret = env.SESSION_SECRET ?? "";
  const cookies = parseCookies(request.headers.get("Cookie"));
  const existing = await verifyVisitorCookie(cookies["trk_vid"] ?? null, secret);
  if (existing) return { visitorId: existing };
  const visitorId = crypto.randomUUID();
  const signed = await signVisitorId(visitorId, secret);
  return {
    visitorId,
    setCookie: `trk_vid=${encodeURIComponent(signed)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; HttpOnly; Secure; SameSite=Lax`,
  };
}

interface TrackBody {
  eventName?: string;
  eventId?: string;
  url?: string;
  referrer?: string;
  src?: string;
  fbp?: string;
  fbc?: string;
  fbclid?: string;
  gclid?: string;
  msclkid?: string;
  gaClientId?: string;
  utm?: Record<string, string>;
}

function subDomainIndex(domain: string): number {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  const ccSecondLevel = new Set(["com.br", "com.ar", "com.mx", "com.co", "co.uk", "com.au", "com.pt"]);
  return ccSecondLevel.has(parts.slice(-2).join(".")) ? 2 : 1;
}

function firstPartyCookie(name: string, value: string): string {
  // Cookie first-party de 400 dias: sobrevive melhor ao ITP do Safari do que
  // cookie criado só pelo JavaScript do Pixel.
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${60 * 60 * 24 * 400}; Secure; SameSite=Lax`;
}

async function ensureSession(
  request: Request,
  env: Env,
  visitorId: string,
  body: TrackBody,
): Promise<{ clickId: string; signedSrc: string; session: SessionRow }> {
  const secret = env.SESSION_SECRET ?? "";
  const existingClickId = await verifySignedClickId(body.src, secret);
  const browserFbp = cleanFbp(body.fbp);
  const browserFbc = cleanFbc(body.fbc);
  const index = subDomainIndex(env.SITE_DOMAIN);
  const fbp = browserFbp ?? `fb.${index}.${Date.now()}.${Math.floor(Math.random() * 9_000_000_000) + 1_000_000_000}`;
  const fbc = browserFbc ?? fbcFromFbclid(cleanText(body.fbclid, 256), index);
  const setCookies = [
    ...(browserFbp ? [] : [firstPartyCookie("_fbp", fbp)]),
    ...(fbc && !browserFbc ? [firstPartyCookie("_fbc", fbc)] : []),
  ];
  const ip = request.headers.get("CF-Connecting-IP") ?? undefined;
  const userAgent = (request.headers.get("User-Agent") ?? "").slice(0, 512);
  const cf = (request as Request & { cf?: { country?: string; region?: string; city?: string } }).cf;

  if (existingClickId) {
    const session = await env.DB.prepare(
      `SELECT click_id, visitor_id, fbp, fbc, ip, user_agent, city, region, country, landing_url
       FROM sessions WHERE click_id=? AND project_slug=?`,
    )
      .bind(existingClickId, env.PROJECT_SLUG)
      .first<SessionRow>();
    if (session) {
      session.fbp_source = browserFbp ? "pixel" : session.fbp ? "session" : "server";
      session.fbc_source = browserFbc ? "pixel" : fbc ? "server" : "none";
      session.pixel_blocked = browserFbp || browserFbc ? 0 : 1;
      session.setCookies = setCookies;
      if ((fbp && !session.fbp) || (fbc && !session.fbc)) {
        await env.DB.prepare(
          `UPDATE sessions SET fbp=COALESCE(fbp, ?), fbc=COALESCE(fbc, ?), updated_at=datetime('now') WHERE click_id=?`,
        )
          .bind(fbp ?? null, fbc ?? null, existingClickId)
          .run();
        session.fbp = session.fbp ?? fbp ?? null;
        session.fbc = session.fbc ?? fbc ?? null;
      }
      return { clickId: existingClickId, signedSrc: body.src as string, session };
    }
  }

  const clickId = crypto.randomUUID();
  const utm = body.utm ?? {};
  const landingUrl = cleanText(body.url, 1024);
  await env.DB.prepare(
    `INSERT INTO sessions (click_id, project_slug, visitor_id, fbp, fbc, fbclid, gclid, msclkid, ga_client_id,
       utm_source, utm_medium, utm_campaign, utm_content, utm_term,
       landing_url, referrer, ip, user_agent, country, region, city)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      clickId,
      env.PROJECT_SLUG,
      visitorId,
      fbp ?? null,
      fbc ?? null,
      cleanText(body.fbclid, 256) ?? null,
      cleanText(body.gclid, 256) ?? null,
      cleanText(body.msclkid, 256) ?? null,
      cleanText(body.gaClientId, 128) ?? null,
      cleanText(utm.utm_source, 200) ?? null,
      cleanText(utm.utm_medium, 200) ?? null,
      cleanText(utm.utm_campaign, 200) ?? null,
      cleanText(utm.utm_content, 200) ?? null,
      cleanText(utm.utm_term, 200) ?? null,
      landingUrl ?? null,
      cleanText(body.referrer, 1024) ?? null,
      ip ?? null,
      userAgent,
      cf?.country ?? null,
      cf?.region ?? null,
      cf?.city ?? null,
    )
    .run();

  return {
    clickId,
    signedSrc: await signClickId(clickId, secret),
    session: {
      click_id: clickId,
      visitor_id: visitorId,
      fbp: fbp ?? null,
      fbc: fbc ?? null,
      ip: ip ?? null,
      user_agent: userAgent,
      city: cf?.city ?? null,
      region: cf?.region ?? null,
      country: cf?.country ?? null,
      landing_url: landingUrl ?? null,
      ga_client_id: cleanText(body.gaClientId, 128) ?? null,
      fbp_source: browserFbp ? "pixel" : "server",
      fbc_source: browserFbc ? "pixel" : fbc ? "server" : "none",
      pixel_blocked: browserFbp || browserFbc ? 0 : 1,
      setCookies,
    },
  };
}

function withCookie(response: Response, setCookie?: string | (string | undefined)[]): Response {
  const cookies = (Array.isArray(setCookie) ? setCookie : [setCookie]).filter(
    (cookie): cookie is string => Boolean(cookie),
  );
  if (!cookies.length) return response;
  const headers = new Headers(response.headers);
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(response.body, { status: response.status, headers });
}

async function handleTrack(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.SESSION_SECRET) return jsonResponse({ ok: false, error: "Stack não configurada" }, 503);
  if (!isSameOrigin(request, env.SITE_DOMAIN)) return jsonResponse({ ok: false, error: "Origem inválida" }, 403);
  const userAgent = request.headers.get("User-Agent") ?? "";
  if (isObviousBot(userAgent)) return jsonResponse({ ok: true, ignored: true });
  if (!(await rateLimit(env, request, "track", 60))) return jsonResponse({ ok: false, error: "Muitas requisições" }, 429);

  const raw = await readBodyLimited(request, 16_384);
  if (raw === null) return jsonResponse({ ok: false, error: "Payload muito grande" }, 413);
  let body: TrackBody;
  try {
    body = JSON.parse(raw) as TrackBody;
  } catch {
    return jsonResponse({ ok: false, error: "JSON inválido" }, 400);
  }

  const eventName = body.eventName ?? "";
  if (!BROWSER_EVENTS.has(eventName)) {
    // Purchase, Lead e qualquer outro evento não entram por aqui.
    return jsonResponse({ ok: false, error: "Evento não permitido pelo navegador" }, 400);
  }
  if (!body.eventId || !isValidEventId(body.eventId)) {
    return jsonResponse({ ok: false, error: "eventId inválido" }, 400);
  }

  const { visitorId, setCookie } = await resolveVisitor(request, env);
  const { clickId, signedSrc, session } = await ensureSession(request, env, visitorId, body);

  // Valor sempre do servidor: o navegador não decide quanto vale o produto.
  const value = eventName === "PageView" ? undefined : productPrice(env);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO events (project_slug, event_name, event_id, click_id, source, value, currency,
       fbp_source, fbc_source, pixel_blocked)
     VALUES (?, ?, ?, ?, 'browser', ?, ?, ?, ?, ?)`,
  )
    .bind(
      env.PROJECT_SLUG, eventName, body.eventId, clickId, value ?? null, value ? env.CURRENCY : null,
      session.fbp_source ?? null, session.fbc_source ?? null, session.pixel_blocked ?? 0,
    )
    .run();

  if (inserted.meta.changes) {
    ctx.waitUntil(
      queueAndSendMetaEvent(env, {
        eventName,
        eventId: body.eventId,
        eventSourceUrl: cleanText(body.url, 1024) ?? session.landing_url ?? undefined,
        user: {
          externalId: visitorId,
          fbp: session.fbp ?? undefined,
          fbc: session.fbc ?? undefined,
          ip: request.headers.get("CF-Connecting-IP") ?? undefined,
          userAgent,
          city: session.city ?? undefined,
          state: session.region ?? undefined,
          country: session.country ?? undefined,
        },
        custom: value
          ? { value, currency: env.CURRENCY, contentName: env.PRODUCT_NAME, contentIds: [env.PROJECT_SLUG] }
          : undefined,
      }),
    );
  }

  if (eventName === "InitiateCheckout") {
    ctx.waitUntil(sendGa4Event(env, {
      name: "begin_checkout",
      clientId: session.ga_client_id,
      params: { value: value ?? 0, currency: env.CURRENCY },
    }).catch(() => undefined));
  }
  return withCookie(jsonResponse({ ok: true, src: signedSrc }), [setCookie, ...(session.setCookies ?? [])]);
}

async function verifyTurnstile(request: Request, env: Env, token: string | undefined): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return true; // opcional; recomendado ligar no formulário de lead
  if (!token) return false;
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.set("remoteip", ip);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  const result = (await response.json()) as { success?: boolean };
  return result.success === true;
}

async function handleLead(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.SESSION_SECRET) return jsonResponse({ ok: false, error: "Stack não configurada" }, 503);
  if (!isSameOrigin(request, env.SITE_DOMAIN)) return jsonResponse({ ok: false, error: "Origem inválida" }, 403);
  if (!(await rateLimit(env, request, "lead", 5))) return jsonResponse({ ok: false, error: "Muitas requisições" }, 429);

  const raw = await readBodyLimited(request, 16_384);
  if (raw === null) return jsonResponse({ ok: false, error: "Payload muito grande" }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "JSON inválido" }, 400);
  }

  if (body.consent !== true) return jsonResponse({ ok: false, error: "Consentimento obrigatório" }, 400);
  const name = cleanText(body.name, 160);
  const email = cleanText(body.email, 254)?.toLowerCase();
  const phone = cleanText(body.phone, 32);
  if (email && !isValidEmail(email)) return jsonResponse({ ok: false, error: "E-mail inválido" }, 400);
  if (!email && !phone) return jsonResponse({ ok: false, error: "Informe e-mail ou telefone" }, 400);
  if (!(await verifyTurnstile(request, env, cleanText(body.turnstileToken, 2048)))) {
    return jsonResponse({ ok: false, error: "Verificação anti-robô falhou" }, 403);
  }

  const { visitorId, setCookie } = await resolveVisitor(request, env);
  const { clickId, signedSrc, session } = await ensureSession(request, env, visitorId, {
    src: cleanText(body.src, 256),
    fbp: cleanText(body.fbp, 128),
    fbc: cleanText(body.fbc, 256),
    url: cleanText(body.url, 1024),
    utm: (body.utm as Record<string, string> | undefined) ?? {},
  });

  const eventId =
    typeof body.eventId === "string" && isValidEventId(body.eventId) ? body.eventId : crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO leads (project_slug, click_id, name, email, phone, origin) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(env.PROJECT_SLUG, clickId, name ?? null, email ?? null, phone ?? null, cleanText(body.origin, 120) ?? "form")
    .run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO events (project_slug, event_name, event_id, click_id, source)
     VALUES (?, 'Lead', ?, ?, 'browser')`,
  )
    .bind(env.PROJECT_SLUG, eventId, clickId)
    .run();

  const { firstName, lastName } = splitName(name);
  ctx.waitUntil(
    queueAndSendMetaEvent(env, {
      eventName: "Lead",
      eventId,
      eventSourceUrl: cleanText(body.url, 1024),
      user: {
        email,
        phone,
        firstName,
        lastName,
        externalId: visitorId,
        fbp: session.fbp ?? undefined,
        fbc: session.fbc ?? undefined,
        ip: request.headers.get("CF-Connecting-IP") ?? undefined,
        userAgent: request.headers.get("User-Agent") ?? undefined,
        city: session.city ?? undefined,
        state: session.region ?? undefined,
        country: session.country ?? undefined,
      },
      custom: { contentName: env.PRODUCT_NAME },
    }),
  );

  ctx.waitUntil(sendGa4Event(env, {
    name: "generate_lead",
    clientId: session.ga_client_id,
    email,
    params: { currency: env.CURRENCY },
  }).catch(() => undefined));
  return withCookie(jsonResponse({ ok: true, src: signedSrc }), [setCookie, ...(session.setCookies ?? [])]);
}

function approvedEventTime(approvedAt: string | undefined): number {
  if (approvedAt) {
    // Kiwify manda "YYYY-MM-DD HH:mm" em horário de Brasília.
    const iso = approvedAt.includes("T") ? approvedAt : `${approvedAt.replace(" ", "T")}:00-03:00`;
    const parsed = Date.parse(iso);
    const sevenDaysAgo = Date.now() - 7 * 24 * 3600 * 1000;
    if (Number.isFinite(parsed) && parsed >= sevenDaysAgo && parsed <= Date.now() + 3600_000) {
      return Math.floor(parsed / 1000);
    }
  }
  return Math.floor(Date.now() / 1000);
}

async function verifyPlatformWebhook(
  request: Request,
  env: Env,
  platform: PaymentPlatform,
  rawBody: string,
): Promise<boolean> {
  // Cada plataforma autentica do seu jeito. Sem o secret configurado na
  // Cloudflare, o webhook fica fechado (nada é gravado, nada vai pra Meta).
  if (platform === "kiwify") {
    if (!env.KIWIFY_WEBHOOK_TOKEN) return false;
    const signature = new URL(request.url).searchParams.get("signature");
    return verifyKiwifySignature(rawBody, signature, env.KIWIFY_WEBHOOK_TOKEN);
  }
  if (platform === "hotmart") {
    if (!env.HOTMART_HOTTOK) return false;
    const hottok = request.headers.get("X-HOTMART-HOTTOK") ?? "";
    return hottok.length > 0 && timingSafeEqual(hottok, env.HOTMART_HOTTOK);
  }
  // Eduzz: HMAC-SHA256 do corpo no header x-signature.
  if (!env.EDUZZ_WEBHOOK_SECRET) return false;
  return verifyHmacHex("SHA-256", rawBody, request.headers.get("x-signature"), env.EDUZZ_WEBHOOK_SECRET);
}

async function handlePaymentWebhook(
  request: Request,
  env: Env,
  platform: PaymentPlatform,
): Promise<Response> {
  if (!env.SESSION_SECRET) return jsonResponse({ ok: false, error: "Webhook não configurado" }, 503);
  const raw = await readBodyLimited(request, 262_144);
  if (raw === null) return jsonResponse({ ok: false, error: "Payload muito grande" }, 413);

  if (!(await verifyPlatformWebhook(request, env, platform, raw))) {
    return jsonResponse({ ok: false, error: "Assinatura inválida" }, 401);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return jsonResponse({ ok: false, error: "JSON inválido" }, 400);
  }
  const order = parsePaymentWebhook(platform, payload);
  if (!order) {
    // Inclui o ping de teste da Eduzz: responde 200 sem gravar nada.
    return jsonResponse({ ok: true, ignored: true });
  }

  const maxOrderValue = Number(env.MAX_ORDER_VALUE) || 0;
  const suspiciousValue = order.status === "paid" && maxOrderValue > 0 && order.totalValue > maxOrderValue;
  const status = suspiciousValue ? "review" : order.status;
  const storedOrderId = `${platform}:${order.orderId}`;

  const clickId = await verifySignedClickId(order.src, env.SESSION_SECRET);
  const session = clickId
    ? await env.DB.prepare(
        `SELECT click_id, visitor_id, fbp, fbc, ip, user_agent, city, region, country, landing_url, ga_client_id
         FROM sessions WHERE click_id=? AND project_slug=?`,
      )
        .bind(clickId, env.PROJECT_SLUG)
        .first<SessionRow>()
    : null;

  const existing = await env.DB.prepare(`SELECT status FROM orders WHERE order_id=?`)
    .bind(storedOrderId)
    .first<{ status: string }>();

  if (!existing) {
    await env.DB.prepare(
      `INSERT INTO orders (order_id, platform, is_order_bump, project_slug, click_id, product_id, product_name,
         total_value, currency, status, customer_name, customer_email, customer_phone,
         matched_click, raw_event_type, approved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        storedOrderId,
        platform,
        order.isOrderBump ? 1 : 0,
        env.PROJECT_SLUG,
        session?.click_id ?? null,
        order.productId ?? null,
        order.productName ?? env.PRODUCT_NAME,
        order.totalValue,
        order.currency,
        status,
        order.customerName ?? null,
        order.customerEmail ?? null,
        order.customerPhone ?? null,
        session ? 1 : 0,
        order.eventType,
        order.approvedAt ?? null,
      )
      .run();
    for (const item of order.items ?? []) {
      await env.DB.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, value, currency) VALUES (?, ?, ?, ?, ?)`,
      ).bind(storedOrderId, item.productId ?? null, item.name ?? null, item.value, item.currency).run();
    }
  } else if (existing.status !== status) {
    await env.DB.prepare(`UPDATE orders SET status=?, updated_at=datetime('now') WHERE order_id=?`)
      .bind(status, storedOrderId)
      .run();
  }

  // Purchase: só venda paga, só uma vez, valor vindo do webhook.
  // Bump da Hotmart vem como transação separada: por padrão ele entra na
  // receita do dashboard, mas não vira um segundo Purchase (para não contar
  // 2 conversões). Ligue HOTMART_SEND_BUMP_PURCHASE=true se preferir enviar.
  const alreadyPaid = existing?.status === "paid";
  const skipBumpPurchase =
    platform === "hotmart" && order.isOrderBump && env.HOTMART_SEND_BUMP_PURCHASE !== "true";
  if (status === "paid" && !alreadyPaid && !skipBumpPurchase) {
    const eventId = `purchase_${platform}_${order.orderId}`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO events (project_slug, event_name, event_id, click_id, source, value, currency)
       VALUES (?, 'Purchase', ?, ?, 'webhook', ?, ?)`,
    )
      .bind(env.PROJECT_SLUG, eventId, session?.click_id ?? null, order.totalValue, order.currency)
      .run();

    const { firstName, lastName } = splitName(order.customerName);
    await queueAndSendMetaEvent(env, {
      eventName: "Purchase",
      eventId,
      eventTime: approvedEventTime(order.approvedAt),
      eventSourceUrl: session?.landing_url ?? `https://${env.SITE_DOMAIN}/`,
      user: {
        email: order.customerEmail,
        phone: order.customerPhone,
        firstName,
        lastName,
        externalId: session?.visitor_id,
        fbp: session?.fbp ?? undefined,
        fbc: session?.fbc ?? undefined,
        ip: session?.ip ?? undefined,
        userAgent: session?.user_agent ?? undefined,
        city: session?.city ?? undefined,
        state: session?.region ?? undefined,
        country: session?.country ?? undefined,
      },
      custom: {
        value: order.totalValue,
        currency: order.currency,
        contentName: order.productName ?? env.PRODUCT_NAME,
        contentIds: (order.items ?? []).map((item) => item.productId).filter(Boolean) as string[],
        contents: (order.items ?? [])
          .filter((item) => item.productId)
          .map((item) => ({ id: item.productId as string, quantity: 1, item_price: item.value })),
        orderId: storedOrderId,
      },
    });
    // GA4 opcional, mesmo quando a venda não casou com o clique da página:
    // sem client_id ele simplesmente não roda.
    await sendGa4Event(env, {
      name: "purchase",
      clientId: session?.ga_client_id,
      email: order.customerEmail,
      params: {
        transaction_id: storedOrderId,
        value: order.totalValue,
        currency: order.currency,
        items: (order.items ?? []).map((item) => ({
          item_id: item.productId ?? env.PROJECT_SLUG,
          item_name: item.name ?? env.PRODUCT_NAME,
          price: item.value,
          quantity: 1,
          currency: item.currency,
        })),
      },
    }).catch(() => undefined);
  }

  return jsonResponse({ ok: true, platform, status, matchedClick: Boolean(session) });
}

async function isAdminAuthenticated(request: Request, env: Env): Promise<boolean> {
  if (await hasValidAdminSession(request, env)) return true;
  if (request.headers.get("Cf-Access-Jwt-Assertion")) {
    const auth = await verifyAccessRequest(request, env);
    return auth.ok;
  }
  return false;
}

function adminConfigured(env: Env): boolean {
  return adminPasswordConfigured(env) || Boolean(env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD);
}

async function handleAdminLogin(request: Request, env: Env): Promise<Response> {
  if (!adminPasswordConfigured(env)) {
    return jsonResponse(
      { ok: false, error: "Login por senha não configurado: coloque ADMIN_PASSWORD (16+ caracteres) e SESSION_SECRET como secrets na Cloudflare." },
      503,
    );
  }
  if (!isSameOrigin(request, env.SITE_DOMAIN)) return jsonResponse({ ok: false, error: "Origem inválida" }, 403);
  if (!(await rateLimit(env, request, "admin-login", 5))) {
    return jsonResponse({ ok: false, error: "Muitas tentativas. Aguarde um minuto." }, 429);
  }
  const raw = await readBodyLimited(request, 4096);
  if (raw === null) return jsonResponse({ ok: false, error: "Payload muito grande" }, 413);
  let password = "";
  try {
    password = String((JSON.parse(raw) as { password?: unknown }).password ?? "");
  } catch {
    return jsonResponse({ ok: false, error: "JSON inválido" }, 400);
  }
  if (!(await checkAdminPassword(env, password))) {
    return jsonResponse({ ok: false, error: "Senha incorreta" }, 401);
  }
  const response = jsonResponse({ ok: true });
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", await createAdminSessionCookie(env));
  return new Response(response.body, { status: 200, headers });
}

async function handleAdminStats(request: Request, env: Env): Promise<Response> {
  if (!adminConfigured(env)) {
    return jsonResponse(
      { ok: false, error: "Dashboard fechado: configure ADMIN_PASSWORD ou o Cloudflare Access. Veja o README." },
      503,
    );
  }
  if (!(await isAdminAuthenticated(request, env))) {
    return jsonResponse({ ok: false, error: "Acesso negado" }, 401);
  }
  const days = Number(new URL(request.url).searchParams.get("days") ?? 30);
  return jsonResponse(await getDashboardStats(env, days));
}

async function serveAsset(request: Request, env: Env, pathname: string): Promise<Response> {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = pathname;
  const asset = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(asset.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  headers.set("Cache-Control", "no-store");
  return new Response(asset.body, { status: asset.status, headers });
}

async function handleAdminPage(request: Request, env: Env): Promise<Response> {
  if (!adminConfigured(env)) {
    return new Response(
      "Dashboard fechado: coloque ADMIN_PASSWORD (senha grande, 16+ caracteres) e SESSION_SECRET como secrets na Cloudflare. Veja o README.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS } },
    );
  }
  if (!(await isAdminAuthenticated(request, env))) {
    return serveAsset(request, env, "/login.html");
  }
  return serveAsset(request, env, "/admin.html");
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") return jsonResponse({ ok: true, project: env.PROJECT_SLUG });
      if (url.pathname === "/api/track" && request.method === "POST") return handleTrack(request, env, ctx);
      if (url.pathname === "/api/lead" && request.method === "POST") return handleLead(request, env, ctx);
      if (url.pathname === "/webhooks/kiwify" && request.method === "POST") return handlePaymentWebhook(request, env, "kiwify");
      if (url.pathname === "/webhooks/hotmart" && request.method === "POST") return handlePaymentWebhook(request, env, "hotmart");
      if (url.pathname === "/webhooks/eduzz" && request.method === "POST") return handlePaymentWebhook(request, env, "eduzz");
      if (url.pathname === "/api/admin/login" && request.method === "POST") return handleAdminLogin(request, env);
      if (url.pathname === "/api/admin/logout" && request.method === "POST") {
        const response = jsonResponse({ ok: true });
        const headers = new Headers(response.headers);
        headers.append("Set-Cookie", clearAdminSessionCookie());
        return new Response(response.body, { status: 200, headers });
      }
      if (url.pathname === "/api/admin/stats" && request.method === "GET") return handleAdminStats(request, env);
      if (url.pathname === "/admin" || url.pathname === "/admin/") return handleAdminPage(request, env);
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/webhooks/")) {
        return jsonResponse({ ok: false, error: "Rota não encontrada" }, 404);
      }

      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
      return new Response(asset.body, { status: asset.status, headers });
    } catch {
      // Erro genérico para fora; detalhe só nos logs da Cloudflare, sem PII/secret.
      console.error("Erro interno", url.pathname);
      return jsonResponse({ ok: false, error: "Erro interno" }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === "17 * * * *") {
      ctx.waitUntil(syncAdSpend(env).then(() => undefined));
    } else {
      ctx.waitUntil(
        (async () => {
          await retryFailedDeliveries(env);
          const cutoff = Math.floor(Date.now() / 60000) - 120;
          await env.DB.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(cutoff).run();
        })(),
      );
    }
  },
};
