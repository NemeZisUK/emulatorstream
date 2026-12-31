#!/usr/bin/env node
// EmulatorStream.js reference server: game library over HTTP Range, BIOS files, seek indexes (built when first asked
// for), DOS launch hints, save store, RetroAchievements proxy, the player's data folder and an optional library site,
// all from one JSON config file (docs/server.md).
// Usage: emulatorstream-server [--config FILE] [--host H] [--port N] [--check]
//        emulatorstream-server build-site [--config FILE]
// FILE defaults to $EMULATORSTREAM_CONFIG, then ./emulatorstream-server.json.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { AutoIndexer, INDEX_REQUEST_RE } from "./indexer.mjs";
import { createSaveStoreHandler } from "./savestore-server.mjs";
import { createRaProxyHandler } from "./ra-proxy.mjs";
import { sendFile, resolveSafe } from "./httpfile.mjs";
import { parseMap } from "./static-site.mjs";
import { KINDS } from "../../data/src/wadinfo.js";
import { parseDosLaunch } from "../../data/src/doslaunch.js";
import { isMain } from "./ismain.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).version; } catch { return "unknown"; } })();
export const HEALTH_PATH = "/emulatorstream/health";

// Site builds run in a worker so the server keeps answering while a big library is scanned
if (!isMainThread && workerData && workerData.esSiteBuild) {
    const { build } = await import("./static-site.mjs");
    build(workerData.esSiteBuild).then(
        (r) => parentPort.postMessage({ type: "done", counts: r.counts, notes: r.notes }),
        (e) => parentPort.postMessage({ type: "error", message: e.message })
    );
}

// ---------- config ----------

const SECTIONS = {
    listen: { host: "string", port: "port" },
    player: { dir: "path", path: "prefix" },
    site: { dir: "path", path: "prefix", build: "bool", rebuildMinutes: "number", title: "string", systems: "strings", map: "strings", bios: "bios", doomIwads: "iwads", hash: "bool" },
    library: { dir: "path", path: "prefix" },
    bios: { dir: "path", path: "prefix" },
    indexes: { dir: "path", path: "prefix", auto: "bool", stepKiB: "number", archiveStepKiB: "number", minSizeMiB: "number" },
    hints: { dir: "path", path: "prefix" },
    saves: { dir: "path", path: "prefix", accounts: "accounts", accountsFile: "path", open: "bool" },
    retroAchievements: { proxy: "bool", path: "urlpath" },
    access: { tokens: "strings", tokensFile: "path" },
    isolation: { enabled: "bool", coep: "string" },
    cors: { origins: "origins" }
};
const LOG_LEVELS = ["requests", "errors", "off"];
const COEP = ["require-corp", "credentialless"];

const isInside = (dir, p) => { const r = path.relative(dir, p); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

function checkType(type, v) {
    switch (type) {
    case "string": return typeof v === "string";
    case "bool": return typeof v === "boolean";
    case "number": return typeof v === "number" && Number.isFinite(v) && v >= 0;
    case "port": return Number.isInteger(v) && v >= 0 && v <= 65535;
    case "path": return typeof v === "string" && v !== "";
    case "prefix": return typeof v === "string" && /^\/([^?#]*\/)?$/.test(v);
    case "urlpath": return typeof v === "string" && /^\/[^?#]*[^/?#]$/.test(v);
    case "strings": return Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "");
    case "bios": return v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((u) => typeof u === "string" || (Array.isArray(u) && u.every((s) => typeof s === "string")));
    case "iwads": return v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([k, u]) => KINDS.includes(k) && typeof u === "string" && u !== "");
    case "accounts": return v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((a) => typeof a === "string" && a !== "");
    case "origins": return v === "*" || (Array.isArray(v) && v.every((s) => typeof s === "string"));
    default: return false;
    }
}

const TYPE_TEXT = { prefix: 'a URL path starting and ending with "/"', urlpath: 'a URL path starting with "/" (no trailing "/")', strings: "a list of strings", bios: "an object of KEY: URL or [URLs]", iwads: `an object of KIND: URL (KIND one of ${KINDS.join(", ")})`, accounts: "an object of token: account", origins: '"*" or a list of origins', port: "a port number", number: "a number >= 0", path: "a folder/file path" };

function readLines(file) {
    return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/**
 * Check a parsed config object and fill in defaults. Paths are resolved against `baseDir`. Throws one Error listing
 * every problem. Only reads the file system (folders that must exist, token files).
 */
export function loadConfig(raw, baseDir = process.cwd()) {
    const errors = [];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("config must be a JSON object");
    for (const key of Object.keys(raw)) {
        if (key.startsWith("_") || key.startsWith("$") || key === "log") continue;
        if (!SECTIONS[key]) errors.push(`unknown setting "${key}"`);
    }
    const sec = {};
    for (const [name, keys] of Object.entries(SECTIONS)) {
        const v = raw[name];
        if (v === undefined || v === null || v === false) { sec[name] = v === false ? false : null; continue; }
        if (typeof v !== "object" || Array.isArray(v)) { errors.push(`"${name}" must be an object (or false)`); sec[name] = null; continue; }
        const out = {};
        for (const [k, val] of Object.entries(v)) {
            if (k.startsWith("_")) continue;
            if (!keys[k]) { errors.push(`unknown setting "${name}.${k}"`); continue; }
            if (!checkType(keys[k], val)) { errors.push(`"${name}.${k}" must be ${TYPE_TEXT[keys[k]] || "a " + keys[k]}`); continue; }
            out[k] = keys[k] === "path" ? path.resolve(baseDir, val) : val;
        }
        sec[name] = out;
    }
    const log = raw.log ?? "requests";
    if (!LOG_LEVELS.includes(log)) errors.push(`"log" must be one of ${LOG_LEVELS.join(", ")}`);

    const cfg = {
        listen: { host: sec.listen?.host ?? "127.0.0.1", port: sec.listen?.port ?? 8080 },
        player: sec.player === false ? null : { dir: sec.player?.dir ?? path.join(REPO, "data"), path: sec.player?.path ?? "/data/" },
        library: sec.library ? { dir: sec.library.dir, path: sec.library.path ?? "/games/" } : null,
        bios: sec.bios ? { dir: sec.bios.dir, path: sec.bios.path ?? "/bios/" } : null,
        indexes: sec.indexes ? { dir: sec.indexes.dir, path: sec.indexes.path ?? "/emulatorstream/idx/", auto: sec.indexes.auto ?? true, stepKiB: sec.indexes.stepKiB, archiveStepKiB: sec.indexes.archiveStepKiB, minSizeMiB: sec.indexes.minSizeMiB } : null,
        hints: sec.hints ? { dir: sec.hints.dir, path: sec.hints.path ?? "/emulatorstream/hints/" } : null,
        saves: sec.saves ? { dir: sec.saves.dir, path: sec.saves.path ?? "/saves/", accounts: null, open: sec.saves.open === true } : null,
        ra: sec.retroAchievements && sec.retroAchievements.proxy !== false ? { path: sec.retroAchievements.path ?? "/ra" } : null,
        site: sec.site ? { dir: sec.site.dir, path: sec.site.path ?? "/", build: sec.site.build === true, rebuildMinutes: sec.site.rebuildMinutes ?? 0,
            title: sec.site.title, systems: sec.site.systems, map: sec.site.map ?? [], bios: sec.site.bios ?? {}, doomIwads: sec.site.doomIwads ?? {}, hash: sec.site.hash === true } : null,
        tokens: null,
        isolation: { enabled: sec.isolation?.enabled ?? true, coep: sec.isolation?.coep ?? "require-corp" },
        cors: sec.cors?.origins ?? null,
        log
    };
    if (!COEP.includes(cfg.isolation.coep)) errors.push(`"isolation.coep" must be ${COEP.join(" or ")}`);

    // Folders: what must exist, what must have a folder set
    for (const name of ["library", "bios", "indexes", "hints", "saves", "site"]) {
        if (cfg[name] && !cfg[name].dir) errors.push(`"${name}.dir" is missing`);
    }
    for (const name of ["player", "library", "bios", "hints"]) {
        if (cfg[name]?.dir && !isDir(cfg[name].dir)) errors.push(`${name} folder not found: ${cfg[name].dir}`);
    }
    if (cfg.player?.dir && !fs.existsSync(path.join(cfg.player.dir, "loader.js"))) errors.push(`player folder has no loader.js: ${cfg.player.dir}`);
    if (cfg.site?.dir && !cfg.site.build && !isDir(cfg.site.dir)) errors.push(`site folder not found: ${cfg.site.dir} (set "site.build": true to make it from the library)`);
    if (cfg.indexes && !cfg.library) errors.push('"indexes" needs "library"');
    if (cfg.hints && !cfg.library) errors.push('"hints" needs "library" (hint paths are library paths)');
    if (cfg.site?.build && !cfg.library) errors.push('"site.build" needs "library"');
    if (cfg.site?.build && !cfg.player && !(cfg.site.dir && fs.existsSync(path.join(cfg.site.dir, "data", "loader.js")))) errors.push('"site.build" with "player": false needs SITE/data/loader.js');
    if (cfg.site?.map?.length) { try { parseMap(cfg.site.map); } catch (e) { errors.push(`"site.map": ${e.message}`); } }

    // Written folders never inside a read-only one
    const readOnly = [["library", cfg.library?.dir], ["bios", cfg.bios?.dir], ["player", cfg.player?.dir]].filter(([, d]) => d);
    const written = [["indexes", cfg.indexes?.dir], ["saves", cfg.saves?.dir], ...(cfg.site?.build ? [["site", cfg.site.dir]] : [])].filter(([, d]) => d);
    for (const [wn, wd] of written) {
        for (const [rn, rd] of readOnly) if (isInside(rd, wd)) errors.push(`${wn} folder must be outside the ${rn} folder (${rn} is only read)`);
    }

    // Saves: who is who
    if (cfg.saves) {
        const acc = new Map();
        for (const [t, a] of Object.entries(sec.saves.accounts ?? {})) acc.set(t, a);
        if (sec.saves.accountsFile) {
            try {
                const obj = JSON.parse(fs.readFileSync(sec.saves.accountsFile, "utf8").replace(/^\uFEFF/, ""));
                if (!checkType("accounts", obj)) throw new Error("must be an object of token: account");
                for (const [t, a] of Object.entries(obj)) acc.set(t, a);
            } catch (e) { errors.push(`saves.accountsFile: ${e.message}`); }
        }
        for (const a of acc.values()) if (/[\\/\0]/.test(a) || a === "." || a === "..") errors.push(`saves account name not allowed: "${a}"`);
        if (acc.size) cfg.saves.accounts = acc;
        else if (!cfg.saves.open) errors.push('"saves" needs "accounts" / "accountsFile", or "open": true (every bearer token is its own account, no token = "guest")');
    }

    // Library access tokens
    if (sec.access) {
        const list = [...(sec.access.tokens ?? [])];
        if (sec.access.tokensFile) { try { list.push(...readLines(sec.access.tokensFile)); } catch (e) { errors.push(`access.tokensFile: ${e.message}`); } }
        if (!list.length) errors.push('"access" is set but has no tokens');
        cfg.tokens = new Set(list.map(hashToken));
    }

    // CORS origins
    if (Array.isArray(cfg.cors)) {
        for (const o of cfg.cors) {
            let ok = false;
            try { const u = new URL(o); ok = (u.protocol === "https:" || u.protocol === "http:") && u.origin === o; } catch { ok = false; }
            if (!ok) errors.push(`cors origin must look like https://host[:port] (no path): "${o}"`);
        }
        if (!cfg.cors.length) cfg.cors = null;
    }

    // URL prefixes must not overlap (the site is the fallback for everything else)
    const prefixes = [["player", cfg.player?.path], ["library", cfg.library?.path], ["bios", cfg.bios?.path], ["indexes", cfg.indexes?.path],
        ["hints", cfg.hints?.path], ["saves", cfg.saves?.path], ["retroAchievements", cfg.ra ? cfg.ra.path + "/" : null], ["health", HEALTH_PATH + "/"]].filter(([, p]) => p);
    if (cfg.site && cfg.site.path !== "/") prefixes.push(["site", cfg.site.path]);
    for (let i = 0; i < prefixes.length; i++) {
        for (let j = i + 1; j < prefixes.length; j++) {
            const [an, a] = prefixes[i], [bn, b] = prefixes[j];
            if (a.startsWith(b) || b.startsWith(a)) errors.push(`URL paths overlap: ${an} ${a.replace(/\/$/, "") || "/"} and ${bn} ${b.replace(/\/$/, "") || "/"}`);
        }
    }
    if (errors.length) { const e = new Error("config problems:\n  - " + errors.join("\n  - ")); e.problems = errors; throw e; }
    return cfg;
}

export function readConfigFile(file) {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    let raw;
    try { raw = JSON.parse(text); } catch (e) { throw new Error(`${file}: not valid JSON (${e.message})`); }
    return loadConfig(raw, path.dirname(path.resolve(file)));
}

/** Options for static-site.mjs build() from the config */
export function siteBuildOptions(cfg) {
    const s = cfg.site;
    const o = {
        games: cfg.library.dir, out: s.dir, gamesUrl: cfg.library.path, dataUrl: cfg.player ? cfg.player.path : "data/",
        map: s.map, bios: Object.entries(s.bios).map(([k, v]) => `${k}=${[].concat(v).join(",")}`),
        doomIwad: Object.entries(s.doomIwads ?? {}).map(([k, v]) => `${k}=${v}`),
        noCoiSw: cfg.isolation.enabled, hash: s.hash, quiet: true
    };
    if (s.title) o.title = s.title;
    if (s.systems) o.systems = s.systems.join(",");
    if (cfg.hints) o.hints = cfg.hints.dir;
    if (cfg.indexes) { o.indexDir = cfg.indexes.dir; o.indexUrl = cfg.indexes.path; }
    return o;
}

export function describe(cfg) {
    const lines = [];
    const at = (p) => p.replace(/\/$/, "") || "/";
    if (cfg.site) lines.push(`site       ${at(cfg.site.path)} <- ${cfg.site.dir}${cfg.site.build ? ` (built from the library${cfg.site.rebuildMinutes ? `, every ${cfg.site.rebuildMinutes} min` : " at start"})` : ""}`);
    if (cfg.player) lines.push(`player     ${at(cfg.player.path)} <- ${cfg.player.dir}`);
    if (cfg.library) lines.push(`library    ${at(cfg.library.path)} <- ${cfg.library.dir} (read only)${cfg.tokens ? ", bearer token required" : ""}`);
    if (cfg.bios) lines.push(`bios       ${at(cfg.bios.path)} <- ${cfg.bios.dir} (read only)`);
    if (cfg.indexes) lines.push(`indexes    ${at(cfg.indexes.path)} + <game>.esidx <- ${cfg.indexes.dir}${cfg.indexes.auto ? " (built when first asked for)" : " (existing only)"}`);
    if (cfg.hints) lines.push(`hints      ${at(cfg.hints.path)} <- ${cfg.hints.dir}`);
    if (cfg.saves) lines.push(`saves      ${at(cfg.saves.path)} <- ${cfg.saves.dir} (${cfg.saves.accounts ? cfg.saves.accounts.size + " account token(s)" : "open: any token = own account"})`);
    if (cfg.ra) lines.push(`ra proxy   ${cfg.ra.path}`);
    lines.push(`isolation  ${cfg.isolation.enabled ? "COOP/COEP (" + cfg.isolation.coep + ")" : "off"}   cors ${cfg.cors ? (cfg.cors === "*" ? "*" : cfg.cors.join(" ")) : "same origin only"}   log ${cfg.log}`);
    return lines;
}

// ---------- server ----------

/**
 * Build the HTTP server for a loaded config. Returns { server, listen(), close(), buildSite(), indexer }.
 * `log(line)` gets startup lines, indexer/site messages and (by config.log) request lines.
 */
export function createServer(cfg, { log = (l) => console.log(`${new Date().toISOString()} ${l}`) } = {}) {
    if (cfg.indexes) fs.mkdirSync(cfg.indexes.dir, { recursive: true });
    if (cfg.saves) fs.mkdirSync(cfg.saves.dir, { recursive: true });
    if (cfg.site?.build) fs.mkdirSync(cfg.site.dir, { recursive: true });
    const indexer = cfg.indexes ? new AutoIndexer({ gamesDir: cfg.library.dir, indexDir: cfg.indexes.dir, auto: cfg.indexes.auto, stepKiB: cfg.indexes.stepKiB, archiveStepKiB: cfg.indexes.archiveStepKiB, minSizeMiB: cfg.indexes.minSizeMiB, log }) : null;
    const saveStore = cfg.saves ? createSaveStoreHandler({ dir: cfg.saves.dir, prefix: cfg.saves.path, tokens: cfg.saves.accounts }) : null;
    const raProxy = cfg.ra ? createRaProxyHandler({ prefix: cfg.ra.path, log: (m) => log(`ra ${m}`) }) : null;

    const site = { ready: !cfg.site?.build || fs.existsSync(path.join(cfg.site.dir, "library.json")), building: null, again: false, worker: null, timer: null };

    function buildSite(reason = "requested") {
        if (!cfg.site?.build) return Promise.resolve(null);
        if (site.building) { site.again = true; return site.building; }
        const t0 = Date.now();
        log(`site: building from the library (${reason})`);
        site.building = new Promise((resolve) => {
            const w = site.worker = new Worker(new URL(import.meta.url), { workerData: { esSiteBuild: siteBuildOptions(cfg) } });
            let result = null;
            w.on("message", (m) => {
                result = m;
                if (m.type === "done") {
                    site.ready = true;
                    const c = m.counts;
                    log(`site: ${c.games} games (${c.written} manifests written, ${c.reused} unchanged), ${c.hints} DOS hints, ${c.indexes} seek indexes in ${((Date.now() - t0) / 1000).toFixed(1)} s${m.notes.length ? `, ${m.notes.length} note(s)` : ""}`);
                    for (const n of m.notes.slice(0, 20)) log(`site note: ${n}`);
                    if (m.notes.length > 20) log(`site note: ... ${m.notes.length - 20} more (run "emulatorstream-server build-site" to see all)`);
                } else log(`site: build FAILED: ${m.message}`);
            });
            w.on("error", (e) => { result = { type: "error", message: e.message }; log(`site: build FAILED: ${e.message}`); });
            w.on("exit", () => {
                site.worker = null;
                site.building = null;
                resolve(result);
                if (site.again) { site.again = false; buildSite("changes while building"); }
            });
        });
        return site.building;
    }

    const corsFor = (req) => {
        if (!cfg.cors) return {};
        const origin = req.headers.origin;
        const allow = cfg.cors === "*" ? "*" : (cfg.cors.includes(origin) ? origin : null);
        if (!allow) return {};
        const h = { "Access-Control-Allow-Origin": allow, "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified" };
        if (allow !== "*") { h["Access-Control-Allow-Credentials"] = "true"; h.Vary = "Origin"; }
        return h;
    };
    const tokenOk = (req) => {
        if (!cfg.tokens) return true;
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        return !!m && cfg.tokens.has(hashToken(m[1]));
    };
    const under = (p, prefix) => prefix && p.startsWith(prefix);

    async function handle(req, res) {
        const started = Date.now();
        let urlPath;
        const done = (status, bytes, range) => {
            if (cfg.log === "requests" || (cfg.log === "errors" && status >= 500)) log(`${req.method} ${urlPath ?? req.url} ${status} ${bytes}B${range ? " range=" + range : ""} ${Date.now() - started}ms`);
        };
        try { urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400).end(); done(400, 0); return; }

        const headers = { "X-Content-Type-Options": "nosniff", ...corsFor(req) };
        if (cfg.isolation.enabled) {
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            headers["Cross-Origin-Embedder-Policy"] = cfg.isolation.coep;
            headers["Cross-Origin-Resource-Policy"] = cfg.cors ? "cross-origin" : "same-origin";
        }
        const fail = (status, body) => {
            const h = { ...headers, "Cache-Control": "no-store" };
            if (status === 401) h["WWW-Authenticate"] = "Bearer";
            if (body !== undefined) h["Content-Type"] = "text/plain; charset=utf-8";
            res.writeHead(status, h).end(req.method === "HEAD" ? undefined : body);
            done(status, 0);
        };

        if (urlPath === HEALTH_PATH) {
            const body = JSON.stringify({ ok: true, server: "EmulatorStream.js", version: VERSION, site: cfg.site ? (!site.ready ? "building" : site.building ? "rebuilding" : "ready") : null, indexing: indexer?.current ? indexer.current.rel : null });
            res.writeHead(200, { ...headers, "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" }).end(req.method === "HEAD" ? undefined : body);
            done(200, body.length);
            return;
        }
        if (saveStore && saveStore(req, res, urlPath, headers)) { res.once("finish", () => done(res.statusCode, 0)); return; }
        if (raProxy && raProxy(req, res, urlPath, { ...headers, "Access-Control-Allow-Methods": "GET, POST" })) { res.once("finish", () => done(res.statusCode, 0)); return; }

        const kind = under(urlPath, cfg.hints?.path) ? "hint" : under(urlPath, cfg.indexes?.path) ? "idx"
            : under(urlPath, cfg.library?.path) ? "lib" : under(urlPath, cfg.bios?.path) ? "bios"
                : under(urlPath, cfg.player?.path) ? "player" : under(urlPath, cfg.site?.path) ? "site" : null;
        if (!kind) { fail(404, "not found"); return; }
        const gameData = kind !== "player" && kind !== "site";

        if (req.method === "OPTIONS") {
            res.writeHead(204, { ...headers, "Access-Control-Allow-Headers": "Range, If-Range, Authorization", "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Max-Age": "86400" }).end();
            done(204, 0);
            return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") { fail(405); return; }
        if (gameData && !tokenOk(req)) { fail(401); return; }
        // Game data is never stored by the browser; code and pages are revalidated so updates show up
        headers["Cache-Control"] = gameData ? "no-store" : "no-cache";
        headers["Accept-Ranges"] = "bytes";

        if (kind === "hint") {
            delete headers["Accept-Ranges"];
            const file = /\.json$/i.test(urlPath) ? resolveSafe(cfg.hints.dir, urlPath.slice(cfg.hints.path.length)) : null;
            let text = null;
            try { if (file) text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); } catch { text = null; }
            if (text === null) { fail(404); return; }
            let parsed;
            try { parsed = parseDosLaunch(JSON.parse(text)); } catch (e) { parsed = { hint: null, errors: ["not JSON: " + e.message] }; }
            if (parsed.errors.length) log(`hint ${file}: ${parsed.errors.join("; ")}`);
            if (!parsed.hint) { fail(404); return; }
            const body = Buffer.from(text);
            res.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length }).end(req.method === "HEAD" ? undefined : body);
            done(200, body.length);
            return;
        }

        // Seek indexes: under the index path (library layout) or next to the zip in the library URL space
        let zip = null;
        if (kind === "idx" && INDEX_REQUEST_RE.test(urlPath)) zip = resolveSafe(cfg.library.dir, urlPath.slice(cfg.indexes.path.length, -".esidx".length));
        else if (kind === "lib" && indexer && INDEX_REQUEST_RE.test(urlPath)) zip = resolveSafe(cfg.library.dir, urlPath.slice(cfg.library.path.length, -".esidx".length));
        if (kind === "idx" || zip) {
            const s = zip ? indexer.status(zip) : null;
            if (s && s.job) {
                const body = JSON.stringify({ emulatorstream: "indexing", ...s.job, retryMs: 1000 });
                res.writeHead(202, { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) }).end(req.method === "HEAD" ? undefined : body);
                done(202, 0);
                return;
            }
            if (!s || !s.file) { fail(404); return; }
            sendFile(req, res, s.file, fs.statSync(s.file), { ...headers, "Content-Type": "application/octet-stream" }, done);
            return;
        }

        const base = { lib: cfg.library?.dir, bios: cfg.bios?.dir, player: cfg.player?.dir, site: cfg.site?.dir }[kind];
        const prefix = { lib: cfg.library?.path, bios: cfg.bios?.path, player: cfg.player?.path, site: cfg.site?.path }[kind];
        if (kind === "site" && !site.ready) {
            const body = "<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=10><title>Building…</title><p>The game library is being built. This page reloads by itself.";
            res.writeHead(503, { ...headers, "Cache-Control": "no-store", "Retry-After": "10", "Content-Type": "text/html; charset=utf-8" }).end(req.method === "HEAD" ? undefined : body);
            done(503, 0);
            return;
        }
        let file = resolveSafe(base, urlPath.slice(prefix.length));
        let st = null;
        try { st = file ? fs.statSync(file) : null; } catch { st = null; }
        if (st && st.isDirectory()) {
            // Folders: index.html for the site, nothing else is listed
            if (kind !== "site") { fail(404, "not found"); return; }
            if (!urlPath.endsWith("/")) { res.writeHead(301, { ...headers, Location: encodeURI(urlPath + "/") }).end(); done(301, 0); return; }
            file = path.join(file, "index.html");
            try { st = fs.statSync(file); } catch { st = null; }
        }
        if (!st || !st.isFile()) { fail(404, "not found"); return; }
        sendFile(req, res, file, st, headers, done);
    }

    const server = http.createServer((req, res) => {
        handle(req, res).catch((e) => {
            log(`error ${req.method} ${req.url}: ${e.message}`);
            if (!res.headersSent) res.writeHead(500, { "Cache-Control": "no-store" }).end();
            else res.destroy();
        });
    });

    return {
        server, indexer, buildSite, site,
        listen(port = cfg.listen.port, host = cfg.listen.host) {
            return new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(port, host, () => {
                    server.off("error", reject);
                    const a = server.address();
                    if (cfg.site?.build) {
                        buildSite(site.ready ? "start, serving the previous build meanwhile" : "start");
                        if (cfg.site.rebuildMinutes > 0) { site.timer = setInterval(() => buildSite("timer"), cfg.site.rebuildMinutes * 60000); site.timer.unref(); }
                    }
                    resolve(a);
                });
            });
        },
        async close() {
            if (site.timer) clearInterval(site.timer);
            if (site.worker) await site.worker.terminate();
            if (indexer?.worker) await indexer.worker.terminate();
            await new Promise((r) => { server.close(() => r()); server.closeIdleConnections?.(); setTimeout(() => { server.closeAllConnections?.(); }, 2000).unref(); });
        }
    };
}

// ---------- CLI ----------

async function main(argv) {
    const args = [...argv];
    const cmd = args[0] && !args[0].startsWith("--") ? args.shift() : "serve";
    const opt = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
    const flag = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
    const file = opt("--config") ?? process.env.EMULATORSTREAM_CONFIG ?? "emulatorstream-server.json";
    const host = opt("--host"), port = opt("--port"), check = flag("--check");
    const usage = "usage: emulatorstream-server [--config FILE] [--host H] [--port N] [--check]\n       emulatorstream-server build-site [--config FILE]\nconfig reference: docs/server.md";
    if (flag("--help") || flag("-h")) { console.log(usage); return 0; }
    if (!["serve", "build-site"].includes(cmd) || args.length) { console.error(usage); return 2; }
    if (!fs.existsSync(file)) { console.error(`config file not found: ${path.resolve(file)} (use --config FILE or $EMULATORSTREAM_CONFIG; see docs/server.md)`); return 2; }
    let cfg;
    try { cfg = readConfigFile(file); } catch (e) { console.error(e.message); return 2; }
    if (host) cfg.listen.host = host;
    if (port !== undefined) {
        const n = Number(port);
        if (!Number.isInteger(n) || n < 0 || n > 65535) { console.error("--port must be a port number"); return 2; }
        cfg.listen.port = n;
    }

    if (cmd === "build-site") {
        if (!cfg.site?.build) { console.error('build-site needs "site": { "dir": …, "build": true } in the config'); return 2; }
        const { build } = await import("./static-site.mjs");
        const t0 = Date.now();
        const { counts, notes, out } = await build({ ...siteBuildOptions(cfg), quiet: false });
        for (const n of notes) console.error(`note: ${n}`);
        console.log(`${counts.games} games (${counts.written} manifests written, ${counts.reused} unchanged), ${counts.hints} DOS hints, ${counts.indexes} seek indexes -> ${out} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        return 0;
    }
    if (check) {
        console.log(`config OK: ${path.resolve(file)}\nlisten     http://${cfg.listen.host}:${cfg.listen.port}/`);
        for (const l of describe(cfg)) console.log(l);
        return 0;
    }

    const app = createServer(cfg, cfg.log === "off" ? { log: () => {} } : undefined);
    const say = (l) => console.log(`${new Date().toISOString()} ${l}`);
    let addr;
    try { addr = await app.listen(); } catch (e) { console.error(`can't listen on ${cfg.listen.host}:${cfg.listen.port}: ${e.message}`); return 1; }
    say(`EmulatorStream.js server ${VERSION}: http://${addr.address.includes(":") ? `[${addr.address}]` : addr.address}:${addr.port}/  (config ${path.resolve(file)})`);
    for (const l of describe(cfg)) say(l);
    if (cfg.saves?.open) say("warning: saves are open (any bearer token is its own account); put a login in front or set saves.accounts");
    if (cfg.listen.host !== "127.0.0.1" && cfg.listen.host !== "localhost" && !cfg.tokens) say("note: listening beyond this machine with no access tokens: anyone who can reach it can read the library");
    const stop = (sig) => { say(`${sig}: stopping`); app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
    process.once("SIGTERM", () => stop("SIGTERM"));
    process.once("SIGINT", () => stop("SIGINT"));
    return null;
}

if (isMainThread && isMain(import.meta.url)) {
    main(process.argv.slice(2)).then((c) => { if (c !== null) process.exit(c); }, (e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
