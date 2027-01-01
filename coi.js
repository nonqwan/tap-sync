// GitHub Pages cannot send the two headers that let a page use several CPU cores, so a small service worker adds them.
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', e => {
    if (e.request.cache === 'only-if-cached' && e.request.mode !== 'same-origin') return;
    if (new URL(e.request.url).origin !== self.location.origin) return;
    e.respondWith(fetch(e.request).then(r => {
      if (!r.status) return r;
      const h = new Headers(r.headers); h.set('Cross-Origin-Embedder-Policy', 'credentialless'); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    }));
  });
} else if (!window.crossOriginIsolated && window.isSecureContext && navigator.serviceWorker && location.protocol !== 'file:' && !sessionStorage.getItem('coi')) {
  navigator.serviceWorker.register('coi.js').then(() => navigator.serviceWorker.ready).then(() => { sessionStorage.setItem('coi', '1'); location.reload() }).catch(() => { });
}
