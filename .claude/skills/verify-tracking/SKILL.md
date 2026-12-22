---
name: verify-tracking
description: Verifica a cadeia completa de traqueamento depois do deploy — cookies first-party, sessão no D1, link de checkout com click_id, webhook da plataforma, Purchase na Meta e saúde no dashboard. Use quando o dono disser "testa meu traqueamento", "está funcionando?", "a Meta não está mostrando conversão" ou antes de ligar tráfego pago.
---

# Verificar o traqueamento

Rode as checagens nesta ordem e reporte PASSOU / FALHOU / PULADO com a
evidência de cada uma. Não altere campanha, orçamento ou status de anúncio.

1. **Página e cookies** — abra a página com UTMs de teste e um `fbclid`
   fictício. Confira os cookies `_fbp`, `_fbc` e `trk_vid` e a linha nova em
   `sessions` no D1 com UTMs e fbc/fbp preenchidos.
2. **Eventos do navegador** — no Gerenciador de Eventos > Test Events,
   confira PageView/ViewContent/InitiateCheckout chegando por navegador e
   servidor, deduplicados pelo mesmo `event_id`.
3. **Link de checkout** — clique no botão e confira o parâmetro da plataforma:
   Kiwify `sck`, Hotmart `xcod` (+ `sck` com UTMs), Eduzz `trk`, sempre com o
   click_id assinado.
4. **Webhook de teste** — envie o webhook de teste da plataforma e confira a
   resposta 200. Assinatura errada tem que responder 401 e não gravar nada.
5. **Compra-teste** — compare plataforma × dashboard `/admin` × Gerenciador de
   Eventos: mesmo valor total, uma única vez, venda casada com o clique.
   Reenvie o mesmo webhook e confirme que não duplica.
6. **Saúde** — no dashboard, confira % de eventos com `_fbp`/`_fbc`, % de
   Pixel bloqueado, entregas à Meta e última sincronização de gasto.

Se algo falhar, diga em qual elo quebrou e a correção mínima. Nunca afirme
que está funcionando em produção sem evidência dos passos acima.
