// EmulatorStream.js opt-in service worker: makes the page cross-origin isolated on hosts that can't send
// COOP/COEP headers. Only page navigations are touched; every other request goes straight to the network.
// Register through EJS_coiServiceWorker (see docs/cross-origin-isolation.md). "?coep=credentialless" picks
// the COEP value; the default is require-corp.
const coep = new URL(self.location.href).searchParams.get("coep") === "credentialless" ? "credentialless" : "require-corp";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
    if (event.request.mode !== "navigate") return;
    event.respondWith((async () => {
        const res = await fetch(event.request);
        // Redirects and network errors can't be rebuilt; pass them through
        if (res.status === 0 || res.type === "opaqueredirect") return res;
        const headers = new Headers(res.headers);
        headers.set("Cross-Origin-Opener-Policy", "same-origin");
        headers.set("Cross-Origin-Embedder-Policy", coep);
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    })());
});
