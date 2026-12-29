#!/usr/bin/env node
// EmulatorStream.js seek index server: answers only "<prefix>/<archive path>.esidx" (HTTP Range, ETag/If-Range, 202 +
// progress while the auto-indexer builds it). Meant to sit behind the host's reverse proxy and login check.
// Usage: node tools/emulatorstream/index-server.mjs --games DIR --index-dir DIR [--prefix /emulatorstream/idx] [--port 3000] [--host 127.0.0.1] [--no-auto]
//                  [--hints-dir DIR] [--hints-prefix /emulatorstream/hints] [--cors ORIGIN[,ORIGIN…]|*]
//   --cors           page origins that may read indexes/hints from another origin ("*" = any, no cookies)
//   --games DIR      game library, read only (the zip path in the URL is relative to it)
//   --index-dir DIR  where indexes are kept and built (outside the game folder)
//   --prefix P       URL path the proxy forwards (kept in the URL)
//   --no-auto        serve existing indexes only, never build
//   --step KIB       restart point spacing for zips (default 256); --archive-step KIB for 7z/RAR (default 1024)
//   --min-size MIB   only index members/streams at least this big (default 8)
// Indexed: zip, 7z, RAR and split archives by their first part (name.7z.001, name.part1.rar)
//   --hints-dir DIR  DOS launch hints (docs/dos-launch.md): "<hints prefix>/<zip path>.json" from DIR, checked before serving
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { AutoIndexer, INDEX_REQUEST_RE } from "./indexer.mjs";
import { parseDosLaunch } from "../../data/src/doslaunch.js";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const games = opt("--games", null) ? path.resolve(opt("--games")) : null;
const indexDir = opt("--index-dir", null) ? path.resolve(opt("--index-dir")) : null;
if (!games || !indexDir) { console.error("needs --games DIR and --index-dir DIR"); process.exit(2); }
if (indexDir === games || indexDir.startsWith(games + path.sep)) { console.error("--index-dir must be outside the game folder"); process.exit(2); }
const prefix = "/" + opt("--prefix", "/emulatorstream/idx").replace(/^\/+|\/+$/g, "") + "/";
const hintsDir = opt("--hints-dir", null) ? path.resolve(opt("--hints-dir")) : null;
if (hintsDir && (hintsDir === games || hintsDir.startsWith(games + path.sep))) { console.error("--hints-dir must be outside the game folder"); process.exit(2); }
const hintsPrefix = "/" + opt("--hints-prefix", "/emulatorstream/hints").replace(/^\/+|\/+$/g, "") + "/";
const port = Number(opt("--port", "3000"));
const host = opt("--host", "127.0.0.1");
// "*" or a comma list of page origins allowed to read indexes/hints cross-origin
const corsOpt = opt("--cors", null);
const cors = corsOpt === "*" ? "*" : corsOpt ? corsOpt.split(",").map((s) => s.trim()).filter(Boolean) : null;
const log = (line) => console.log(new Date().toISOString() + " " + line);
const num = (name) => (opt(name, null) !== null ? Number(opt(name)) : undefined);
const indexer = new AutoIndexer({ gamesDir: games, indexDir, auto: !args.includes("--no-auto"), stepKiB: num("--step"), archiveStepKiB: num("--archive-step"), minSizeMiB: num("--min-size"), log });

const etagOf = (st) => `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

function resolveSafe(base, rel) {
    const p = path.resolve(base, "." + path.posix.normalize("/" + rel));
    return p.startsWith(base + path.sep) ? p : null;
}

// A hint file is served only if it parses and leaves something usable; problems go to the log
function serveHint(req, res, urlPath, headers, done) {
    delete headers["Accept-Ranges"];
    const file = /\.zip\.json$/i.test(urlPath) ? resolveSafe(hintsDir, urlPath.slice(hintsPrefix.length)) : null;
    let text = null;
    try { if (file) text = fs.readFileSync(file, "utf8").replace(/^﻿/, ""); } catch { text = null; }
    if (text === null) { res.writeHead(404, headers).end(); done(404, 0); return; }
    let parsed;
    try { parsed = parseDosLaunch(JSON.parse(text)); } catch (e) { parsed = { hint: null, errors: ["not JSON: " + e.message] }; }
    if (parsed.errors.length) log(`hint ${file}: ${parsed.errors.join("; ")}`);
    if (!parsed.hint) { res.writeHead(404, headers).end(); done(404, 0); return; }
    const body = Buffer.from(text);
    res.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length }).end(req.method === "HEAD" ? undefined : body);
    done(200, body.length);
}

// CORS for players on another origin (docs/embedding.md §4.2)
function corsHeaders(req) {
    if (!cors) return {};
    const origin = req.headers.origin;
    const allow = cors === "*" ? "*" : (cors.includes(origin) ? origin : null);
    if (!allow) return {};
    const h = {
        "Access-Control-Allow-Origin": allow,
        "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, ETag",
        "Vary": "Origin"
    };
    if (allow !== "*") h["Access-Control-Allow-Credentials"] = "true";
    return h;
}

function handle(req, res) {
    const started = Date.now();
    const done = (status, bytes, range) => log(`${req.method} ${req.url} ${status} ${bytes}B${range ? " range=" + range : ""} ${Date.now() - started}ms`);
    const headers = { "Cache-Control": "no-store", "Accept-Ranges": "bytes", ...corsHeaders(req) };
    if (req.method === "OPTIONS" && headers["Access-Control-Allow-Origin"]) {
        res.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Allow-Headers": "Range, If-Range, Authorization", "Access-Control-Max-Age": "600" }).end();
        done(204, 0);
        return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, headers).end(); done(405, 0); return; }
    let urlPath;
    try { urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400, headers).end(); done(400, 0); return; }
    if (hintsDir && urlPath.startsWith(hintsPrefix)) { serveHint(req, res, urlPath, headers, done); return; }
    const zip = urlPath.startsWith(prefix) && INDEX_REQUEST_RE.test(urlPath) ? resolveSafe(games, urlPath.slice(prefix.length, -".esidx".length)) : null;
    const s = zip ? indexer.status(zip) : null;
    if (s && s.job) {
        const body = JSON.stringify({ emulatorstream: "indexing", ...s.job, retryMs: 1000 });
        res.writeHead(202, { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) }).end(req.method === "HEAD" ? undefined : body);
        done(202, 0);
        return;
    }
    if (!s || !s.file) { res.writeHead(404, headers).end(); done(404, 0); return; }
    const st = fs.statSync(s.file);
    Object.assign(headers, { "Content-Type": "application/octet-stream", "ETag": etagOf(st), "Last-Modified": st.mtime.toUTCString() });
    let range = req.headers.range;
    const ifRange = req.headers["if-range"];
    if (range && ifRange && ifRange.trim() !== headers.ETag && ifRange.trim() !== headers["Last-Modified"]) range = undefined;
    let start = 0, end = st.size - 1, status = 200;
    if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (m && m[1] === "" && m[2] !== "") start = Math.max(0, st.size - Number(m[2]));
        else if (m && m[1] !== "") { start = Number(m[1]); if (m[2] !== "") end = Math.min(Number(m[2]), st.size - 1); }
        if (!m || (m[1] === "" && m[2] === "") || start > end || start >= st.size) {
            res.writeHead(416, { ...headers, "Content-Range": `bytes */${st.size}` }).end();
            done(416, 0, range);
            return;
        }
        status = 206;
        headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["Content-Length"] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === "HEAD") { res.end(); done(status, 0, range); return; }
    fs.createReadStream(s.file, { start, end }).on("end", () => done(status, end - start + 1, range)).on("error", () => res.destroy()).pipe(res);
}

http.createServer(handle).listen(port, host, () => {
    log(`EmulatorStream.js index server: http://${host}:${port}${prefix}  games=${games} (read-only)  indexes=${indexDir}${indexer.auto ? " (auto-build)" : ""}${hintsDir ? `  hints=${hintsDir} at ${hintsPrefix}` : ""}`);
});
