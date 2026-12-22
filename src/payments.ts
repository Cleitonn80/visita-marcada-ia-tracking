// Adaptadores de webhook das plataformas de pagamento: Kiwify, Hotmart e Eduzz.
// Todos convertem para o mesmo formato interno. Purchase só nasce daqui,
// depois da validação de assinatura/token de cada plataforma.
//
// IMPORTANTE: payload pode variar por conta/produto. Antes de ligar tráfego,
// envie um webhook de teste em cada plataforma que for usar e confira os campos.
// Se algum nome vier diferente, ajuste SÓ este arquivo e adicione um teste
// em tests/payments.test.ts com o payload real anonimizado.

export type PaymentPlatform = "kiwify" | "hotmart" | "eduzz";
export type OrderStatus = "paid" | "refunded" | "chargeback" | "waiting_payment" | "refused" | "review";

export interface ParsedOrder {
  platform: PaymentPlatform;
  orderId: string;
  status: OrderStatus;
  eventType: string;
  totalValue: number;
  currency: string;
  productId?: string;
  productName?: string;
  items?: Array<{ productId?: string; name?: string; value: number; currency: string }>;
  platformUtm?: Record<string, string | undefined>;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  /** click_id assinado que foi no link do checkout (src/sck/xcod/code1). */
  src?: string;
  approvedAt?: string;
  isOrderBump?: boolean;
  parentOrderId?: string;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function pickString(obj: Json, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

function pickNumber(obj: Json, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function splitName(fullName: string | undefined): { firstName?: string; lastName?: string } {
  if (!fullName) return {};
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return {};
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || undefined };
}

// ---------------------------------------------------------------- Kiwify
// Webhook: Apps > Webhooks. Assinatura HMAC-SHA1 em ?signature= (ver security.ts).
// O src do checkout volta em tracking.src.

function kiwifyStatus(eventType: string, orderStatus: string): OrderStatus {
  const e = eventType.toLowerCase();
  const s = orderStatus.toLowerCase();
  if (e.includes("refund") || e.includes("reembols") || s === "refunded") return "refunded";
  if (e.includes("chargeback") || s === "chargedback" || s === "chargeback") return "chargeback";
  if (e.includes("approved") || e.includes("aprovada") || s === "paid" || s === "approved") return "paid";
  if (s.includes("waiting") || e.includes("pix") || e.includes("billet") || e.includes("boleto")) {
    return "waiting_payment";
  }
  if (s.includes("refused") || s.includes("recus")) return "refused";
  return "review";
}

export function parseKiwifyWebhook(payload: unknown): ParsedOrder | null {
  const envelope = asObject(payload);
  const root = asObject(envelope.order ?? envelope);
  const customer = asObject(root.customer ?? root.Customer ?? root.buyer);
  const product = asObject(root.product ?? root.Product);
  const tracking = asObject(root.TrackingParameters ?? root.tracking ?? root.Tracking ?? root.tracking_parameters);
  const commissions = asObject(root.Commissions ?? root.commissions);
  const payment = asObject(root.payment ?? root.Payment);

  const orderId = pickString(root, ["order_id", "orderId", "id", "sale_id"]);
  if (!orderId) return null;

  const eventType = pickString(root, ["webhook_event_type", "event_type", "event", "type"]) ?? "";
  const orderStatus = pickString(root, ["order_status", "status", "payment_status"]) ?? "";

  let totalValue =
    pickNumber(root, ["order_total", "total_amount", "total", "amount", "value", "price"]) ??
    pickNumber(payment, ["amount", "total", "value"]);
  if (totalValue === undefined) {
    // Payload real da Kiwify: Commissions.charge_amount em centavos.
    const chargeAmount = pickNumber(commissions, ["charge_amount"]);
    if (chargeAmount !== undefined) totalValue = chargeAmount / 100;
  }
  if (totalValue === undefined) {
    const cents =
      pickNumber(root, ["order_total_cents", "total_cents", "amount_cents", "price_cents"]) ??
      pickNumber(payment, ["amount_cents", "total_cents"]);
    if (cents !== undefined) totalValue = cents / 100;
  }
  if (totalValue === undefined || totalValue <= 0) return null;

  return {
    platform: "kiwify",
    orderId,
    status: kiwifyStatus(eventType, orderStatus),
    eventType,
    totalValue: money(totalValue),
    currency: (pickString(commissions, ["currency"]) ?? pickString(root, ["currency", "moeda"]) ?? "BRL").toUpperCase(),
    productId: pickString(product, ["product_id", "id"]),
    productName: pickString(product, ["product_name", "name", "title"]) ?? pickString(root, ["product_name"]),
    items: [{
      productId: pickString(product, ["product_id", "id"]),
      name: pickString(product, ["product_name", "name", "title"]),
      value: money(totalValue),
      currency: (pickString(commissions, ["currency"]) ?? "BRL").toUpperCase(),
    }],
    platformUtm: {
      utm_source: pickString(tracking, ["utm_source"]),
      utm_medium: pickString(tracking, ["utm_medium"]),
      utm_campaign: pickString(tracking, ["utm_campaign"]),
      utm_content: pickString(tracking, ["utm_content"]),
      utm_term: pickString(tracking, ["utm_term"]),
    },
    customerName: pickString(customer, ["full_name", "name", "customer_name"]),
    customerEmail: pickString(customer, ["email", "customer_email"])?.toLowerCase(),
    customerPhone: pickString(customer, ["mobile", "phone", "cellphone", "customer_phone", "whatsapp"]),
    // Na Kiwify o click_id volta em TrackingParameters.sck.
    src: pickString(tracking, ["sck", "src", "xcod"]) ?? pickString(root, ["sck", "src", "xcod"]),
    approvedAt: pickString(root, ["approved_date", "approved_at", "paid_at"]),
  };
}

// ---------------------------------------------------------------- Hotmart
// Webhook 2.0.0: Ferramentas > Webhook. Autenticação pelo header
// X-HOTMART-HOTTOK (token fixo da conta, comparado em tempo constante).
// src/sck/xcod do checkout voltam em data.purchase.origin.
// Order bump vem como transação separada (order_bump.is_order_bump).

function hotmartStatus(event: string, purchaseStatus: string): OrderStatus {
  const e = event.toUpperCase();
  const s = purchaseStatus.toUpperCase();
  if (e.includes("REFUNDED") || s === "REFUNDED") return "refunded";
  if (e.includes("CHARGEBACK") || s === "CHARGEBACK") return "chargeback";
  if (e.includes("BILLET") || s === "WAITING_PAYMENT" || s === "PRINTED_BILLET") return "waiting_payment";
  if (e.includes("CANCELED") || e.includes("CANCELLED") || e.includes("EXPIRED") || s === "CANCELLED") return "refused";
  if (e === "PURCHASE_APPROVED" || e === "PURCHASE_COMPLETE" || s === "APPROVED" || s === "COMPLETE") return "paid";
  return "review";
}

export function parseHotmartWebhook(payload: unknown): ParsedOrder | null {
  const root = asObject(payload);
  const data = asObject(root.data);
  const purchase = asObject(data.purchase);
  const buyer = asObject(data.buyer);
  const product = asObject(data.product);
  const price = asObject(purchase.price);
  const origin = asObject(purchase.origin);
  const orderBump = asObject(purchase.order_bump);

  const orderId = pickString(purchase, ["transaction"]);
  if (!orderId) return null;

  const eventType = pickString(root, ["event"]) ?? "";
  const totalValue = pickNumber(price, ["value"]);
  if (totalValue === undefined || totalValue <= 0) return null;

  const approvedMs = pickNumber(purchase, ["approved_date", "order_date"]);

  return {
    platform: "hotmart",
    orderId,
    status: hotmartStatus(eventType, pickString(purchase, ["status"]) ?? ""),
    eventType,
    totalValue: money(totalValue),
    currency: (pickString(price, ["currency_value", "currency"]) ?? "BRL").toUpperCase(),
    productId: pickString(product, ["id", "ucode"]),
    productName: pickString(product, ["name"]),
    items: [{
      productId: pickString(product, ["id", "ucode"]),
      name: pickString(product, ["name"]),
      value: money(totalValue),
      currency: (pickString(price, ["currency_value", "currency"]) ?? "BRL").toUpperCase(),
    }],
    platformUtm: parseHotmartSckBundle(pickString(origin, ["sck"])),
    customerName:
      pickString(buyer, ["name"]) ??
      ([pickString(buyer, ["first_name"]), pickString(buyer, ["last_name"])].filter(Boolean).join(" ") ||
        undefined),
    customerEmail: pickString(buyer, ["email"])?.toLowerCase(),
    customerPhone: pickString(buyer, ["checkout_phone", "phone"]),
    // Na Hotmart o click_id volta em origin.xcod; origin.sck carrega as UTMs.
    src: pickString(origin, ["xcod", "src"]),
    approvedAt: approvedMs ? new Date(approvedMs).toISOString() : undefined,
    isOrderBump: orderBump.is_order_bump === true,
    parentOrderId: pickString(orderBump, ["parent_purchase_transaction"]),
  };
}

// ---------------------------------------------------------------- Eduzz
// Webhook no Developer Hub/console: eventos myeduzz.invoice_*.
// Assinatura HMAC-SHA256 no header x-signature, com a chave de acesso
// escolhida na configuração. Tracking volta em data.tracker.code1/2/3
// e UTMs em data.utm. Itens (incl. bump) vêm na mesma fatura.

function eduzzStatus(event: string, invoiceStatus: string): OrderStatus {
  const e = event.toLowerCase();
  const s = invoiceStatus.toLowerCase();
  if (e.includes("invoice_refunded") || s === "refunded") return "refunded";
  if (e.includes("invoice_chargeback") || s === "chargeback") return "chargeback";
  if (e.includes("invoice_paid") || s === "paid") return "paid";
  if (e.includes("waiting_payment") || e.includes("invoice_opened") || s === "waiting_payment" || s === "opened") {
    return "waiting_payment";
  }
  if (e.includes("canceled") || e.includes("expired") || s === "canceled" || s === "expired") return "refused";
  return "review";
}

export function parseEduzzWebhook(payload: unknown): ParsedOrder | null {
  const root = asObject(payload);
  const data = asObject(root.data);
  const buyer = asObject(data.buyer ?? data.customer);
  const paid = asObject(data.paid);
  const price = asObject(data.price);
  const transaction = asObject(data.transaction);
  const tracker = asObject(data.tracker);
  const items = Array.isArray(data.items) ? data.items : [];
  const firstItem = asObject(items[0]);

  // Evento de teste da Eduzz: responde 200 sem gravar nada.
  const eventType = pickString(root, ["event"]) ?? "";
  if (eventType === "ping") return null;

  const orderId =
    pickString(transaction, ["id"]) ??
    pickString(data, ["invoiceId", "invoice_id", "id", "transactionId"]);
  if (!orderId) return null;

  const totalValue = pickNumber(paid, ["value"]) ?? pickNumber(price, ["value"]);
  if (totalValue === undefined || totalValue <= 0) return null;

  return {
    platform: "eduzz",
    orderId,
    status: eduzzStatus(eventType, pickString(data, ["status"]) ?? ""),
    eventType,
    totalValue: money(totalValue),
    currency: (pickString(paid, ["currency"]) ?? pickString(price, ["currency"]) ?? "BRL").toUpperCase(),
    productId: pickString(firstItem, ["productId", "id"]),
    productName: pickString(firstItem, ["name"]) ?? pickString(asObject(data.offer), ["name"]),
    items: items.map((item) => {
      const row = asObject(item);
      const itemPrice = asObject(row.price);
      return {
        productId: pickString(row, ["productId", "id"]),
        name: pickString(row, ["name"]),
        value: money(pickNumber(itemPrice, ["value"]) ?? 0),
        currency: (pickString(itemPrice, ["currency"]) ?? "BRL").toUpperCase(),
      };
    }),
    platformUtm: {
      utm_source: pickString(asObject(data.utm), ["source", "utm_source"]),
      utm_medium: pickString(asObject(data.utm), ["medium", "utm_medium"]),
      utm_campaign: pickString(asObject(data.utm), ["campaign", "utm_campaign"]),
      utm_content: pickString(asObject(data.utm), ["content", "utm_content"]),
      utm_term: pickString(asObject(data.utm), ["term", "utm_term"]),
    },
    customerName: pickString(buyer, ["name"]),
    customerEmail: pickString(buyer, ["email"])?.toLowerCase(),
    customerPhone: pickString(buyer, ["cellphone", "phone", "phone2"]),
    src:
      pickString(tracker, ["code1", "code2", "code3", "src", "sck"]) ??
      pickString(data, ["src", "sck"]),
    approvedAt: pickString(data, ["paidAt", "paid_at"]),
    isOrderBump: items.length > 1 && items.some((i) => asObject(i).isBump === true) ? false : undefined,
  };
}

export function parsePaymentWebhook(platform: PaymentPlatform, payload: unknown): ParsedOrder | null {
  if (platform === "kiwify") return parseKiwifyWebhook(payload);
  if (platform === "hotmart") return parseHotmartWebhook(payload);
  return parseEduzzWebhook(payload);
}

/** Hotmart não devolve utm_*; a página empacota as UTMs em sck separadas por |. */
export function parseHotmartSckBundle(sck: string | undefined): Record<string, string | undefined> {
  if (!sck || !sck.includes("|")) return {};
  const parts = sck.split("|").map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  return {
    utm_source: parts[0] || undefined,
    utm_medium: parts[1] || undefined,
    utm_campaign: parts[2] || undefined,
    utm_content: parts[3] || undefined,
    utm_term: parts[4] || undefined,
  };
}
