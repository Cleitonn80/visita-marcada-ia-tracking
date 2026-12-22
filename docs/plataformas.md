# Plataformas de pagamento — campos que importam

Resumo prático para conferir no webhook de teste de cada plataforma antes de
ligar tráfego. Se algum campo vier diferente na sua conta, ajuste só
`src/payments.ts` e adicione um teste em `tests/payments.test.ts` com o
payload real anonimizado.

## Kiwify — `POST /webhooks/kiwify?signature=...`

- Autenticação: HMAC-SHA1 do corpo cru, token do webhook como chave,
  assinatura na query `signature`.
- Payload pode vir na raiz ou embrulhado em `order`.
- Valor total: `Commissions.charge_amount` em **centavos**.
- Click_id volta em `TrackingParameters.sck` (a página manda `sck` no checkout).
- Aprovado: `webhook_event_type=order_approved` + `order_status=paid`.

## Hotmart — `POST /webhooks/hotmart`

- Autenticação: header `X-HOTMART-HOTTOK` igual ao secret `HOTMART_HOTTOK`.
- Click_id volta em `data.purchase.origin.xcod` (a página manda `xcod`).
- Hotmart não devolve `utm_*`: a página empacota as UTMs em `sck`
  separadas por `|` e o adaptador desempacota.
- Valor: `data.purchase.price.value` já em reais.
- Order bump vem como transação separada: entra na receita, mas por padrão
  não vira um segundo Purchase.
- Telefone nem sempre vem no payload; sem telefone, o EMQ usa e-mail/nome/fbc/fbp.

## Eduzz — `POST /webhooks/eduzz`

- Autenticação: HMAC-SHA256 do corpo no header `x-signature`, com a chave de
  acesso do webhook como secret `EDUZZ_WEBHOOK_SECRET`.
- Click_id volta em `data.tracker.code1` (a página manda `trk` no checkout).
- Valor: `data.paid.value`; itens em `data.items` (bump com `isBump=true`).
- Evento `ping` de teste é respondido com 200 e ignorado.
- Aprovado: `myeduzz.invoice_paid` / `data.status=paid`.

## Regras que valem para as três

- Purchase só pelo webhook autenticado; navegador nunca manda Purchase.
- `event_id` determinístico por plataforma+pedido: reenvio não duplica.
- Venda sem clique casado **também** é enviada à Meta (com e-mail/telefone em
  hash); o casamento com a sessão só enriquece fbc/fbp/UTMs.
- Reembolso/chargeback atualizam o status no dashboard; não geram Purchase novo.
