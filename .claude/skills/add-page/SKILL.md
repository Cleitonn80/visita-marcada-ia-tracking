---
name: add-page
description: Adiciona uma página de vendas ou de lead a esta stack a partir dos exemplos, ligando Pixel, CAPI, click_id no checkout ou formulário de lead. Use quando o dono disser "adiciona uma página", "cria a página de vendas", "página de captura" ou "nova oferta".
---

# Adicionar página

1. Pergunte o tipo: **vendas** (`examples/pagina-vendas/`) ou **lead**
   (`examples/pagina-lead/`).
2. Copie o exemplo para `public/index.html` (ou para a rota combinada) e
   adapte textos, preço e oferta com os dados reais que o dono passar.
   Não invente depoimento, número de alunos ou garantia.
3. Confira a fiação obrigatória:
   - `<script src="/config.js">` antes de `<script src="/tracker.js">`;
   - botões de compra com `data-checkout` e `href` do checkout;
   - formulário com `id="lead-form"`, campos name/email/phone e consentimento;
   - `public/config.js` com Pixel, produto, preço, checkout e plataforma.
4. Nunca coloque token, senha ou secret na página. Pixel ID é público.
5. Teste local (`npm run dev`): PageView/ViewContent no console da rede,
   clique no checkout levando o parâmetro da plataforma (Kiwify `sck`,
   Hotmart `xcod`, Eduzz `trk`) e, na página de lead, envio com e-mail de
   teste aparecendo no dashboard.
6. Só faça deploy com o ok do dono.
