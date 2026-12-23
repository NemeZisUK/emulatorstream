#!/usr/bin/env node
// Tests for data/src/stream.js (manifest loading, probe, whole-file load, auth) against the dev server.
// Usage: node tools/emulatorstream/test-stream.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-stream-"));
globalThis.document = { baseURI: "http://127.0.0.1/" };
const { EJS_Stream, parseContentRange } = await import("../../data/src/stream.js");

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const mk = (rel, data) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
const bytes = (n, seed) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed + (i >> 9)) & 255; return b; };
const kindOf = async (fn) => { try { await fn(); return "no error"; } catch (e) { return e.kind || e.message; } };

// ---------- fixtures ----------
const big = bytes(1024 * 1024 + 123, 1), small = bytes(5000, 2);
const cue = 'FILE "Game (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n';
mk("g/Game (Track 1).bin", big);
mk("g/Game.cue", cue);
mk("g/small.bin", small);
mk("g/empty.bin", "");
const bigPath = path.join(tmp, "g/Game (Track 1).bin");
const files = [
    { path: "Game.cue", size: cue.length },
    { path: "Game (Track 1).bin", size: big.length }
];
mk("g/manifest.json", JSON.stringify({ emulatorstream: 1, title: "Game", system: "psx", boot: "Game.cue", files }));

async function withServer(port, extra, fn) {
    const p = spawn(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port), "--root", tmp, "--games", tmp, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { p.stdout.once("data", res); p.once("exit", (c) => rej(new Error(`dev server exited ${c}`))); });
    try { return await fn(`http://127.0.0.1:${port}/games/g/`); } finally { p.kill(); }
}
const open = (base, extra = {}, auth) => EJS_Stream.open({ emulatorstream: 1, base, boot: "Game.cue", files, ...extra }, auth);

// ---------- pure checks ----------
eq(parseContentRange("bytes 0-9/100"), { start: 0, end: 9, total: 100 }, "content-range parse");
eq(parseContentRange("bytes 0-9/*"), { start: 0, end: 9, total: null }, "content-range unknown total");
eq(parseContentRange(null), null, "content-range missing");

{
    const s = await open("http://h/x/");
    eq(s.files[1].url, "http://h/x/Game%20(Track%201).bin", "url from base + encoded path");
    eq(s.files.map((f) => f.stream), [false, false], "stream default by size (< 8 MiB = whole)");
    eq(s.bootUrl(), "http://h/x/Game.cue", "boot url");
}
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 2, files })), "version", "newer major refused");
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 1, files: [{ path: "../x", size: 1 }] })), "manifest", ".. path refused");
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 1, files: [{ path: "/x", size: 1 }] })), "manifest", "absolute path refused");
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 1, files })), "manifest", "boot required with 2 files");
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 1, boot: "nope.cue", files })), "manifest", "boot must be listed");
eq(await kindOf(() => EJS_Stream.open({ emulatorstream: 1, files: [{ path: "a.bin" }] })), "manifest", "size required");
{
    const s = await EJS_Stream.open({ emulatorstream: 1, files: [{ path: "a.chd", size: 9 }] });
    eq(s.boot, "a.chd", "single file = boot");
    const g = await EJS_Stream.open({ emulatorstream: 1, boot: "Set.m3u", generated: { "Set.m3u": "a.chd\n" }, files: [{ path: "a.chd", size: 9 }] });
    eq(g.boot, "Set.m3u", "boot may be a generated file");
    const b = await EJS_Stream.open({ emulatorstream: 1, blockSize: 65536, files: [{ path: "a.chd", size: 9 }] });
    eq(b.blockSize, 65536, "blockSize hint");
    const b2 = await EJS_Stream.open({ emulatorstream: 1, blockSize: 1000, files: [{ path: "a.chd", size: 9 }] });
    eq(b2.blockSize, 262144, "bad blockSize ignored");
}

// ---------- normal server (Range) ----------
await withServer(8791, [], async (base) => {
    const s = await EJS_Stream.open(base + "manifest.json");
    eq([s.title, s.system, s.boot], ["Game", "psx", "Game.cue"], "manifest by URL");
    eq(s.files[1].url, base + "Game%20(Track%201).bin", "default base = manifest folder");

    const p = await s.probe(s.files[1]);
    eq([p.rangeOk, p.size, !!p.etag], [true, big.length, true], "probe 206 + size + etag");
    await p.response.body.cancel();

    let counted = 0;
    const r = await s.loadWhole(s.files[1], (n) => { counted += n; });
    ok(same(r.bytes, big), "big file bytes match (probe + rest)");
    eq([r.rangeOk, counted], [true, big.length], "range mode + progress bytes");
    const c = await s.loadWhole(s.files[0]);
    ok(same(c.bytes, Buffer.from(cue)), "small file (< 1 block) matches");

    const m = await open(base, { files: [{ path: "small.bin", size: small.length }], boot: "small.bin" });
    ok(same((await m.loadWhole(m.files[0])).bytes, small), "5000-byte file");

    eq(await kindOf(async () => { const x = await open(base, { files: [{ path: "missing.bin", size: 5 }], boot: "missing.bin" }); await x.loadWhole(x.files[0]); }), "notFound", "404 → notFound");
    eq(await kindOf(async () => { const x = await open(base, { files: [{ path: "small.bin", size: 4999 }], boot: "small.bin" }); await x.loadWhole(x.files[0]); }), "changed", "size mismatch → changed");
    eq(await kindOf(async () => { const x = await open(base, { files: [{ path: "small.bin", size: small.length, etag: '"nope"' }], boot: "small.bin" }); await x.loadWhole(x.files[0]); }), "changed", "etag mismatch → changed");
    eq(await kindOf(async () => { const x = await open(base, { files: [{ path: "empty.bin", size: 1 }], boot: "empty.bin" }); await x.probe(x.files[0]); }), "empty", "416 → empty");
    {
        const x = await open(base, { files: [{ path: "empty.bin", size: 0 }], boot: "empty.bin" });
        eq((await x.loadWhole(x.files[0])).bytes.length, 0, "0-byte file needs no request");
    }

    // File changes between the probe and the rest: If-Range mismatch → 200 → changed
    const x = await EJS_Stream.open(base + "manifest.json");
    const realProbe = x.probe.bind(x);
    x.probe = async (f) => { const pr = await realProbe(f); const t = new Date(Date.now() + 60000); fs.utimesSync(bigPath, t, t); return pr; };
    eq(await kindOf(() => x.loadWhole(x.files[1])), "changed", "file changed mid-load (If-Range) → changed");
});

// ---------- server without Range ----------
await withServer(8792, ["--no-range"], async (base) => {
    const s = await EJS_Stream.open(base + "manifest.json");
    const p = await s.probe(s.files[1]);
    eq([p.rangeOk, p.size], [false, big.length], "no-range probe → 200, size from Content-Length");
    await p.response.body.cancel();
    const r = await s.loadWhole(s.files[1]);
    ok(same(r.bytes, big), "no-range: whole body from the probe matches");
    eq(r.rangeOk, false, "no-range flagged");
});

// ---------- bearer auth ----------
await withServer(8793, ["--token", "good"], async (base) => {
    eq(await kindOf(() => EJS_Stream.open(base + "manifest.json")), "auth", "no token → auth");
    eq(await kindOf(() => EJS_Stream.open(base + "manifest.json", { type: "bearer", token: "bad" })), "auth", "bad token, no getToken → auth");
    const s = await EJS_Stream.open(base + "manifest.json", { type: "bearer", token: "good" });
    ok(same((await s.loadWhole(s.files[1])).bytes, big), "static token loads");
    let calls = 0;
    const r = await EJS_Stream.open(base + "manifest.json", { type: "bearer", token: "old", getToken: async () => { calls++; return "good"; } });
    ok(same((await r.loadWhole(r.files[1])).bytes, big), "401 → getToken refresh → loads");
    eq(calls, 1, "getToken called once");
    // Manifest given as an object, token expires before the first file request
    let n = 0;
    const o = await open(base, {}, { type: "bearer", token: "old", getToken: async () => { n++; return "good"; } });
    ok(same((await o.loadWhole(o.files[0])).bytes, Buffer.from(cue)), "file 401 → refresh → loads");
    eq(n, 1, "file refresh: getToken once");
    const g = await open(base, {}, { type: "bearer", getToken: async () => "good" });
    ok(same((await g.loadWhole(g.files[0])).bytes, Buffer.from(cue)), "getToken only (no static token)");
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
