// Traqueamento da página: Pixel no navegador + cópia para o Worker (CAPI),
// sempre com o MESMO event_id para a Meta deduplicar.
// Nenhum token passa por aqui.
(function () {
  var cfg = window.TRACKING_CONFIG || {};
  if (!cfg.pixelId || cfg.pixelId === "000000000000000") return;

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
  function cookie(name) {
    var match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : undefined;
  }
  var params = new URLSearchParams(location.search);
  var utm = {};
  ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"].forEach(function (k) {
    if (params.get(k)) utm[k] = params.get(k);
  });
  var src = sessionStorage.getItem("trk_src") || undefined;

  // Meta Pixel
  !(function (f, b, e, v, n, t, s) {
    if (f.fbq) return;
    n = f.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!f._fbq) f._fbq = n;
    n.push = n;
    n.loaded = !0;
    n.version = "2.0";
    n.queue = [];
    t = b.createElement(e);
    t.async = !0;
    t.src = v;
    s = b.getElementsByTagName(e)[0];
    s.parentNode.insertBefore(t, s);
  })(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
  fbq("init", cfg.pixelId);

  function updateCheckoutLinks() {
    document.querySelectorAll("[data-checkout]").forEach(function (link) {
      try {
        var url = new URL(cfg.checkoutUrl);
        if (src) {
          // Cada plataforma devolve o click_id num campo próprio:
          // Kiwify: sck | Hotmart: xcod (e sck carrega as UTMs) | Eduzz: trk.
          var platform = (cfg.checkoutPlatform || "").toLowerCase();
          if (platform === "hotmart") {
            url.searchParams.set("xcod", src);
            var bundle = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]
              .map(function (k) { return encodeURIComponent(utm[k] || ""); }).join("|");
            if (bundle.replace(/\|/g, "")) url.searchParams.set("sck", bundle);
          } else if (platform === "eduzz") {
            url.searchParams.set("trk", src);
          } else if (platform === "kiwify") {
            url.searchParams.set("sck", src);
          } else {
            url.searchParams.set("src", src);
            url.searchParams.set("sck", src);
            url.searchParams.set("xcod", src);
            url.searchParams.set("trk", src);
          }
        }
        Object.keys(utm).forEach(function (k) { url.searchParams.set(k, utm[k]); });
        link.href = url.toString();
      } catch (e) { /* mantém o href original */ }
    });
  }

  function sendToWorker(eventName, eventId) {
    var payload = {
      eventName: eventName,
      eventId: eventId,
      url: location.href,
      referrer: document.referrer || undefined,
      src: src,
      fbp: cookie("_fbp"),
      fbc: cookie("_fbc"),
      fbclid: params.get("fbclid") || undefined,
      gclid: params.get("gclid") || undefined,
      msclkid: params.get("msclkid") || undefined,
      gaClientId: (function () {
        var ga = cookie("_ga");
        if (!ga) return undefined;
        var parts = ga.split(".");
        return parts.length >= 4 ? parts[2] + "." + parts[3] : undefined;
      })(),
      utm: utm,
    };
    return fetch("/api/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
      credentials: "same-origin",
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.src) {
          src = data.src;
          sessionStorage.setItem("trk_src", src);
          updateCheckoutLinks();
        }
      })
      .catch(function () { /* traqueamento nunca quebra a página */ });
  }

  function track(eventName, custom) {
    var eventId = uuid();
    if (custom) fbq("track", eventName, custom, { eventID: eventId });
    else fbq("track", eventName, {}, { eventID: eventId });
    return sendToWorker(eventName, eventId);
  }

  var money = { value: cfg.productPrice, currency: cfg.currency, content_name: cfg.productName };
  // Sequencial para o primeiro evento criar a sessão e devolver o src assinado.
  track("PageView").then(function () { return track("ViewContent", money); });

  document.querySelectorAll("[data-checkout]").forEach(function (link) {
    link.addEventListener("click", function () { track("InitiateCheckout", money); });
  });
  updateCheckoutLinks();

  // Formulário de lead opcional: <form id="lead-form"> com name/email/phone/consent.
  var form = document.getElementById("lead-form");
  if (form) {
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var data = new FormData(form);
      var eventId = uuid();
      fbq("track", "Lead", { content_name: cfg.productName }, { eventID: eventId });
      fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          eventId: eventId,
          name: data.get("name") || undefined,
          email: data.get("email") || undefined,
          phone: data.get("phone") || undefined,
          consent: data.get("consent") === "on" || data.get("consent") === "true",
          turnstileToken: data.get("cf-turnstile-response") || undefined,
          src: src,
          fbp: cookie("_fbp"),
          fbc: cookie("_fbc"),
          url: location.href,
          utm: utm,
          origin: "form",
        }),
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          var box = document.getElementById("lead-feedback");
          if (box) box.textContent = res.ok ? "Recebido. Obrigado!" : "Confira os dados e tente de novo.";
          if (res.ok) form.reset();
        })
        .catch(function () {
          var box = document.getElementById("lead-feedback");
          if (box) box.textContent = "Falha de conexão. Tente de novo.";
        });
    });
  }
})();
