---
name: add-sales-platform
description: Adiciona uma nova plataforma de pagamento à stack — adaptador de webhook com autenticação real, parser do payload, click_id no checkout e testes. Use quando o dono disser "adiciona a plataforma X", "quero vender pela Y" ou "integra esse checkout".
---

# Adicionar plataforma de pagamento

Padrão das plataformas existentes (Kiwify, Hotmart, Eduzz) em
`docs/plataformas.md`. Não copie o padrão de URL secreta sem assinatura.

1. **Autenticação primeiro** — descubra como a plataforma prova a origem
   (HMAC do corpo, token em header etc.). Sem autenticação real, pare e
   avise o dono: webhook aberto = compra falsa.
2. **Payload real** — peça o webhook de teste da plataforma e anote os campos
   de pedido, valor (reais ou centavos), moeda, comprador, produto, itens,
   status aprovado/reembolso/chargeback e o campo que devolve o click_id.
3. **Adaptador** — em `src/payments.ts`, crie `parse<Plataforma>Webhook`
   devolvendo o formato interno `ParsedOrder`, sem quebrar as existentes.
   Registre a rota `/webhooks/<plataforma>` em `src/index.ts` com a
   verificação de assinatura antes de qualquer gravação.
4. **Checkout** — em `public/tracker.js`, mande o click_id assinado no
   parâmetro que a plataforma devolve no webhook, preservando as UTMs.
5. **Secret** — novo secret na Cloudflare, lido de `env`; nunca no código,
   no GitHub ou no chat. Documente o nome no README.
6. **Testes** — adicione em `tests/payments.test.ts` o payload real
   anonimizado: aprovado, pendente, reembolso e valor/itens corretos.
   Rode `npm run verify && npm run typecheck && npm test`.
7. **Validação** — webhook de teste, compra-teste e reenvio sem duplicar,
   seguindo a skill `verify-tracking`. Deploy só com o ok do dono.
