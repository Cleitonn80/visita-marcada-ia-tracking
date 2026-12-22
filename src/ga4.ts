import type { Env } from "./env";
import { sha256Hex } from "./security";

// GA4 Measurement Protocol (opcional): só roda se GA4_MEASUREMENT_ID (var) e
// GA4_API_SECRET (secret na Cloudflare) estiverem configurados.
// O client_id vem do cookie _ga capturado na sessão; sem ele, o GA4 não
// consegue ligar a conversão à visita original.

export interface Ga4Event {
  name: "generate_lead" | "begin_checkout" | "purchase" | "view_item";
  clientId?: string | null;
  email?: string;
  params?: Record<string, unknown>;
}

export async function sendGa4Event(env: Env, event: Ga4Event): Promise<void> {
  if (!env.GA4_MEASUREMENT_ID || !env.GA4_API_SECRET || !event.clientId) return;
  const payload: Record<string, unknown> = {
    client_id: event.clientId,
    events: [{ name: event.name, params: { engagement_time_msec: 100, ...(event.params ?? {}) } }],
  };
  if (event.email) {
    payload.user_properties = { email_hash: { value: await sha256Hex(event.email.toLowerCase().trim()) } };
  }
  const url =
    `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(env.GA4_MEASUREMENT_ID)}` +
    `&api_secret=${encodeURIComponent(env.GA4_API_SECRET)}`;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
