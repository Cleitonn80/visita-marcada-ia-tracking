// Utilidades de segurança. Nenhuma função aqui loga valor de secret ou PII.

const encoder = new TextEncoder();

export function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

/** Normaliza e aplica SHA-256 do jeito que a Meta exige para dados pessoais. */
export async function hashPii(value: string | undefined | null): Promise<string | undefined> {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  return sha256Hex(normalized);
}

/** Telefone: só dígitos, com código do país. Assume Brasil (55) se vier sem DDI. */
export async function hashPhone(value: string | undefined | null): Promise<string | undefined> {
  if (!value) return undefined;
  let digits = value.replace(/\D/g, "");
  if (!digits) return undefined;
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return sha256Hex(digits);
}

async function hmacHex(algorithm: "SHA-1" | "SHA-256", secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: algorithm },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

/** Comparação em tempo constante para assinaturas e tokens. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Assinatura do webhook da Kiwify: HMAC-SHA1 do corpo bruto,
 * enviado em ?signature=..., com o token do webhook como chave.
 */
export async function verifyKiwifySignature(
  rawBody: string,
  signature: string | null,
  token: string,
): Promise<boolean> {
  if (!signature || !token) return false;
  const expected = await hmacHex("SHA-1", token, rawBody);
  return timingSafeEqual(expected.toLowerCase(), signature.trim().toLowerCase());
}

/**
 * O click_id que vai no `src` do checkout é assinado.
 * Assim ninguém inventa um src para colar uma venda numa sessão alheia
 * nem para forjar atribuição: sem a assinatura, o clique é ignorado.
 */
export async function signClickId(clickId: string, secret: string): Promise<string> {
  const sig = await hmacHex("SHA-256", secret, `click:${clickId}`);
  return `${clickId}.${sig.slice(0, 32)}`;
}

export async function verifySignedClickId(
  signed: string | null | undefined,
  secret: string,
): Promise<string | null> {
  if (!signed || !secret) return null;
  const [clickId, sig] = signed.split(".");
  if (!clickId || !sig || !/^[0-9a-f-]{36}$/i.test(clickId)) return null;
  const expected = await signClickId(clickId, secret);
  return timingSafeEqual(expected, signed) ? clickId : null;
}

/** Cookie de visitante assinado (HttpOnly): o navegador não consegue forjar outro. */
export async function signVisitorId(visitorId: string, secret: string): Promise<string> {
  const sig = await hmacHex("SHA-256", secret, `visitor:${visitorId}`);
  return `${visitorId}.${sig.slice(0, 32)}`;
}

export async function verifyVisitorCookie(
  value: string | null,
  secret: string,
): Promise<string | null> {
  if (!value || !secret) return null;
  const [visitorId] = value.split(".");
  if (!visitorId || !/^[0-9a-f-]{36}$/i.test(visitorId)) return null;
  const expected = await signVisitorId(visitorId, secret);
  return timingSafeEqual(expected, value) ? visitorId : null;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

/**
 * Endpoints chamados pelo navegador só aceitam a própria origem.
 * Isso bloqueia outro site (ou um script solto) de injetar eventos no seu funil.
 */
export function isSameOrigin(request: Request, siteDomain: string): boolean {
  const origin = request.headers.get("Origin");
  const referer = request.headers.get("Referer");
  const host = new URL(request.url).hostname;
  const allowed = new Set([siteDomain, `www.${siteDomain}`, host]);
  if (host === "localhost" || host === "127.0.0.1") return true; // desenvolvimento local
  const candidate = origin ?? referer;
  if (!candidate) return false;
  try {
    return allowed.has(new URL(candidate).hostname);
  } catch {
    return false;
  }
}

export function isObviousBot(userAgent: string): boolean {
  return /bot|crawler|spider|headless|curl|wget|python-requests|facebookexternalhit/i.test(userAgent);
}

export function cleanText(value: unknown, maxLength = 300): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed || undefined;
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

export function isValidEventId(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

/** _fbp e _fbc têm formato conhecido; qualquer outra coisa é descartada. */
export function cleanFbp(value: unknown): string | undefined {
  const v = cleanText(value, 128);
  return v && /^fb\.\d+\.\d+\.\d+$/.test(v) ? v : undefined;
}

export function cleanFbc(value: unknown): string | undefined {
  const v = cleanText(value, 256);
  return v && /^fb\.\d+\.\d+\.[A-Za-z0-9_-]+$/.test(v) ? v : undefined;
}

export function fbcFromFbclid(fbclid: string | undefined, subDomainIndex = 1): string | undefined {
  if (!fbclid || !/^[A-Za-z0-9_-]{10,256}$/.test(fbclid)) return undefined;
  return `fb.${subDomainIndex}.${Date.now()}.${fbclid}`;
}

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS },
  });
}

/** Lê o corpo com limite de tamanho. Retorna null se passar do limite. */
export async function readBodyLimited(request: Request, maxBytes: number): Promise<string | null> {
  const text = await request.text();
  if (encoder.encode(text).byteLength > maxBytes) return null;
  return text;
}

/** HMAC genérico em hex (Eduzz usa SHA-256 no header x-signature). */
export async function verifyHmacHex(
  algorithm: "SHA-1" | "SHA-256",
  rawBody: string,
  signature: string | null,
  secret: string,
): Promise<boolean> {
  if (!signature || !secret) return false;
  const expected = await hmacHex(algorithm, secret, rawBody);
  return timingSafeEqual(expected.toLowerCase(), signature.trim().toLowerCase());
}
