import { describe, expect, it } from "vitest";
import { parseEduzzWebhook, parseHotmartWebhook, parseKiwifyWebhook } from "../src/payments";

describe("Kiwify", () => {
  it("lê compra aprovada com valor total e src", () => {
    const order = parseKiwifyWebhook({
      webhook_event_type: "order_approved",
      order_status: "paid",
      order_id: "pedido-123",
      order_total: 134,
      currency: "BRL",
      product: { name: "Produto + Bump" },
      customer: { name: "Maria Silva", email: "MARIA@exemplo.com", mobile: "62999990000" },
      tracking: { src: "click.assinatura" },
      approved_date: "2026-12-22 10:30",
    });
    expect(order?.platform).toBe("kiwify");
    expect(order?.status).toBe("paid");
    expect(order?.totalValue).toBe(134);
    expect(order?.src).toBe("click.assinatura");
  });

  it("lê o payload real embrulhado em order, com charge_amount em centavos", () => {
    const order = parseKiwifyWebhook({
      order: {
        webhook_event_type: "order_approved",
        order_status: "paid",
        order_id: "uuid-do-pedido",
        Product: { product_id: "prod-1", product_name: "Produto" },
        Customer: { full_name: "Maria Silva", email: "maria@exemplo.com", mobile: "62999990000" },
        Commissions: { charge_amount: 13400, currency: "BRL" },
        TrackingParameters: { sck: "click.assinatura", utm_campaign: "campanha" },
      },
    });
    expect(order?.status).toBe("paid");
    expect(order?.totalValue).toBe(134);
    expect(order?.src).toBe("click.assinatura");
    expect(order?.productId).toBe("prod-1");
    expect(order?.platformUtm?.utm_campaign).toBe("campanha");
  });

  it("Pix gerado não é venda e sem valor não vira venda", () => {
    expect(
      parseKiwifyWebhook({ webhook_event_type: "pix_created", order_id: "1", order_total: 97 })?.status,
    ).toBe("waiting_payment");
    expect(parseKiwifyWebhook({ order_id: "x", order_status: "paid" })).toBeNull();
  });
});

describe("Hotmart", () => {
  const payload = {
    event: "PURCHASE_APPROVED",
    data: {
      product: { id: 123, name: "Curso Teste" },
      buyer: {
        name: "João Souza",
        email: "JOAO@exemplo.com",
        checkout_phone: "5562999990000",
      },
      purchase: {
        transaction: "HP02316330308193",
        status: "APPROVED",
        price: { value: 197.0, currency_value: "BRL" },
        origin: { xcod: "click.assinatura", sck: "facebook|cpc|campanha|criativo|termo" },
        approved_date: 1766400000000,
      },
    },
  };

  it("lê compra aprovada 2.0.0 com origem", () => {
    const order = parseHotmartWebhook(payload);
    expect(order?.platform).toBe("hotmart");
    expect(order?.status).toBe("paid");
    expect(order?.orderId).toBe("HP02316330308193");
    expect(order?.totalValue).toBe(197);
    expect(order?.src).toBe("click.assinatura");
    expect(order?.customerEmail).toBe("joao@exemplo.com");
    expect(order?.platformUtm?.utm_campaign).toBe("campanha");
  });

  it("marca order bump como transação separada", () => {
    const bump = structuredClone(payload) as typeof payload & {
      data: { purchase: Record<string, unknown> };
    };
    bump.data.purchase.order_bump = {
      is_order_bump: true,
      parent_purchase_transaction: "HP-PAI",
    };
    const order = parseHotmartWebhook(bump);
    expect(order?.isOrderBump).toBe(true);
    expect(order?.parentOrderId).toBe("HP-PAI");
  });

  it("reembolso e boleto impresso não são venda", () => {
    expect(parseHotmartWebhook({ ...payload, event: "PURCHASE_REFUNDED" })?.status).toBe("refunded");
    expect(parseHotmartWebhook({ ...payload, event: "PURCHASE_BILLET_PRINTED" })?.status).toBe(
      "waiting_payment",
    );
  });
});

describe("Eduzz", () => {
  const payload = {
    id: "evento-1",
    event: "myeduzz.invoice_paid",
    sentDate: "2026-12-22T15:00:00.000Z",
    data: {
      status: "paid",
      paidAt: "2026-12-22T14:58:00.000Z",
      paymentMethod: "pix",
      price: { currency: "BRL", value: 147.9 },
      paid: { currency: "BRL", value: 147.9 },
      buyer: { name: "Ana Souza", email: "ANA@exemplo.com", cellphone: "62999990000" },
      items: [{ productId: "P567", name: "Curso de Marketing", isBump: false }],
      transaction: { id: "123456" },
      tracker: { code1: "click.assinatura" },
      utm: { source: "facebook", campaign: "campanha-teste" },
    },
  };

  it("lê fatura paga com tracker.code1", () => {
    const order = parseEduzzWebhook(payload);
    expect(order?.platform).toBe("eduzz");
    expect(order?.status).toBe("paid");
    expect(order?.orderId).toBe("123456");
    expect(order?.totalValue).toBe(147.9);
    expect(order?.src).toBe("click.assinatura");
    expect(order?.customerPhone).toBe("62999990000");
  });

  it("ping de teste é ignorado e fatura aberta não é venda", () => {
    expect(parseEduzzWebhook({ event: "ping", data: { message: "ping" } })).toBeNull();
    expect(
      parseEduzzWebhook({ ...payload, event: "myeduzz.invoice_opened", data: { ...payload.data, status: "opened" } })
        ?.status,
    ).toBe("waiting_payment");
  });
});
