#!/usr/bin/env node
// EmulatorStream.js local test server: static files with HTTP Range, ETag/If-Range, optional COOP/COEP, request log.
// Usage: node tools/emulatorstream/dev-server.mjs [--port 8080] [--root .] [--games DIR] [--bios DIR] [--isolate] [--coep V] [--allow-cache] [--no-range] [--token T] [--no-expose] [--throttle MBIT] [--latency MS]
//   --games DIR     serve DIR read-only under /games/ (e.g. a test-game folder; never written to)
//   --bios DIR      serve DIR read-only under /bios/ (the tester's own BIOS files; never written to)
//   --isolate       send COOP/COEP so SharedArrayBuffer works (threaded cores)
//   --coep V        COEP value with --isolate: require-corp (default) or credentialless
//   --allow-cache   send no-cache instead of no-store under /games/ and /bios/ (no-store is the default)
//   --no-range      ignore Range under /games/ and /bios/ (answers 200), to test the client's memory-only fallback
//   --token T       require "Authorization: Bearer T" under /games/ and /bios/ (401 otherwise), to test bearer auth
//   --no-expose     leave out Access-Control-Expose-Headers, so cross-origin pages can't read Content-Range/ETag
//   --sw-allowed    send "Service-Worker-Allowed: /" with coi-sw.js, so /data/coi-sw.js can control pages outside /data/
//   --host H        address to listen on (default 127.0.0.1; e.g. a LAN IP to test from other devices)
//   --throttle MBIT limit /games/ and /bios/ to MBIT megabits/s in total (one shared link), to test slow networks
//   --latency MS    wait MS before answering each /games/ and /bios/ request (added round-trip time)
//   --index-dir DIR serve seek indexes for /games/<zip>.esidx from DIR too (mirrors the game folder; written by the indexer)
//   --auto-index    with --index-dir: build a missing index when it's asked for (answers 202 + progress until ready);
//                   zip, 7z, RAR and split 7z/RAR (by their first part)
//   --index-step KIB / --archive-step KIB   restart point spacing for zips (256) / 7z and RAR (1024)
//   --save-dir DIR  reference save store under /saves/ (EJS_storageUrl, docs/storage-api.md); bearer token = account
//   --ra-proxy      RetroAchievements proxy under /ra (EJS_raProxy, docs/retroachievements.md)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { AutoIndexer, INDEX_REQUEST_RE } from "./indexer.mjs";
import { createSaveStoreHandler } from "./savestore-server.mjs";
import { createRaProxyHandler } from "./ra-proxy.mjs";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const flag = (name) => args.includes(name);
const port = Number(opt("--port", "8080"));
const root = path.resolve(opt("--root", "."));
const games = opt("--games", null) ? path.resolve(opt("--games")) : null;
const bios = opt("--bios", null) ? path.resolve(opt("--bios")) : null;
const isolate = flag("--isolate");
const coep = opt("--coep", "require-corp");
if (!["require-corp", "credentialless"].includes(coep)) { console.error("--coep must be require-corp or credentialless"); process.exit(2); }
const noStore = !flag("--allow-cache");
const noRange = flag("--no-range");
const token = opt("--token", null);
const noExpose = flag("--no-expose");
const swAllowed = flag("--sw-allowed");
const host = opt("--host", "127.0.0.1");
const throttle = Number(opt("--throttle", "0"));
const latency = Number(opt("--latency", "0"));
if (!(throttle >= 0) || !(latency >= 0)) { console.error("--throttle and --latency must be numbers >= 0"); process.exit(2); }
const indexDir = opt("--index-dir", null) ? path.resolve(opt("--index-dir")) : null;
if (flag("--auto-index") && !indexDir) { console.error("--auto-index needs --index-dir"); process.exit(2); }
if (indexDir && games && (indexDir === games || indexDir.startsWith(games + path.sep))) { console.error("--index-dir must be outside the game folder"); process.exit(2); }
const indexer = indexDir && games ? new AutoIndexer({ gamesDir: games, indexDir, auto: flag("--auto-index"), stepKiB: opt("--index-step", null) ? Number(opt("--index-step")) : undefined, archiveStepKiB: opt("--archive-step", null) ? Number(opt("--archive-step")) : undefined }) : null;
const saveDir = opt("--save-dir", null) ? path.resolve(opt("--save-dir")) : null;
if (saveDir && games && (saveDir === games || saveDir.startsWith(games + path.sep))) { console.error("--save-dir must be outside the game folder"); process.exit(2); }
const saveStore = saveDir ? createSaveStoreHandler({ dir: saveDir }) : null;
const raProxy = flag("--ra-proxy") ? createRaProxyHandler({ log: (m) => console.log(`${new Date().toISOString()} ra ${m}`) }) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One shared link: each chunk is sent when the link has finished the previous ones at `throttle` Mbit/s
let linkFree = 0;
const CHUNK = 16384;
async function sendThrottled(target, start, end, res) {
    const msPerByte = 8 / (throttle * 1000);
    let closed = false;
    res.on("close", () => { closed = true; });
    for await (const data of fs.createReadStream(target, { start, end, highWaterMark: CHUNK })) {
        for (let o = 0; o < data.length && !closed; o += CHUNK) {
            const part = data.subarray(o, o + CHUNK);
            const now = Date.now();
            // Keep the schedule through late timer wake-ups; restart it only after the link was idle
            linkFree = (now - linkFree > 50 ? now : linkFree) + part.length * msPerByte;
            if (linkFree - now >= 1) await sleep(linkFree - now);
            if (!res.write(part)) await new Promise((r) => { res.once("drain", r); res.once("close", r); });
        }
        if (closed) return false;
    }
    res.end();
    return true;
}

// Strong validator from size + mtime, so If-Range can use it
const etagOf = (st) => `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

// RFC 9110 13.1.5: strong ETag compare, or exact HTTP-date match with Last-Modified
function ifRangeMatches(value, etag, lastModified) {
    const v = value.trim();
    if (v.startsWith('"') || v.startsWith("W/")) return v === etag;
    return v === lastModified;
}

const types = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".wasm": "application/wasm",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".map": "application/json"
};

function resolveSafe(base, rel) {
    const p = path.resolve(base, "." + path.posix.normalize("/" + rel));
    return p === base || p.startsWith(base + path.sep) ? p : null;
}

const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let urlPath;
    try { urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400).end(); return; }
    const isBios = bios && urlPath.startsWith("/bios/");
    const isGame = (games && urlPath.startsWith("/games/")) || isBios;
    const file = isBios ? resolveSafe(bios, urlPath.slice("/bios".length))
        : isGame ? resolveSafe(games, urlPath.slice("/games".length)) : resolveSafe(root, urlPath);
    const log = (status, bytes, range) => console.log(`${new Date().toISOString()} ${req.method} ${urlPath} ${status} ${bytes}B${range ? " range=" + range : ""} ${Date.now() - started}ms`);
    if (isGame && latency) await sleep(latency);

    const headers = { "Access-Control-Allow-Origin": "*" };
    if (!noExpose) headers["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified";
    const rangeOn = !(noRange && isGame);
    if (rangeOn) headers["Accept-Ranges"] = "bytes";
    if (isolate) { headers["Cross-Origin-Opener-Policy"] = "same-origin"; headers["Cross-Origin-Embedder-Policy"] = coep; headers["Cross-Origin-Resource-Policy"] = "cross-origin"; }
    // Game data is never stored; code and cores are revalidated on every load so a rebuilt core is picked up
    headers["Cache-Control"] = isGame && noStore ? "no-store" : "no-cache";
    if (saveStore && saveStore(req, res, urlPath, headers)) { log("save", 0); return; }
    if (raProxy && raProxy(req, res, urlPath, { ...headers, "Access-Control-Allow-Headers": "X-RA-Target, X-RA-User-Agent, Content-Type", "Access-Control-Allow-Methods": "GET, POST" })) return;
    if (req.method === "OPTIONS") { res.writeHead(204, { ...headers, "Access-Control-Allow-Headers": "Range, If-Range, Authorization", "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Max-Age": "86400" }).end(); log(204, 0); return; }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, headers).end(); log(405, 0); return; }
    if (token && isGame && req.headers.authorization !== "Bearer " + token) { res.writeHead(401, headers).end(); log(401, 0); return; }

    let target = file;
    if (indexer && isGame && !isBios && target && INDEX_REQUEST_RE.test(target)) {
        const s = indexer.status(target.slice(0, -".esidx".length));
        if (s && s.job) {
            const body = JSON.stringify({ emulatorstream: "indexing", ...s.job, retryMs: 1000 });
            res.writeHead(202, { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) }).end(req.method === "HEAD" ? undefined : body);
            log(202, 0);
            return;
        }
        target = s ? s.file : null;
    }
    if (target && fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, "index.html");
    if (!target || !fs.existsSync(target)) { res.writeHead(404, headers).end("not found"); log(404, 0); return; }
    const st = fs.statSync(target);
    headers["Content-Type"] = types[path.extname(target).toLowerCase()] || "application/octet-stream";
    if (swAllowed && path.basename(target) === "coi-sw.js") headers["Service-Worker-Allowed"] = "/";
    headers["Last-Modified"] = st.mtime.toUTCString();
    headers["ETag"] = etagOf(st);

    let range = rangeOn ? req.headers.range : undefined;
    // If-Range that doesn't match means the file changed: ignore Range and send the whole current file
    if (range && req.headers["if-range"] && !ifRangeMatches(req.headers["if-range"], headers["ETag"], headers["Last-Modified"])) range = undefined;
    let start = 0, end = st.size - 1, status = 200;
    if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!m || (m[1] === "" && m[2] === "")) { res.writeHead(416, { ...headers, "Content-Range": `bytes */${st.size}` }).end(); log(416, 0, range); return; }
        if (m[1] === "") { start = Math.max(0, st.size - Number(m[2])); } else { start = Number(m[1]); if (m[2] !== "") end = Math.min(Number(m[2]), st.size - 1); }
        if (start > end || start >= st.size) { res.writeHead(416, { ...headers, "Content-Range": `bytes */${st.size}` }).end(); log(416, 0, range); return; }
        status = 206; headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["Content-Length"] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === "HEAD") { res.end(); log(status, 0, range); return; }
    if (isGame && throttle) {
        sendThrottled(target, start, end, res).then((full) => log(status, full ? end - start + 1 : "aborted ", range), () => res.destroy());
        return;
    }
    fs.createReadStream(target, { start, end }).on("end", () => log(status, end - start + 1, range)).pipe(res);
});

server.listen(port, host, () => {
    console.log(`EmulatorStream.js dev server: http://${host}:${port}/  root=${root}${games ? "  games=" + games + " (read-only)" : ""}${bios ? "  bios=" + bios + " (read-only)" : ""}${isolate ? "  COOP/COEP (" + coep + ") on" : ""}${noStore ? "  no-store on /games/ + /bios/" : "  game cache allowed"}${throttle ? "  throttle " + throttle + " Mbit/s" : ""}${latency ? "  latency " + latency + " ms" : ""}${indexer ? "  indexes=" + indexDir + (indexer.auto ? " (auto-build)" : "") : ""}`);
});
