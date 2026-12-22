import { describe, expect, it } from "vitest";
import {
  adminPasswordConfigured,
  checkAdminPassword,
  createAdminSessionCookie,
  hasValidAdminSession,
} from "../src/admin-auth";
import type { Env } from "../src/env";

const env = {
  SESSION_SECRET: "segredo-de-sessao-para-teste-123456",
  ADMIN_PASSWORD: "uma-senha-bem-grande-de-teste",
} as Env;

describe("senha do dashboard", () => {
  it("exige senha grande (16+ caracteres)", () => {
    expect(adminPasswordConfigured(env)).toBe(true);
    expect(adminPasswordConfigured({ ...env, ADMIN_PASSWORD: "curta" } as Env)).toBe(false);
    expect(adminPasswordConfigured({ ...env, ADMIN_PASSWORD: undefined } as Env)).toBe(false);
  });

  it("aceita só a senha certa", async () => {
    expect(await checkAdminPassword(env, "uma-senha-bem-grande-de-teste")).toBe(true);
    expect(await checkAdminPassword(env, "senha-errada-bem-grande")).toBe(false);
    expect(await checkAdminPassword(env, "")).toBe(false);
  });

  it("cookie de sessão assinado valida e adulterado não", async () => {
    const setCookie = await createAdminSessionCookie(env);
    const cookieValue = setCookie.split(";")[0];
    const request = new Request("https://exemplo.com.br/admin", {
      headers: { Cookie: cookieValue },
    });
    expect(await hasValidAdminSession(request, env)).toBe(true);

    const forged = new Request("https://exemplo.com.br/admin", {
      headers: { Cookie: `${cookieValue}x` },
    });
    expect(await hasValidAdminSession(forged, env)).toBe(false);

    const noCookie = new Request("https://exemplo.com.br/admin");
    expect(await hasValidAdminSession(noCookie, env)).toBe(false);
  });
});
