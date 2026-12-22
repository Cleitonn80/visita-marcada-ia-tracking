import type { Env } from "./env";

// Proteção do dashboard com Cloudflare Access.
// O Worker valida a assinatura do JWT que o Access injeta (Cf-Access-Jwt-Assertion).
// Sem Access configurado, o dashboard fica FECHADO (503) — nunca aberto por engano.

interface AccessClaims {
  aud?: string | string[];
  email?: string;
  exp?: number;
  iss?: string;
}

let jwksCache: { teamDomain: string; keys: JsonWebKey[]; fetchedAt: number } | null = null;

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeJsonPart(value: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(value))) as Record<string, unknown>;
}

async function getJwks(teamDomain: string): Promise<JsonWebKey[]> {
  if (jwksCache && jwksCache.teamDomain === teamDomain && Date.now() - jwksCache.fetchedAt < 3600_000) {
    return jwksCache.keys;
  }
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error("Não foi possível buscar as chaves do Cloudflare Access");
  const body = (await response.json()) as { keys?: JsonWebKey[] };
  const keys = body.keys ?? [];
  jwksCache = { teamDomain, keys, fetchedAt: Date.now() };
  return keys;
}

export async function verifyAccessRequest(
  request: Request,
  env: Env,
): Promise<{ ok: true; email?: string } | { ok: false; status: number; error: string }> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.CF_ACCESS_AUD?.trim();
  if (!teamDomain || !aud) {
    return {
      ok: false,
      status: 503,
      error: "Dashboard fechado: configure o Cloudflare Access (CF_ACCESS_TEAM_DOMAIN e CF_ACCESS_AUD). Veja o README.",
    };
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return { ok: false, status: 401, error: "Acesso negado" };

  try {
    const [headerPart, payloadPart, signaturePart] = token.split(".");
    if (!headerPart || !payloadPart || !signaturePart) throw new Error("JWT inválido");
    const header = decodeJsonPart(headerPart) as { kid?: string; alg?: string };
    const claims = decodeJsonPart(payloadPart) as AccessClaims;
    if (header.alg !== "RS256") throw new Error("Algoritmo inesperado");

    const keys = await getJwks(teamDomain);
    const jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid) ?? keys[0];
    if (!jwk) throw new Error("Chave do Access não encontrada");

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64UrlToBytes(signaturePart),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
    if (!valid) throw new Error("Assinatura inválida");

    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(aud)) throw new Error("AUD inválido");
    if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error("Sessão expirada");
    if (claims.iss && claims.iss !== `https://${teamDomain}`) throw new Error("Emissor inválido");

    const allowed = (env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (allowed.length && (!claims.email || !allowed.includes(claims.email.toLowerCase()))) {
      return { ok: false, status: 403, error: "E-mail sem permissão para este dashboard" };
    }
    return { ok: true, email: claims.email };
  } catch {
    return { ok: false, status: 401, error: "Acesso negado" };
  }
}
