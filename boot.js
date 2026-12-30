/* MSKM web boot: marks the web build and turns on the speed-up worker when the page is opened in its own tab. */
window.MSKM_WEB = true;
(function () {
  var top = true; try { top = window.top === window.self; } catch (e) { top = false; }
  if (!top || !('serviceWorker' in navigator) || window.crossOriginIsolated) return;
  navigator.serviceWorker.register('sw.js').then(function () {
    // reload once so the page comes back with the speed-up headers
    if (!sessionStorage.getItem('mskm-sw-reload')) {
      sessionStorage.setItem('mskm-sw-reload', '1');
      navigator.serviceWorker.ready.then(function () { location.reload(); });
    }
  }).catch(function () {});
})();
