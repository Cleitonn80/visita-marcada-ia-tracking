import type { Env } from "./env";
import { parseCookies, sha256Hex, timingSafeEqual } from "./security";

// Login do dashboard por senha grande.
// A senha vive como secret ADMIN_PASSWORD na Cloudflare (você coloca lá;
// o Worker lê de env.ADMIN_PASSWORD — nenhum valor fica no código/GitHub).
// Depois do login, o navegador guarda um cookie de sessão assinado
// (HttpOnly, Secure, SameSite=Strict, 12h). A senha não vai no cookie.

const COOKIE_NAME = "trk_admin";
const SESSION_HOURS = 12;
export const MIN_ADMIN_PASSWORD_LENGTH = 16;

export function adminPasswordConfigured(env: Env): boolean {
  return Boolean(env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length >= MIN_ADMIN_PASSWORD_LENGTH && env.SESSION_SECRET);
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compara a senha digitada com o secret sem vazar tempo de comparação. */
export async function checkAdminPassword(env: Env, provided: string): Promise<boolean> {
  if (!adminPasswordConfigured(env) || !provided) return false;
  const [providedHash, expectedHash] = await Promise.all([
    sha256Hex(provided),
    sha256Hex(env.ADMIN_PASSWORD as string),
  ]);
  return timingSafeEqual(providedHash, expectedHash);
}

export async function createAdminSessionCookie(env: Env): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  const nonce = crypto.randomUUID();
  const signature = await hmacHex(env.SESSION_SECRET as string, `admin:${expiresAt}:${nonce}`);
  const value = `${expiresAt}.${nonce}.${signature}`;
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Max-Age=${SESSION_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearAdminSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export async function hasValidAdminSession(request: Request, env: Env): Promise<boolean> {
  if (!env.SESSION_SECRET) return false;
  const cookies = parseCookies(request.headers.get("Cookie"));
  const value = cookies[COOKIE_NAME];
  if (!value) return false;
  const [expiresRaw, nonce, signature] = value.split(".");
  const expiresAt = Number(expiresRaw);
  if (!expiresAt || !nonce || !signature) return false;
  if (expiresAt * 1000 < Date.now()) return false;
  const expected = await hmacHex(env.SESSION_SECRET, `admin:${expiresAt}:${nonce}`);
  return timingSafeEqual(expected, signature);
}
