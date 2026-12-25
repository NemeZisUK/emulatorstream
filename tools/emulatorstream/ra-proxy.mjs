// RetroAchievements proxy for EJS_raProxy (docs/retroachievements.md), used by dev-server.mjs --ra-proxy.
// The RA API sends no CORS headers and browsers can't set User-Agent, so the page sends each request here:
//   POST|GET <prefix>   X-RA-Target: <full RA url>   X-RA-User-Agent: <client UA>   [body = form data]
// Only RetroAchievements hosts are reachable. Bodies (passwords, tokens) are never logged.
const HOSTS = new Map([
    ["retroachievements.org", /^\/dorequest\.php$/],
    ["media.retroachievements.org", /^\/[A-Za-z0-9_\-/.]+\.png$/],
    ["i.retroachievements.org", /^\/[A-Za-z0-9_\-/.]+\.png$/]
]);
const MAX_BODY = 64 * 1024;
const TIMEOUT_MS = 30000;

// Honest client name: anything that doesn't name EmulatorStream.js is replaced
export function clientUserAgent(sent, fallback = "EmulatorStream.js/0.1 (Web)") {
    if (typeof sent === "string" && /^EmulatorStream\.js\/\d+(\.\d+)*( |$)/.test(sent) && sent.length < 256 && !/[\r\n]/.test(sent)) return sent;
    return fallback;
}

// Returns the https URL to call, or null when the target isn't allowed
export function checkTarget(target) {
    let u;
    try { u = new URL(target); } catch { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password || (u.port && u.port !== "80" && u.port !== "443")) return null;
    const rule = HOSTS.get(u.hostname.toLowerCase());
    if (!rule || !rule.test(u.pathname)) return null;
    u.protocol = "https:";
    u.port = "";
    return u.toString();
}

export function createRaProxyHandler({ prefix = "/ra", fetchImpl = globalThis.fetch, log = null } = {}) {
    return function handle(req, res, urlPath, headers) {
        if (urlPath !== prefix) return false;
        const h = { ...headers, "Cache-Control": "no-store" };
        const send = (status, body, type) => {
            if (body !== undefined) h["Content-Type"] = type || "text/plain; charset=utf-8";
            res.writeHead(status, h).end(body);
        };
        if (req.method === "OPTIONS") {
            send(204, undefined);
            return true;
        }
        if (req.method !== "GET" && req.method !== "POST") { send(405, "method not allowed"); return true; }
        h["Access-Control-Allow-Headers"] = "X-RA-Target, X-RA-User-Agent, Content-Type";
        const target = checkTarget(req.headers["x-ra-target"] || "");
        if (!target) { send(403, "target not allowed"); return true; }
        const ua = clientUserAgent(req.headers["x-ra-user-agent"]);

        const chunks = [];
        let size = 0, tooBig = false;
        req.on("data", (c) => { size += c.length; if (size > MAX_BODY) tooBig = true; else chunks.push(c); });
        req.on("end", async () => {
            if (tooBig) { send(413, "body too large"); return; }
            const ctl = new AbortController();
            const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
            try {
                const init = { method: req.method, headers: { "User-Agent": ua }, signal: ctl.signal, redirect: "follow" };
                if (req.method === "POST") {
                    init.body = Buffer.concat(chunks);
                    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
                }
                const r = await fetchImpl(target, init);
                const body = Buffer.from(await r.arrayBuffer());
                if (log) log(`${req.method} ${new URL(target).hostname}${new URL(target).pathname} ${r.status} ${body.length}B`);
                send(r.status, body, r.headers.get("content-type") || "application/octet-stream");
            } catch (e) {
                send(502, "RetroAchievements unreachable");
            } finally {
                clearTimeout(timer);
            }
        });
        return true;
    };
}
