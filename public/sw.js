// Nocturne service worker: aplikasi tetap bisa dibuka saat offline (untuk memutar lagu yang sudah diunduh).
const V = "nocturne-shell-v1";
self.addEventListener("install", e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(["/", "/logo.png"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
const timeout = ms => new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms));
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  const key = r.mode === "navigate" ? "/" : r.url;
  e.respondWith((async () => {
    const c = await caches.open(V);
    try {
      const res = await Promise.race([fetch(r), timeout(4000)]);
      if (res.ok) { c.put(key, res.clone()); return res; }
      return (await c.match(key)) || res;
    } catch {
      return (await c.match(key)) || Response.error();
    }
  })());
});
