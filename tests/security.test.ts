import { describe, expect, it } from "vitest";
import {
  cleanFbc,
  cleanFbp,
  hashPhone,
  hashPii,
  isSameOrigin,
  signClickId,
  verifyKiwifySignature,
  verifySignedClickId,
} from "../src/security";

describe("hash de dados pessoais", () => {
  it("normaliza e-mail antes do SHA-256", async () => {
    expect(await hashPii("  Pessoa@Exemplo.com ")).toBe(await hashPii("pessoa@exemplo.com"));
    expect(await hashPii("pessoa@exemplo.com")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("telefone ganha DDI 55 quando vem sem", async () => {
    expect(await hashPhone("(62) 99999-0000")).toBe(await hashPhone("5562999990000"));
  });
});

describe("click_id assinado (src do checkout)", () => {
  const secret = "segredo-de-teste";
  const clickId = "123e4567-e89b-12d3-a456-426614174000";

  it("aceita src assinado válido", async () => {
    const signed = await signClickId(clickId, secret);
    expect(await verifySignedClickId(signed, secret)).toBe(clickId);
  });

  it("rejeita src inventado ou adulterado", async () => {
    expect(await verifySignedClickId(clickId, secret)).toBeNull();
    const signed = await signClickId(clickId, secret);
    expect(await verifySignedClickId(`${signed}x`, secret)).toBeNull();
    expect(await verifySignedClickId(signed, "outro-segredo")).toBeNull();
  });
});

describe("assinatura do webhook Kiwify", () => {
  it("aceita HMAC-SHA1 correto e rejeita o resto", async () => {
    const body = JSON.stringify({ order_id: "abc", order_status: "paid" });
    const token = "token-do-webhook";
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(token),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const signature = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    expect(await verifyKiwifySignature(body, signature, token)).toBe(true);
    expect(await verifyKiwifySignature(body, "assinatura-falsa", token)).toBe(false);
    expect(await verifyKiwifySignature(body, null, token)).toBe(false);
    // Corpo adulterado depois de assinado não passa (compra falsa).
    expect(await verifyKiwifySignature(body.replace("abc", "xyz"), signature, token)).toBe(false);
  });
});

describe("origem e cookies da Meta", () => {
  it("só aceita a própria origem nos endpoints do navegador", () => {
    const good = new Request("https://exemplo.com.br/api/track", {
      method: "POST",
      headers: { Origin: "https://exemplo.com.br" },
    });
    const bad = new Request("https://exemplo.com.br/api/track", {
      method: "POST",
      headers: { Origin: "https://site-malicioso.example" },
    });
    expect(isSameOrigin(good, "exemplo.com.br")).toBe(true);
    expect(isSameOrigin(bad, "exemplo.com.br")).toBe(false);
  });

  it("descarta _fbp/_fbc fora do formato", () => {
    expect(cleanFbp("fb.1.1700000000000.123456789")).toBe("fb.1.1700000000000.123456789");
    expect(cleanFbp("qualquer-coisa")).toBeUndefined();
    expect(cleanFbc("fb.1.1700000000000.AbC_123-xyz")).toBe("fb.1.1700000000000.AbC_123-xyz");
    expect(cleanFbc("javascript:alert(1)")).toBeUndefined();
  });
});
