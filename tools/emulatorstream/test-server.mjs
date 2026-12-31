#!/usr/bin/env node
// Tests for the reference server (server.mjs): config checks, every route, site build, CLI.
// Builds its own library in a temp dir. Usage: node tools/emulatorstream/test-server.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig, createServer, siteBuildOptions, describe, HEALTH_PATH } from "./server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-server-"));
let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

function mixed(n, seed) {
    const b = Buffer.alloc(n);
    let x = seed >>> 0;
    const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0);
    const words = ["the ", "disc ", "stream ", "sector ", "index ", "\n", "DOS "];
    for (let i = 0; i < n;) {
        if ((i >> 18) % 3 === 2) { const end = Math.min(n, i + 65536); for (; i < end; i++) b[i] = rnd() & 255; }
        else { const w = words[rnd() % words.length]; for (let k = 0; k < w.length && i < n; k++) b[i++] = w.charCodeAt(k); }
    }
    return b;
}

function makeZip(file, entries) {
    const locals = [], centrals = [];
    let off = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name);
        const data = zlib.deflateRawSync(e.data);
        const crc = zlib.crc32(e.data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
        ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(e.data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, name, data); centrals.push(ch, name);
        off += 30 + name.length + data.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.concat([...locals, cd, end]));
}

// ---------- fixtures ----------
const lib = path.join(tmp, "lib"), bios = path.join(tmp, "bios"), hints = path.join(tmp, "hints"), player = path.join(tmp, "player");
makeZip(path.join(lib, "dos", "Big Game.zip"), [{ name: "cd/disc.iso", data: mixed(6 << 20, 1) }, { name: "GAME.EXE", data: mixed(40000, 2) }]);
makeZip(path.join(lib, "dos", "Small.zip"), [{ name: "KEEN.EXE", data: mixed(200000, 3) }]);
fs.mkdirSync(path.join(lib, "psx"), { recursive: true });
fs.writeFileSync(path.join(lib, "psx", "Game (USA).bin"), mixed(1 << 20, 4));
fs.writeFileSync(path.join(lib, "psx", "Game (USA).cue"), 'FILE "Game (USA).bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
fs.writeFileSync(path.join(lib, "psx", ".hidden"), "x");
fs.writeFileSync(path.join(tmp, "secret.txt"), "outside");
fs.mkdirSync(bios); fs.writeFileSync(path.join(bios, "scph.bin"), mixed(4096, 5));
fs.mkdirSync(path.join(hints, "dos"), { recursive: true });
fs.writeFileSync(path.join(hints, "dos", "Small.zip.json"), JSON.stringify({ run: "C:\\KEEN.EXE" }));
fs.writeFileSync(path.join(hints, "dos", "Big Game.zip.json"), "{ not json");
fs.mkdirSync(path.join(player, "cores"), { recursive: true });
fs.writeFileSync(path.join(player, "loader.js"), "// loader");
fs.writeFileSync(path.join(tmp, "tokens.txt"), "# library tokens\nfile-token\n\n");
fs.writeFileSync(path.join(tmp, "accounts.json"), JSON.stringify({ "tok-b": "bob" }));

// ---------- config ----------
{
    const c = loadConfig({ library: { dir: "lib" } }, tmp);
    ok(c.listen.host === "127.0.0.1" && c.listen.port === 8080, "default listen");
    ok(c.library.dir === lib && c.library.path === "/games/", "relative dir resolved against the config folder + default path");
    ok(c.player.path === "/data/" && fs.existsSync(path.join(c.player.dir, "loader.js")), "default player = repo data/");
    ok(c.isolation.enabled && c.isolation.coep === "require-corp" && c.log === "requests" && c.cors === null, "default isolation/log/cors");
    ok(c.indexes === null && c.saves === null && c.ra === null && c.site === null && c.tokens === null, "everything else off by default");
    ok(loadConfig({ player: false }, tmp).player === null, "player: false");
    const r = loadConfig({ retroAchievements: {} }, tmp);
    ok(r.ra && r.ra.path === "/ra", "retroAchievements {} = proxy on at /ra");
    ok(loadConfig({ retroAchievements: { proxy: false } }, tmp).ra === null, "proxy: false");
    ok(loadConfig({ _comment: "x", $schema: "y", library: { dir: lib, _note: 1 } }, tmp).library.dir === lib, "_/$ keys ignored");

    const t = loadConfig({ library: { dir: lib }, access: { tokens: ["a"], tokensFile: "tokens.txt" } }, tmp);
    ok(t.tokens.size === 2, "tokens from list + file (comments/blank lines skipped)");
    const s = loadConfig({ saves: { dir: "saves", accounts: { "tok-a": "alice" }, accountsFile: "accounts.json" } }, tmp);
    ok(s.saves.accounts.get("tok-a") === "alice" && s.saves.accounts.get("tok-b") === "bob", "save accounts from object + file");
    ok(loadConfig({ saves: { dir: "saves", open: true } }, tmp).saves.accounts === null, "open save store");

    const bad = (raw, re, name) => ok(throwsWith(() => loadConfig(raw, tmp), re), name);
    bad({ bogus: 1 }, /unknown setting "bogus"/, "unknown section");
    bad({ library: { dir: lib, pth: "/x/" } }, /unknown setting "library.pth"/, "unknown key");
    bad({ listen: { port: "80" } }, /listen.port/, "port type");
    bad({ library: { dir: lib, path: "games" } }, /library.path/, "prefix without slashes");
    bad({ library: { dir: "nope" } }, /library folder not found/, "missing library folder");
    bad({ library: [] }, /"library" must be an object/, "section type");
    bad({ log: "loud" }, /"log" must be/, "log level");
    bad({ isolation: { coep: "x" } }, /isolation.coep/, "coep value");
    bad({ indexes: { dir: "idx" } }, /"indexes" needs "library"/, "indexes need library");
    bad({ hints: { dir: hints } }, /"hints" needs "library"/, "hints need library");
    bad({ library: { dir: lib }, indexes: { dir: path.join(lib, "idx") } }, /indexes folder must be outside the library/, "index folder inside library");
    bad({ library: { dir: lib }, saves: { dir: path.join(lib, "s"), open: true } }, /saves folder must be outside the library/, "save folder inside library");
    bad({ library: { dir: lib }, site: { dir: path.join(lib, "site"), build: true } }, /site folder must be outside the library/, "site build folder inside library");
    bad({ saves: { dir: "s" } }, /"saves" needs "accounts"/, "saves without accounts");
    bad({ saves: { dir: "s", accounts: { t: "../x" } } }, /account name not allowed/, "bad account name");
    bad({ access: {} }, /no tokens/, "access without tokens");
    bad({ cors: { origins: ["https://a.example/x"] } }, /cors origin/, "cors origin with a path");
    bad({ library: { dir: lib, path: "/data/" } }, /URL paths overlap: player \/data and library \/data/, "overlapping prefixes");
    bad({ library: { dir: lib, path: "/emulatorstream/" } }, /overlap/, "prefix covering the health path");
    bad({ site: { dir: "nosite" } }, /site folder not found/, "existing site folder needed without build");
    bad({ site: { dir: "s2", build: true } }, /"site.build" needs "library"/, "site build needs library");
    bad({ library: { dir: lib }, site: { dir: "s3", build: true, map: ["bad"] } }, /site.map/, "site map checked");
    bad({ player: { dir: tmp } }, /no loader.js/, "player folder without loader.js");
    bad({ library: { dir: lib }, site: { dir: "s4", build: true, doomIwads: { quake: "/x.wad" } } }, /site.doomIwads/, "doom IWAD kind checked");
    bad({ library: { dir: lib }, site: { dir: "s4", build: true, doomIwads: { doom2: 5 } } }, /site.doomIwads/, "doom IWAD url checked");
    const dsite = loadConfig({ library: { dir: lib }, site: { dir: "s4", build: true, doomIwads: { doom2: "/iwads/DOOM2.WAD", tnt: "/iwads/TNT.WAD" } } }, tmp);
    ok(siteBuildOptions(dsite).doomIwad.join() === "doom2=/iwads/DOOM2.WAD,tnt=/iwads/TNT.WAD", "doom IWADs passed to the site build");
    ok(throwsWith(() => loadConfig({ bogus: 1, log: "x" }, tmp), /bogus[\s\S]*log/), "all problems in one error");
    ok(loadConfig({ cors: { origins: "*" } }, tmp).cors === "*" && loadConfig({ cors: { origins: ["https://a.example:8443"] } }, tmp).cors[0] === "https://a.example:8443", "cors * / list");
}

// ---------- server ----------
const idxDir = path.join(tmp, "idx"), saves = path.join(tmp, "saves"), siteDir = path.join(tmp, "site");
const cfg = loadConfig({
    listen: { port: 0 }, player: { dir: player }, library: { dir: lib }, bios: { dir: bios },
    indexes: { dir: idxDir, minSizeMiB: 1 }, hints: { dir: hints },
    saves: { dir: saves, accounts: { "tok-a": "alice" } }, retroAchievements: {},
    site: { dir: siteDir, build: true, title: "Test library", bios: { psx: "/bios/scph.bin" } },
    access: { tokens: ["lib-token"] }, cors: { origins: ["https://front.example"] }, log: "requests"
}, tmp);
const lines = [];
const app = createServer(cfg, { log: (l) => lines.push(l) });
ok(app.site.ready === false, "site not ready before the first build");
const addr = await app.listen(0, "127.0.0.1");
const base = `http://127.0.0.1:${addr.port}`;
const auth = { Authorization: "Bearer lib-token" };
const get = (p, headers = {}, method = "GET") => fetch(base + p, { headers, method, redirect: "manual" });
const raw = (p) => new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: addr.port, path: p, headers: auth }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); }).on("error", reject);
});

try {
    let r = await get(HEALTH_PATH);
    let j = await r.json();
    ok(r.status === 200 && j.ok && j.server === "EmulatorStream.js" && ["building", "ready"].includes(j.site), "health", JSON.stringify(j));
    ok(r.headers.get("cache-control") === "no-store", "health no-store");

    // Site: 503 until built
    if (!app.site.ready) {
        r = await get("/");
        ok(r.status === 503 && r.headers.get("retry-after") === "10", "site 503 while the first build runs");
        await r.body?.cancel();
    } else ok(true, "site built very fast");
    for (let i = 0; i < 300 && (!app.site.ready || app.site.building); i++) await sleep(100);
    ok(app.site.ready, "site built in the worker");
    ok(lines.some((l) => /site: \d+ games/.test(l)), "site build logged");
    r = await get("/");
    ok(r.status === 200 && /html/.test(r.headers.get("content-type")) && r.headers.get("cache-control") === "no-cache", "site index.html");
    await r.body?.cancel();
    j = await (await get("/library.json")).json();
    ok(j.title === "Test library" && j.dataUrl === "/data/" && j.coiServiceWorker === null, "library.json: title, /data/, no coi-sw with isolation", JSON.stringify({ t: j.title, d: j.dataUrl, c: j.coiServiceWorker }));
    ok(j.games.length === 3 && j.bios.psx === "/bios/scph.bin", "library.json: 3 games + bios", String(j.games.length));
    const small = j.games.find((g) => g.id === "dos/Small.zip");
    ok(small && small.hint === true, "hint embedded for Small.zip");
    const m = await (await get("/" + small.manifest)).json();
    ok(m.base.startsWith("/games/dos/") && m.dosLaunch?.run === "C:\\KEEN.EXE", "manifest base under /games/ + dosLaunch", m.base);
    ok(fs.existsSync(path.join(siteDir, "index.html")) && !fs.existsSync(path.join(siteDir, "coi-sw.js")), "site files, no coi-sw.js");
    const o = siteBuildOptions(cfg);
    ok(o.gamesUrl === "/games/" && o.indexUrl === "/emulatorstream/idx/" && o.indexDir === idxDir && o.hints === hints && o.bios[0] === "psx=/bios/scph.bin", "siteBuildOptions mapping");
    r = await get("/manifests");
    ok(r.status === 301 && r.headers.get("location") === "/manifests/", "site folder without slash → 301");

    // Player data
    r = await get("/data/loader.js");
    ok(r.status === 200 && r.headers.get("cache-control") === "no-cache" && (await r.text()) === "// loader", "player file, no-cache");
    r = await get("/data/cores/");
    ok(r.status === 404, "no folder listing in data/");
    await r.body?.cancel();

    // Isolation + CORS headers
    r = await get("/data/loader.js", { Origin: "https://front.example" });
    ok(r.headers.get("cross-origin-opener-policy") === "same-origin" && r.headers.get("cross-origin-embedder-policy") === "require-corp", "COOP/COEP");
    ok(r.headers.get("cross-origin-resource-policy") === "cross-origin", "CORP cross-origin when cors is set");
    ok(r.headers.get("access-control-allow-origin") === "https://front.example" && r.headers.get("access-control-allow-credentials") === "true" && /Content-Range/.test(r.headers.get("access-control-expose-headers")), "CORS for a listed origin");
    await r.body?.cancel();
    r = await get("/data/loader.js", { Origin: "https://other.example" });
    ok(!r.headers.get("access-control-allow-origin"), "no CORS for other origins");
    await r.body?.cancel();
    r = await get("/games/psx/Game%20(USA).bin", { Origin: "https://front.example", "Access-Control-Request-Method": "GET" }, "OPTIONS");
    ok(r.status === 204 && /Range/.test(r.headers.get("access-control-allow-headers")) && /Authorization/.test(r.headers.get("access-control-allow-headers")), "preflight without token");

    // Library: token, Range, If-Range, HEAD, 416, dot files, traversal
    r = await get("/games/psx/Game%20(USA).bin");
    ok(r.status === 401 && r.headers.get("www-authenticate") === "Bearer", "library needs the token");
    r = await get("/games/psx/Game%20(USA).bin", { Authorization: "Bearer wrong" });
    ok(r.status === 401, "wrong token");
    r = await get("/games/psx/Game%20(USA).bin", { ...auth, Range: "bytes=10-19" });
    const etag = r.headers.get("etag");
    const body = Buffer.from(await r.arrayBuffer());
    ok(r.status === 206 && r.headers.get("content-range") === `bytes 10-19/${1 << 20}` && body.length === 10, "Range 206");
    ok(r.headers.get("cache-control") === "no-store" && r.headers.get("accept-ranges") === "bytes" && /^"[0-9a-f]+-[0-9a-f]+"$/.test(etag), "no-store + strong ETag");
    ok(body.equals(fs.readFileSync(path.join(lib, "psx", "Game (USA).bin")).subarray(10, 20)), "Range bytes right");
    r = await get("/games/psx/Game%20(USA).bin", { ...auth, Range: "bytes=-5" });
    ok(r.status === 206 && r.headers.get("content-length") === "5", "suffix Range");
    await r.body?.cancel();
    r = await get("/games/psx/Game%20(USA).bin", { ...auth, Range: "bytes=0-0", "If-Range": etag });
    ok(r.status === 206, "If-Range match → 206");
    await r.body?.cancel();
    r = await get("/games/psx/Game%20(USA).bin", { ...auth, Range: "bytes=0-0", "If-Range": '"0-0"' });
    ok(r.status === 200 && r.headers.get("content-length") === String(1 << 20), "If-Range mismatch → whole file");
    await r.body?.cancel();
    r = await get("/games/psx/Game%20(USA).bin", { ...auth, Range: `bytes=${2 << 20}-` });
    ok(r.status === 416 && r.headers.get("content-range") === `bytes */${1 << 20}`, "416 past the end");
    r = await get("/games/psx/Game%20(USA).bin", auth, "HEAD");
    ok(r.status === 200 && r.headers.get("content-length") === String(1 << 20), "HEAD");
    r = await get("/games/psx/.hidden", auth);
    ok(r.status === 404, "dot files never served");
    await r.body?.cancel();
    ok(await raw("/games/..%2f..%2fsecret.txt") === 404 && await raw("/games/%2e%2e/%2e%2e/secret.txt") === 404, "no way out of the library");
    r = await get("/games/psx/Game%20(USA).bin", auth, "POST");
    ok(r.status === 405, "POST → 405");
    r = await get("/games/psx/", auth);
    ok(r.status === 404, "no library listing");
    await r.body?.cancel();

    // BIOS
    r = await get("/bios/scph.bin", { ...auth, Range: "bytes=0-15" });
    ok(r.status === 206 && r.headers.get("cache-control") === "no-store", "bios Range");
    await r.body?.cancel();
    r = await get("/bios/scph.bin");
    ok(r.status === 401, "bios needs the token too");

    // Hints
    r = await get("/emulatorstream/hints/dos/Small.zip.json", auth);
    j = await r.json();
    ok(r.status === 200 && j.run === "C:\\KEEN.EXE", "hint served");
    r = await get("/emulatorstream/hints/dos/Big%20Game.zip.json", auth);
    ok(r.status === 404 && lines.some((l) => /hint .*Big Game\.zip\.json: not JSON/.test(l)), "broken hint → 404 + log");
    r = await get("/emulatorstream/hints/dos/None.zip.json", auth);
    ok(r.status === 404, "missing hint 404");
    r = await get("/emulatorstream/hints/dos/Small.zip.json");
    ok(r.status === 401, "hints need the token");

    // Seek indexes: 202 while building, then served at both URLs
    const seen = [];
    let ready = null;
    for (let i = 0; i < 300; i++) {
        r = await get("/emulatorstream/idx/dos/Big%20Game.zip.esidx", { ...auth, Range: "bytes=0-0" });
        if (r.status !== 202) { ready = r; break; }
        seen.push(await r.json());
        await sleep(100);
    }
    ok(seen.length >= 1 && seen[0].emulatorstream === "indexing" && seen[0].total > 0 && seen[0].retryMs === 1000, "202 + progress while indexing", JSON.stringify(seen[0]));
    ok(ready && ready.status === 206, "index ready → 206", String(ready?.status));
    await ready?.body?.cancel();
    ok(fs.existsSync(path.join(idxDir, "dos", "Big Game.zip.esidx")), "index written in the index folder (library layout)");
    ok(!fs.existsSync(path.join(lib, "dos", "Big Game.zip.esidx")), "library untouched");
    r = await get("/games/dos/Big%20Game.zip.esidx", { ...auth, Range: "bytes=0-0" });
    ok(r.status === 206, "index also at <game URL>.esidx");
    await r.body?.cancel();
    r = await get("/emulatorstream/idx/dos/Small.zip.esidx", auth);
    ok(r.status === 404, "nothing to index → 404");
    r = await get("/emulatorstream/idx/dos/x.txt", auth);
    ok(r.status === 404, "non-index under the index path → 404");
    r = await get("/emulatorstream/idx/dos/Big%20Game.zip.esidx");
    ok(r.status === 401, "indexes need the token");

    // Saves (own accounts, not the library token)
    r = await fetch(base + "/saves/save/g1/a.srm", { method: "PUT", headers: { Authorization: "Bearer nobody" }, body: "x" });
    ok(r.status === 401, "save PUT with an unknown token");
    await r.body?.cancel();
    r = await fetch(base + "/saves/save/g1/a.srm", { method: "PUT", headers: { Authorization: "Bearer tok-a" }, body: "data" });
    ok(r.status === 204, "save PUT");
    j = await (await get("/saves/save/g1/", { Authorization: "Bearer tok-a" })).json();
    ok(j.files.length === 1 && j.files[0].path === "a.srm", "save listing");
    ok(fs.readFileSync(path.join(saves, "alice", "save", "g1", "a.srm"), "utf8") === "data", "save on disk under the account");
    r = await get("/saves/save/g1/", { Authorization: "Bearer lib-token" });
    ok(r.status === 401, "library token is not a save account");
    await r.body?.cancel();

    // RetroAchievements proxy (no network: only the target check)
    r = await get("/ra", { "X-RA-Target": "https://example.com/x" });
    ok(r.status === 403, "RA proxy refuses other hosts");
    await r.body?.cancel();

    r = await get("/nothing/here");
    ok(r.status === 404 || r.status === 200, "unknown path falls to the site");
    await r.body?.cancel();
    ok(lines.some((l) => /^GET \/games\/psx\/Game \(USA\)\.bin 206 10B range=bytes=10-19/.test(l)), "request log line");
} finally {
    await app.close();
}

// Without isolation, tokens or a site
{
    const c2 = loadConfig({ listen: { port: 0 }, player: { dir: player }, library: { dir: lib }, isolation: { enabled: false }, log: "off" }, tmp);
    const a2 = createServer(c2, { log: () => {} });
    const ad = await a2.listen(0, "127.0.0.1");
    const r = await fetch(`http://127.0.0.1:${ad.port}/games/psx/Game%20(USA).bin`, { headers: { Range: "bytes=0-0" } });
    ok(r.status === 206 && !r.headers.get("cross-origin-embedder-policy") && !r.headers.get("access-control-allow-origin"), "isolation off, no CORS, no token");
    await r.body?.cancel();
    const r2 = await fetch(`http://127.0.0.1:${ad.port}/`);
    ok(r2.status === 404, "no site → 404 at /");
    await r2.body?.cancel();
    const r3 = await fetch(`http://127.0.0.1:${ad.port}/games/dos/Big%20Game.zip.esidx`);
    ok(r3.status === 404, "no index folder → <zip>.esidx is a plain (missing) file");
    await r3.body?.cancel();
    await a2.close();
    ok(describe(c2).some((l) => /isolation\s+off/.test(l)), "describe");
}

// ---------- CLI ----------
{
    const cli = (...a) => spawnSync(process.execPath, [path.join(here, "server.mjs"), ...a], { encoding: "utf8", timeout: 60000, env: { ...process.env, EMULATORSTREAM_CONFIG: "" } });
    const good = path.join(tmp, "good.json");
    fs.writeFileSync(good, "\uFEFF" + JSON.stringify({ player: { dir: "player" }, library: { dir: "lib" }, indexes: { dir: "idx2" }, site: { dir: "site2", build: true } }));
    let r = cli("--config", good, "--check");
    ok(r.status === 0 && /config OK/.test(r.stdout) && /library\s+\/games <- /.test(r.stdout) && !fs.existsSync(path.join(tmp, "idx2")), "--check (BOM ok, nothing created)", r.stderr);
    r = cli("--config", good, "--check", "--port", "9999", "--host", "0.0.0.0");
    ok(r.status === 0 && /http:\/\/0\.0\.0\.0:9999\//.test(r.stdout), "--host/--port override");
    r = cli("--config", good, "--port", "x");
    ok(r.status === 2 && /--port/.test(r.stderr), "bad --port");
    fs.writeFileSync(path.join(tmp, "bad.json"), JSON.stringify({ library: { dir: "missing" }, oops: true }));
    r = cli("--config", path.join(tmp, "bad.json"));
    ok(r.status === 2 && /config problems/.test(r.stderr) && /oops/.test(r.stderr) && /library folder not found/.test(r.stderr), "bad config → exit 2 with the list");
    fs.writeFileSync(path.join(tmp, "notjson.json"), "{ nope");
    r = cli("--config", path.join(tmp, "notjson.json"));
    ok(r.status === 2 && /not valid JSON/.test(r.stderr), "not JSON");
    r = cli("--config", path.join(tmp, "none.json"));
    ok(r.status === 2 && /config file not found/.test(r.stderr), "missing config file");
    r = cli("--help");
    ok(r.status === 0 && /usage/.test(r.stdout), "--help");
    r = cli("frobnicate");
    ok(r.status === 2, "unknown command");
    r = cli("build-site", "--config", good);
    ok(r.status === 0 && /3 games/.test(r.stdout) && fs.existsSync(path.join(tmp, "site2", "library.json")), "build-site", r.stdout + r.stderr);
    fs.writeFileSync(path.join(tmp, "nosite.json"), JSON.stringify({ player: { dir: "player" }, library: { dir: "lib" } }));
    r = cli("build-site", "--config", path.join(tmp, "nosite.json"));
    ok(r.status === 2 && /site/.test(r.stderr), "build-site without a site section");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
