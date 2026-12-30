/* MSKM Background Remover - service worker (web version)
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * GitHub Pages cannot send the security headers that let the AI use all processor
 * cores, so this worker adds them to every same-site response. It changes nothing else. */
self.addEventListener('install', () => self.skipWaiting()); // v2
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  e.respondWith(fetch(req).then((res) => {
    if (!res || res.status === 0 || res.type === 'opaque') return res;
    const h = new Headers(res.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    h.set('Document-Isolation-Policy', 'isolate-and-require-corp');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  }));
});
