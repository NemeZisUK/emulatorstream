#!/usr/bin/env node
// Tests for the auto-indexer (indexer.mjs via dev-server.mjs --index-dir/--auto-index) and seekindex.mjs build-all.
// Builds its own zips in a temp dir. Usage: node tools/emulatorstream/test-indexer.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyIndex, readIndex, buildAll, indexState } from "./seekindex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-indexer-"));
const games = path.join(tmp, "games"), idx = path.join(tmp, "idx");
let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
        const data = e.method === 8 ? zlib.deflateRawSync(e.data) : e.data;
        const crc = zlib.crc32(e.data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.method, 8);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.method, 10);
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

const bigData = mixed(24 << 20, 1);
makeZip(path.join(games, "big game.zip"), [{ name: "cd/disc.iso", method: 8, data: bigData }, { name: "GAME.EXE", method: 8, data: mixed(50000, 2) }]);
makeZip(path.join(games, "small.zip"), [{ name: "KEEN.EXE", method: 8, data: mixed(300000, 3) }]);
makeZip(path.join(games, "sub", "two.zip"), [{ name: "disc.bin", method: 8, data: mixed(10 << 20, 4) }]);
fs.writeFileSync(path.join(games, "broken.zip"), Buffer.from("not a zip at all"));

// ---------- build-all ----------
{
    const out = path.join(tmp, "idx-all");
    const c = await buildAll(games, out, { quiet: true });
    ok(c.built === 2 && c.none === 1 && c.failed === 1, "build-all counts", JSON.stringify(c));
    ok(fs.existsSync(path.join(out, "big game.zip.esidx")) && fs.existsSync(path.join(out, "sub", "two.zip.esidx")), "build-all mirrors folders");
    ok(fs.existsSync(path.join(out, "small.zip.esidx.none")), "build-all marks zips with nothing to index");
    ok(readIndex(path.join(out, "big game.zip.esidx")).step === 256 * 1024, "default step 256 KiB");
    const v = verifyIndex(path.join(games, "big game.zip"), path.join(out, "big game.zip.esidx"));
    ok(v.checked > 50 && v.failed === 0, "build-all index verifies", JSON.stringify(v));
    const c2 = await buildAll(games, out, { quiet: true });
    ok(c2.built === 0 && c2.fresh === 2 && c2.none === 1, "build-all skips up-to-date", JSON.stringify(c2));
    const cli = spawnSync(process.execPath, [path.join(here, "seekindex.mjs"), "build-all", games], { encoding: "utf8" });
    ok(cli.status !== 0 && /--out-dir/.test(cli.stderr), "build-all requires --out-dir");
    ok(indexState(path.join(games, "nope.zip"), path.join(out, "nope.zip.esidx")) === "nozip", "indexState nozip");
}

// ---------- dev server ----------
const port = 18700 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}/games/`;
const logLines = [];
const srv = spawn(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port), "--root", tmp, "--games", games, "--index-dir", idx, "--auto-index"], { stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", (d) => logLines.push(...d.toString().split("\n")));
srv.stderr.on("data", (d) => logLines.push(...d.toString().split("\n")));
const get = (rel, method = "GET") => fetch(base + rel.split("/").map(encodeURIComponent).join("/"), { method, headers: { Range: "bytes=0-0" } });

async function waitReady(rel, maxMs = 60000) {
    const seen = [];
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
        const r = await get(rel);
        if (r.status !== 202) { await r.body?.cancel(); return { res: r, seen }; }
        seen.push(await r.json());
        await sleep(200);
    }
    return { res: null, seen };
}

try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await sleep(100); } }

    // nothing to index / no zip / broken zip → 404 at once
    let r = await get("small.zip.esidx");
    ok(r.status === 404, "small zip → 404", r.status);
    ok(fs.existsSync(path.join(idx, "small.zip.esidx.none")), "small zip marker written to the index folder");
    ok(!fs.existsSync(path.join(games, "small.zip.esidx.none")), "nothing written to the game folder");
    r = await get("missing.zip.esidx");
    ok(r.status === 404, "missing zip → 404");
    r = await get("broken.zip.esidx");
    ok(r.status === 404, "broken zip → 404");

    // first request: 202 + progress JSON
    r = await get("big game.zip.esidx");
    ok(r.status === 202, "big zip first request → 202", r.status);
    ok(r.headers.get("cache-control") === "no-store" && r.headers.get("access-control-allow-origin") === "*", "202 headers");
    const j = await r.json();
    ok(j.emulatorstream === "indexing" && j.total === bigData.length && j.retryMs > 0, "202 body", JSON.stringify(j));
    // a second zip queued behind the first reports its place
    r = await get("sub/two.zip.esidx");
    const j2 = r.status === 202 ? await r.json() : null;
    ok(j2 && j2.queued >= 1, "second build is queued", JSON.stringify(j2));
    const h = await get("big game.zip.esidx", "HEAD");
    ok(h.status === 202 || h.status === 206, "HEAD while building", h.status);

    const w = await waitReady("big game.zip.esidx");
    ok(w.res && w.res.status === 206, "big zip index ready → 206", w.res?.status);
    const total = Number((w.res?.headers.get("content-range") || "").split("/")[1]);
    const built = path.join(idx, "big game.zip.esidx");
    ok(fs.existsSync(built) && total === fs.statSync(built).size, "index served from the index folder");
    ok(w.seen.every((s) => s.done <= s.total), "progress never above total");
    ok(!fs.existsSync(path.join(games, "big game.zip.esidx")), "no index written next to the zip");
    const v = verifyIndex(path.join(games, "big game.zip"), built);
    ok(v.failed === 0 && v.checked > 50, "auto-built index verifies", JSON.stringify(v));
    const w2 = await waitReady("sub/two.zip.esidx");
    ok(w2.res && w2.res.status === 206 && fs.existsSync(path.join(idx, "sub", "two.zip.esidx")), "queued build finishes in its sub folder");

    // ready → straight 206, full GET works
    r = await fetch(base + "big%20game.zip.esidx");
    const body = Buffer.from(await r.arrayBuffer());
    ok(r.status === 200 && body.equals(fs.readFileSync(built)), "full GET of the index");

    // changed zip → old index no longer served, rebuilt
    await sleep(50);
    makeZip(path.join(games, "big game.zip"), [{ name: "cd/disc.iso", method: 8, data: mixed(20 << 20, 9) }]);
    r = await get("big game.zip.esidx");
    ok(r.status === 202, "changed zip → rebuild (202)", r.status);
    await r.body?.cancel();
    const w3 = await waitReady("big game.zip.esidx");
    ok(w3.res && w3.res.status === 206 && verifyIndex(path.join(games, "big game.zip"), built).failed === 0, "rebuilt index matches the new zip");

    // an index next to the zip wins
    fs.copyFileSync(built, path.join(games, "big game.zip.esidx"));
    fs.utimesSync(built, new Date(0), new Date(0));
    r = await get("big game.zip.esidx");
    ok(r.status === 206, "index next to the zip is served", r.status);
    await r.body?.cancel();
    fs.rmSync(path.join(games, "big game.zip.esidx"));

    ok(logLines.some((l) => /\[indexer\] built big game\.zip/.test(l)), "server logs the build");
} finally {
    srv.kill();
}

// ---------- 7z, RAR5 and split archives (made with the local 7-Zip / WinRAR, skipped when missing) ----------
{
    const sevenZip = ["C:\\Program Files\\7-Zip\\7z.exe", "/usr/bin/7z", "/usr/bin/7zz"].find((p) => fs.existsSync(p));
    const rar = ["C:\\Program Files\\WinRAR\\Rar.exe", "/usr/local/bin/rar", "/usr/bin/rar"].find((p) => fs.existsSync(p));
    const ag = path.join(tmp, "agames"), src = path.join(tmp, "asrc");
    fs.mkdirSync(path.join(ag, "sub"), { recursive: true });
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "disc.bin"), mixed(12 << 20, 7));
    fs.writeFileSync(path.join(src, "tiny.txt"), "hello");
    const made = [];
    if (sevenZip) {
        spawnSync(sevenZip, ["a", "-t7z", "-bd", "-m0=lzma2", "-mx1", path.join(ag, "game.7z"), "disc.bin", "tiny.txt"], { cwd: src, stdio: "ignore" });
        spawnSync(sevenZip, ["a", "-t7z", "-bd", "-m0=lzma2", "-mx1", path.join(ag, "small.7z"), "tiny.txt"], { cwd: src, stdio: "ignore" });
        spawnSync(sevenZip, ["a", "-t7z", "-bd", "-m0=lzma2", "-mx1", "-v300k", path.join(ag, "sub", "split.7z"), "disc.bin"], { cwd: src, stdio: "ignore" });
        made.push("game.7z", "small.7z", "sub/split.7z.001");
    }
    if (rar) {
        spawnSync(rar, ["a", "-ma5", "-m1", "-idq", path.join(ag, "game.rar"), "disc.bin", "tiny.txt"], { cwd: src, stdio: "ignore" });
        spawnSync(rar, ["a", "-ma5", "-m1", "-idq", "-v300k", path.join(ag, "vol.rar"), "disc.bin"], { cwd: src, stdio: "ignore" });
        made.push("game.rar", fs.readdirSync(ag).find((n) => /^vol\.part0*1\.rar$/.test(n)));
    }
    if (!made.length) console.log("skip 7z/RAR indexer tests (no 7-Zip or WinRAR)");
    else {
        const { verify7zIndex } = await import("./seekindex7z.mjs");
        const { verifyRarIndex } = await import("./seekindexrar.mjs");
        const verifyAny = (a, i) => (/\.rar$/i.test(a) ? verifyRarIndex(a, i, 4) : verify7zIndex(a, i, 4));
        const out = path.join(tmp, "aidx");
        const c = await buildAll(ag, out, { quiet: true });
        const want = { built: made.filter((m) => m !== "small.7z").length, none: made.includes("small.7z") ? 1 : 0 };
        ok(c.built === want.built && c.none === want.none && c.failed === 0, "build-all 7z/RAR counts", JSON.stringify(c));
        for (const m of made.filter((x) => x !== "small.7z")) {
            const f = path.join(out, ...m.split("/")) + ".esidx";
            ok(fs.existsSync(f), `build-all indexed ${m}`);
            if (fs.existsSync(f)) {
                const v = await verifyAny(path.join(ag, ...m.split("/")), f);
                ok(v.checked > 0 && v.failed === 0, `${m} index verifies`, JSON.stringify(v));
            }
        }
        ok(!fs.readdirSync(out, { recursive: true }).some((n) => /\.(7z\.0*[2-9]|part0*([2-9]|1\d)\.rar)\.esidx/.test(n)), "later parts get no index of their own");
        const c2 = await buildAll(ag, out, { quiet: true });
        ok(c2.built === 0 && c2.fresh === want.built, "build-all 7z/RAR up to date", JSON.stringify(c2));
        // A changed part makes the split index stale
        if (made.includes("sub/split.7z.001")) {
            const p2 = path.join(ag, "sub", "split.7z.002");
            const t = new Date(Date.now() + 5000);
            fs.utimesSync(p2, t, t);
            ok(indexState(path.join(ag, "sub", "split.7z.001"), path.join(out, "sub", "split.7z.001.esidx")) === "missing", "touched part 2 → split index stale");
        }

        // auto-index through the dev server, spacing from --archive-step
        const aport = port + 5, aidx = path.join(tmp, "aidx-srv");
        const asrv = spawn(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(aport), "--root", tmp, "--games", ag, "--index-dir", aidx, "--auto-index", "--archive-step", "512"], { stdio: ["ignore", "pipe", "pipe"] });
        const aget = (rel) => fetch(`http://127.0.0.1:${aport}/games/` + rel.split("/").map(encodeURIComponent).join("/"), { headers: { Range: "bytes=0-0" } });
        try {
            for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${aport}/`); break; } catch { await sleep(100); } }
            for (const m of made) {
                let r = await aget(m + ".esidx");
                const first = r.status;
                await r.body?.cancel();
                const t0 = Date.now();
                while (r.status === 202 && Date.now() - t0 < 120000) { await sleep(200); r = await aget(m + ".esidx"); await r.body?.cancel(); }
                if (m === "small.7z") ok((first === 202 || first === 404) && r.status === 404 && fs.existsSync(path.join(aidx, "small.7z.esidx.none")), "auto-index: small 7z → marker + 404", `${first} ${r.status}`);
                else {
                    ok(first === 202 && r.status === 206, `auto-index: ${m} 202 → 206`, `${first} ${r.status}`);
                    const f = path.join(aidx, ...m.split("/")) + ".esidx";
                    const step = fs.existsSync(f) ? fs.readFileSync(f).readUInt32LE(24) : 0;
                    ok(step === 512 * 1024, `auto-index: ${m} uses --archive-step`, step);
                }
            }
            const r = await aget("sub/split.7z.002.esidx");
            ok(r.status === 404, "auto-index: no index for part 2", r.status);
            await r.body?.cancel();
            ok(!fs.readdirSync(ag, { recursive: true }).some((n) => /esidx/.test(n)), "auto-index: nothing written to the game folder");
        } finally {
            asrv.kill();
        }
    }
}

// --index-dir inside the game folder is refused
{
    const bad = spawnSync(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port + 1), "--games", games, "--index-dir", path.join(games, "idx"), "--auto-index"], { encoding: "utf8", timeout: 5000 });
    ok(bad.status === 2 && /outside the game folder/.test(bad.stderr), "index folder inside the game folder refused");
    const bad2 = spawnSync(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port + 1), "--games", games, "--auto-index"], { encoding: "utf8", timeout: 5000 });
    ok(bad2.status === 2 && /needs --index-dir/.test(bad2.stderr), "--auto-index needs --index-dir");
}

// ---------- index-server.mjs (indexes only, under a prefix) ----------
{
    const iport = port + 2, idx2 = path.join(tmp, "idx-srv");
    const ibase = `http://127.0.0.1:${iport}/emulatorstream/idx/`;
    const isrv = spawn(process.execPath, [path.join(here, "index-server.mjs"), "--port", String(iport), "--games", games, "--index-dir", idx2], { stdio: ["ignore", "pipe", "pipe"] });
    const iget = (rel, headers = { Range: "bytes=0-0" }, method = "GET") => fetch(ibase + rel.split("/").map(encodeURIComponent).join("/"), { method, headers });
    try {
        for (let i = 0; i < 50; i++) { try { await fetch(ibase); break; } catch { await sleep(100); } }
        let r = await iget("sub/two.zip");
        ok(r.status === 404, "index server: zip itself not served", r.status);
        r = await fetch(`http://127.0.0.1:${iport}/other/sub/two.zip.esidx`);
        ok(r.status === 404, "index server: outside the prefix 404", r.status);
        r = await fetch(ibase + "..%2F..%2Fx.zip.esidx");
        ok(r.status === 404, "index server: no path escape", r.status);
        r = await iget("small.zip.esidx");
        ok(r.status === 404 && r.headers.get("cache-control") === "no-store", "index server: nothing to index 404 + no-store", r.status);
        r = await iget("sub/two.zip.esidx");
        const j = r.status === 202 ? await r.json() : null;
        ok(j && j.emulatorstream === "indexing" && j.total > 0, "index server: 202 + progress", r.status);
        let t0 = Date.now();
        while (Date.now() - t0 < 60000) { r = await iget("sub/two.zip.esidx"); if (r.status !== 202) break; await r.body?.cancel(); await sleep(200); }
        const file = path.join(idx2, "sub", "two.zip.esidx");
        ok(r.status === 206 && r.headers.get("content-range") === `bytes 0-0/${fs.statSync(file).size}`, "index server: ready → 206", r.status);
        await r.body?.cancel();
        const etag = r.headers.get("etag");
        r = await iget("sub/two.zip.esidx", { Range: "bytes=4-11", "If-Range": etag });
        const part = Buffer.from(await r.arrayBuffer());
        ok(r.status === 206 && part.equals(fs.readFileSync(file).subarray(4, 12)), "index server: range + If-Range");
        r = await iget("sub/two.zip.esidx", { Range: "bytes=4-11", "If-Range": '"stale"' });
        ok(r.status === 200 && (await r.arrayBuffer()).byteLength === fs.statSync(file).size, "index server: stale If-Range → whole file");
        r = await iget("sub/two.zip.esidx", {}, "POST");
        ok(r.status === 405, "index server: POST refused", r.status);
        ok(!fs.existsSync(path.join(games, "sub", "two.zip.esidx")), "index server: nothing written to the game folder");
    } finally {
        isrv.kill();
    }
    const bad = spawnSync(process.execPath, [path.join(here, "index-server.mjs"), "--games", games, "--index-dir", path.join(games, "i")], { encoding: "utf8", timeout: 5000 });
    ok(bad.status === 2, "index server: index folder inside games refused");
}

// ---------- index-server.mjs --hints-dir (DOS launch hints) ----------
{
    const hport = port + 3, hints = path.join(tmp, "hints");
    fs.mkdirSync(path.join(hints, "dos"), { recursive: true });
    fs.writeFileSync(path.join(hints, "dos", "Good Game.zip.json"), "\uFEFF" + JSON.stringify({ run: "C:\\GAME\\GAME.EXE", settings: { cpu_year: 1993 } }));
    fs.writeFileSync(path.join(hints, "dos", "partly.zip.json"), JSON.stringify({ run: "C:\\GAME\\GAME.EXE", settings: { bogus: 1 } }));
    fs.writeFileSync(path.join(hints, "dos", "empty.zip.json"), JSON.stringify({ settings: { bogus: 1 } }));
    fs.writeFileSync(path.join(hints, "dos", "broken.zip.json"), "{ run: ");
    fs.writeFileSync(path.join(hints, "dos", "note.txt"), "x");
    const hbase = `http://127.0.0.1:${hport}/emulatorstream/hints/`;
    const out = [];
    const hsrv = spawn(process.execPath, [path.join(here, "index-server.mjs"), "--port", String(hport), "--games", games, "--index-dir", path.join(tmp, "idx-h"), "--hints-dir", hints], { stdio: ["ignore", "pipe", "pipe"] });
    hsrv.stdout.on("data", (d) => out.push(String(d)));
    const hget = (rel, method = "GET") => fetch(hbase + rel.split("/").map(encodeURIComponent).join("/"), { method });
    try {
        for (let i = 0; i < 50; i++) { try { await fetch(hbase); break; } catch { await sleep(100); } }
        let r = await hget("dos/Good Game.zip.json");
        const j = r.status === 200 ? await r.json() : null;
        ok(j && j.run === "C:\\GAME\\GAME.EXE" && r.headers.get("cache-control") === "no-store" && /json/.test(r.headers.get("content-type")), "hints: good hint served (BOM ok)", r.status);
        r = await hget("dos/partly.zip.json");
        ok(r.status === 200, "hints: hint with a bad setting still served", r.status);
        await r.body?.cancel();
        r = await hget("dos/empty.zip.json");
        ok(r.status === 404, "hints: nothing usable → 404", r.status);
        r = await hget("dos/broken.zip.json");
        ok(r.status === 404, "hints: not JSON → 404", r.status);
        r = await hget("dos/note.txt");
        ok(r.status === 404, "hints: only .zip.json", r.status);
        r = await hget("dos/missing.zip.json");
        ok(r.status === 404, "hints: missing → 404", r.status);
        r = await fetch(hbase + "..%2F..%2Fhints%2Fdos%2FGood%20Game.zip.json");
        ok(r.status === 404, "hints: no path escape", r.status);
        r = await hget("dos/Good Game.zip.json", "HEAD");
        ok(r.status === 200 && (await r.arrayBuffer()).byteLength === 0, "hints: HEAD", r.status);
        r = await hget("dos/Good Game.zip.json", "POST");
        ok(r.status === 405, "hints: POST refused", r.status);
        r = await fetch(`http://127.0.0.1:${hport}/emulatorstream/idx/small.zip.esidx`);
        ok(r.status === 404, "hints: index route still answers", r.status);
        const logText = out.join("");
        ok(/partly\.zip\.json: .*bogus/.test(logText) && /broken\.zip\.json: not JSON/.test(logText), "hints: problems logged");
    } finally {
        hsrv.kill();
    }
    const bad = spawnSync(process.execPath, [path.join(here, "index-server.mjs"), "--games", games, "--index-dir", path.join(tmp, "i3"), "--hints-dir", path.join(games, "h")], { encoding: "utf8", timeout: 5000 });
    ok(bad.status === 2, "hints: hints folder inside games refused");
}

// ---------- index-server.mjs --cors ----------
{
    const { request } = await import("node:http");
    const raw = (p, method, headers) => new Promise((resolve, reject) => {
        const rq = request({ host: "127.0.0.1", port: port + 4, path: p, method, headers }, (r) => { r.resume(); r.on("end", () => resolve(r)); });
        rq.on("error", reject);
        rq.end();
    });
    const hints = path.join(tmp, "hints");
    const run = async (corsArg, fn) => {
        const srv = spawn(process.execPath, [path.join(here, "index-server.mjs"), "--port", String(port + 4), "--games", games, "--index-dir", path.join(tmp, "idx-c"), "--hints-dir", hints, ...(corsArg ? ["--cors", corsArg] : [])], { stdio: ["ignore", "pipe", "pipe"] });
        try {
            for (let i = 0; i < 50; i++) { try { await raw("/", "GET", {}); break; } catch { await sleep(100); } }
            await fn();
        } finally {
            srv.kill();
            await sleep(200);
        }
    };
    const hint = "/emulatorstream/hints/dos/Good%20Game.zip.json";
    await run(null, async () => {
        const r = await raw(hint, "GET", { Origin: "https://page.example" });
        ok(r.statusCode === 200 && !r.headers["access-control-allow-origin"], "cors: off by default");
        const o = await raw(hint, "OPTIONS", { Origin: "https://page.example" });
        ok(o.statusCode === 405, "cors: no preflight when off", o.statusCode);
    });
    await run("https://page.example, https://other.example", async () => {
        let r = await raw(hint, "GET", { Origin: "https://page.example" });
        ok(r.headers["access-control-allow-origin"] === "https://page.example" && r.headers["access-control-allow-credentials"] === "true" && /Content-Range/.test(r.headers["access-control-expose-headers"] || ""), "cors: listed origin allowed");
        r = await raw(hint, "GET", { Origin: "https://evil.example" });
        ok(r.statusCode === 200 && !r.headers["access-control-allow-origin"], "cors: other origin gets no CORS");
        const o = await raw("/emulatorstream/idx/dos/x.zip.esidx", "OPTIONS", { Origin: "https://other.example", "Access-Control-Request-Headers": "range" });
        ok(o.statusCode === 204 && /Range/.test(o.headers["access-control-allow-headers"] || ""), "cors: preflight", o.statusCode);
        const e = await raw("/emulatorstream/idx/dos/x.zip.esidx", "OPTIONS", { Origin: "https://evil.example" });
        ok(e.statusCode === 405, "cors: no preflight for other origin", e.statusCode);
    });
    await run("*", async () => {
        const r = await raw(hint, "GET", { Origin: "https://any.example" });
        ok(r.headers["access-control-allow-origin"] === "*" && !r.headers["access-control-allow-credentials"], "cors: * without credentials");
    });
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
