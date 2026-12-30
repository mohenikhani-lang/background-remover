/* MSKM Background Remover - web boot
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * The tool is meant to be used on the Hunarista blog page only. Opened anywhere else,
 * it sends the visitor to that page. Inside the blog page it turns on the speed-up worker. */
window.MSKM_WEB = true;
(function () {
  var BLOG = 'https://hunarista.blogspot.com/p/mskm-background-remover-free-full-hd.html';
  var HOSTS = ['https://hunarista.blogspot.com', 'https://www.blogger.com'];
  var isTop = true; try { isTop = window.top === window.self; } catch (e) { isTop = false; }

  function topOrigin() {
    try { var ao = location.ancestorOrigins; if (ao && ao.length) return ao[ao.length - 1]; } catch (e) {}
    try { if (document.referrer) return new URL(document.referrer).origin; } catch (e) {}
    return '';
  }
  function block(msg) {
    window.MSKM_BLOCKED = true;
    try { window.stop(); } catch (e) {}
    var show = function () {
      document.documentElement.innerHTML =
        '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MSKM Background Remover</title></head>' +
        '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b1020;color:#e8ecff;font-family:Segoe UI,Roboto,Arial,sans-serif;text-align:center;padding:24px;box-sizing:border-box">' +
        '<div><h1 style="font-size:24px;margin:0 0 10px">MSKM Background Remover</h1><p style="margin:0 0 18px;color:#aab4d4">' + msg + '</p>' +
        '<a href="' + BLOG + '" target="_top" style="display:inline-block;background:linear-gradient(135deg,#8b5cf6,#22d3ee);color:#fff;text-decoration:none;font-weight:700;padding:11px 20px;border-radius:12px">Open it on Hunarista by MSKM</a></div></body>';
    };
    show();
  }

  if (isTop) {
    window.MSKM_BLOCKED = true;
    location.replace(BLOG);
    return;
  }
  var origin = topOrigin();
  if (origin && HOSTS.indexOf(origin) < 0) {
    block('This tool is available for free on hunarista.blogspot.com.');
    return;
  }

  // Inside the blog page: a service worker adds the headers that let the AI use every
  // processor core (Chrome 137 and newer). Reload once so they apply.
  if (!('serviceWorker' in navigator) || window.crossOriginIsolated) return;
  var chromeVer = 0;
  try {
    (navigator.userAgentData && navigator.userAgentData.brands || []).forEach(function (b) {
      if (b.brand === 'Chromium') chromeVer = parseInt(b.version, 10) || 0;
    });
  } catch (e) {}
  navigator.serviceWorker.register('sw.js').then(function () {
    if (chromeVer >= 137 && !sessionStorage.getItem('mskm-sw-reload')) {
      sessionStorage.setItem('mskm-sw-reload', '1');
      navigator.serviceWorker.ready.then(function () { location.reload(); });
    }
  }).catch(function () {});
})();
