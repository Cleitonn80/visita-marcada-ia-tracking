import type { Env } from "./env";
import { hashPii, hashPhone } from "./security";

// Versão da Graph/Marketing API. Atualize aqui quando a Meta anunciar o fim
// do suporte e valide no Test Events antes de ligar tráfego.
export const META_API_VERSION = "v25.0";

export interface MetaEventInput {
  eventName: string;
  eventId: string;
  eventTime?: number; // segundos
  eventSourceUrl?: string;
  actionSource?: "website" | "system_generated";
  user: {
    email?: string;
    phone?: string;
    firstName?: string;
    lastName?: string;
    city?: string;
    state?: string;
    country?: string;
    externalId?: string;
    fbp?: string;
    fbc?: string;
    ip?: string;
    userAgent?: string;
  };
  custom?: {
    value?: number;
    currency?: string;
    contentName?: string;
    contentIds?: string[];
    orderId?: string;
    contents?: Array<{ id: string; quantity: number; item_price: number }>;
  };
}

/**
 * Monta o payload da Conversions API.
 * Dados pessoais vão em SHA-256. fbp/fbc/IP/user-agent vão sem hash (regra da Meta).
 * O token NÃO entra no payload guardado: ele só é usado na hora do envio.
 */
export async function buildMetaPayload(env: Env, input: MetaEventInput): Promise<Record<string, unknown>> {
  const u = input.user;
  const userData: Record<string, unknown> = {};
  const em = await hashPii(u.email);
  if (em) userData.em = [em];
  const ph = await hashPhone(u.phone);
  if (ph) userData.ph = [ph];
  const fn = await hashPii(u.firstName);
  if (fn) userData.fn = [fn];
  const ln = await hashPii(u.lastName);
  if (ln) userData.ln = [ln];
  const ct = await hashPii(u.city);
  if (ct) userData.ct = [ct];
  const st = await hashPii(u.state);
  if (st) userData.st = [st];
  const country = await hashPii(u.country ?? "br");
  if (country) userData.country = [country];
  const externalId = await hashPii(u.externalId);
  if (externalId) userData.external_id = [externalId];
  if (u.fbp) userData.fbp = u.fbp;
  if (u.fbc) userData.fbc = u.fbc;
  if (u.ip) userData.client_ip_address = u.ip;
  if (u.userAgent) userData.client_user_agent = u.userAgent.slice(0, 512);

  const customData: Record<string, unknown> = {};
  if (input.custom?.value !== undefined) customData.value = input.custom.value;
  if (input.custom?.currency) customData.currency = input.custom.currency;
  if (input.custom?.contentName) customData.content_name = input.custom.contentName;
  if (input.custom?.contentIds?.length) {
    customData.content_ids = input.custom.contentIds;
    customData.content_type = "product";
  }
  if (input.custom?.orderId) customData.order_id = input.custom.orderId;
  if (input.custom?.contents?.length) {
    customData.contents = input.custom.contents;
    customData.num_items = input.custom.contents.reduce((sum, item) => sum + item.quantity, 0);
  }

  const event: Record<string, unknown> = {
    event_name: input.eventName,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    event_id: input.eventId,
    action_source: input.actionSource ?? "website",
    user_data: userData,
  };
  if (input.eventSourceUrl) event.event_source_url = input.eventSourceUrl;
  if (Object.keys(customData).length) event.custom_data = customData;

  const payload: Record<string, unknown> = { data: [event] };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;
  return payload;
}

async function postToMeta(env: Env, payload: Record<string, unknown>): Promise<{ ok: boolean; detail: string }> {
  if (!env.META_CAPI_ACCESS_TOKEN) return { ok: false, detail: "META_CAPI_ACCESS_TOKEN não configurado" };
  const url = `https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(env.META_PIXEL_ID)}/events`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Token no cabeçalho, nunca na URL (URL vaza em log) e nunca na página.
        Authorization: `Bearer ${env.META_CAPI_ACCESS_TOKEN}`,
      },
      body: JSON.stringify(payload),
    });
    const text = (await response.text()).slice(0, 500);
    return { ok: response.ok, detail: `HTTP ${response.status} ${text}` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "erro de rede" };
  }
}

/**
 * Grava na outbox (idempotente por event_id) e tenta enviar.
 * Se a Meta falhar, o cron reenvia com backoff. Evento duplicado não reenvia.
 */
export async function queueAndSendMetaEvent(
  env: Env,
  input: MetaEventInput,
): Promise<{ queued: boolean; sent: boolean; duplicate: boolean }> {
  const payload = await buildMetaPayload(env, input);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO meta_deliveries (project_slug, event_name, event_id, payload_json)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(env.PROJECT_SLUG, input.eventName, input.eventId, JSON.stringify(payload))
    .run();

  if (!inserted.meta.changes) return { queued: false, sent: false, duplicate: true };

  const result = await postToMeta(env, payload);
  if (result.ok) {
    await env.DB.prepare(
      `UPDATE meta_deliveries SET status='sent', attempts=attempts+1, meta_response=?, sent_at=datetime('now')
       WHERE project_slug=? AND event_name=? AND event_id=?`,
    )
      .bind(result.detail, env.PROJECT_SLUG, input.eventName, input.eventId)
      .run();
    return { queued: true, sent: true, duplicate: false };
  }

  await env.DB.prepare(
    `UPDATE meta_deliveries SET status='failed', attempts=attempts+1, last_error=?,
       next_retry_at=datetime('now', '+2 minutes')
     WHERE project_slug=? AND event_name=? AND event_id=?`,
  )
    .bind(result.detail, env.PROJECT_SLUG, input.eventName, input.eventId)
    .run();
  return { queued: true, sent: false, duplicate: false };
}

/** Reenvia entregas que falharam (chamado pelo cron). Máximo de 6 tentativas. */
export async function retryFailedDeliveries(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT id, payload_json, attempts FROM meta_deliveries
     WHERE project_slug=? AND status='failed' AND attempts < 6
       AND (next_retry_at IS NULL OR next_retry_at <= datetime('now'))
     ORDER BY id LIMIT 50`,
  )
    .bind(env.PROJECT_SLUG)
    .all<{ id: number; payload_json: string; attempts: number }>();

  let sent = 0;
  for (const row of results) {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const result = await postToMeta(env, payload);
    if (result.ok) {
      sent++;
      await env.DB.prepare(
        `UPDATE meta_deliveries SET status='sent', attempts=attempts+1, meta_response=?, sent_at=datetime('now') WHERE id=?`,
      )
        .bind(result.detail, row.id)
        .run();
    } else {
      const delayMinutes = Math.min(60, 2 ** (row.attempts + 1));
      await env.DB.prepare(
        `UPDATE meta_deliveries SET attempts=attempts+1, last_error=?,
           next_retry_at=datetime('now', ?)
         WHERE id=?`,
      )
        .bind(result.detail, `+${delayMinutes} minutes`, row.id)
        .run();
    }
  }
  return sent;
}
