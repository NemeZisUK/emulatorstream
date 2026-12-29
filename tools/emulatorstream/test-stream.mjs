#!/usr/bin/env node
// Tests for data/src/stream.js (manifest loading, probe, whole-file load, auth) against the dev server.
// Usage: node tools/emulatorstream/test-stream.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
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

// ---------- zip directory by Range (no manifest) ----------
// Minimal zip writer: stored/deflate, local extra field differing from the central one, optional zip64 records
function makeZip(entries, { zip64 = false, comment = 0, gap = 0 } = {}) {
    const parts = [], centrals = [];
    let off = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name), data = e.method === 8 ? zlib.deflateRawSync(e.data) : e.data;
        const crc = zlib.crc32(e.data) >>> 0, lx = Buffer.alloc(e.localExtra ?? 0);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(e.method, 8);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.data.length, 22);
        lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(lx.length, 28);
        const z = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
        if (zip64) { z.writeUInt16LE(1, 0); z.writeUInt16LE(24, 2); z.writeBigUInt64LE(BigInt(e.data.length), 4); z.writeBigUInt64LE(BigInt(data.length), 12); z.writeBigUInt64LE(BigInt(off), 20); }
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(45, 4); ch.writeUInt16LE(45, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(e.method, 10);
        ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(zip64 ? 0xffffffff : data.length, 20); ch.writeUInt32LE(zip64 ? 0xffffffff : e.data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(z.length, 30); ch.writeUInt32LE(zip64 ? 0xffffffff : off, 42);
        const pad = Buffer.alloc(gap);
        parts.push(lh, name, lx, data, pad); centrals.push(ch, name, z);
        off += 30 + name.length + lx.length + data.length + gap;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8); end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
    end.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12); end.writeUInt32LE(zip64 ? 0xffffffff : off, 16); end.writeUInt16LE(comment, 20);
    const tailParts = [cd];
    if (zip64) {
        const r = Buffer.alloc(56), l = Buffer.alloc(20);
        r.writeUInt32LE(0x06064b50, 0); r.writeBigUInt64LE(44n, 4); r.writeUInt16LE(45, 12); r.writeUInt16LE(45, 14);
        r.writeBigUInt64LE(BigInt(entries.length), 24); r.writeBigUInt64LE(BigInt(entries.length), 32);
        r.writeBigUInt64LE(BigInt(cd.length), 40); r.writeBigUInt64LE(BigInt(off), 48);
        l.writeUInt32LE(0x07064b50, 0); l.writeBigUInt64LE(BigInt(off + cd.length), 8); l.writeUInt32LE(1, 16);
        tailParts.push(r, l);
    }
    return Buffer.concat([...parts, ...tailParts, end, Buffer.alloc(comment, 0x41)]);
}
const zipFile = (name, buf) => { const p = mk("z/" + name, buf); return { p, file: { path: name, size: buf.length } }; };
const cdEntries = [
    { name: "Game.cue", method: 8, data: Buffer.from('FILE "Game.iso" BINARY\n  TRACK 01 MODE1/2048\n') },
    { name: "Game.iso", method: 8, data: bytes(9 * 1024 * 1024, 4), localExtra: 9 },
    { name: "Track 02.wav", method: 0, data: bytes(300000, 5), localExtra: 28 },
    { name: "DIR/", method: 0, data: Buffer.alloc(0) },
    { name: "Ünïcode.txt", method: 8, data: Buffer.from("x") }
];
const zips = {
    plain: zipFile("Game.zip", makeZip(cdEntries)),
    zip64: zipFile("Game64.zip", makeZip(cdEntries, { zip64: true })),
    comment: zipFile("Comment.zip", makeZip(cdEntries, { comment: 40000 })),
    big: zipFile("Big.zip", makeZip(cdEntries.map((e) => (e.name === "Game.iso" ? { ...e, method: 0 } : e)))),
    many: zipFile("Many.zip", makeZip(Array.from({ length: 200 }, (_, i) => ({ name: "f" + i + ".bin", method: i % 2 ? 8 : 0, data: bytes(3000 + i, i) })))),
    spread: zipFile("Spread.zip", makeZip(Array.from({ length: 5 }, (_, i) => ({ name: "t" + i + ".bin", method: 0, data: bytes(1000, i) })), { gap: 400 * 1024 })),
    cart: zipFile("Cart.zip", makeZip([{ name: "Game.z64", method: 0, data: bytes(9 * 1024 * 1024, 9) }])),
    notzip: zipFile("NotZip.zip", bytes(9 * 1024 * 1024, 11))
};
if (process.platform === "win32") {
    // A zip written by a real tool (PowerShell Compress-Archive, .NET ZipArchive)
    const src = path.join(tmp, "ps-src");
    fs.mkdirSync(path.join(src, "SUB"), { recursive: true });
    fs.writeFileSync(path.join(src, "a.bin"), bytes(200000, 21));
    fs.writeFileSync(path.join(src, "SUB", "b.txt"), "hello ".repeat(5000));
    const out = path.join(tmp, "z", "PS.zip");
    spawnSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${src}\\*' -DestinationPath '${out}'`]);
    if (fs.existsSync(out)) zips.ps = { p: out, file: { path: "PS.zip", size: fs.statSync(out).size } };
}
const { zipIndex } = await import("./manifest.mjs");
await withServer(8794, [], async (gbase) => {
    const base = gbase.replace(/g\/$/, "z/");
    const idx = async (z) => { const s = await EJS_Stream.open({ emulatorstream: 1, base, files: [z.file] }); return s.readZipIndex(s.files[0]); };
    for (const k of ["plain", "zip64", "comment", "many", "spread", "ps"]) {
        if (!zips[k]) continue;
        const got = await idx(zips[k]);
        eq(got && got.entries, zipIndex(zips[k].p).entries, `zip directory by Range = manifest tool (${k})`);
    }
    eq((await idx(zips.plain)).requests, 3, "plain zip (350 KiB): tail + 2 local header groups");
    eq((await idx(zips.many)).requests, 3, "200 small members (350 KiB): local headers in 2 requests");
    eq((await idx(zips.spread)).requests, 6, "headers 400 KiB apart: one request each");
    eq(await idx(zips.notzip), null, "not a zip → null");
    {
        const raw = fs.readFileSync(zips.plain.p);
        const enc = Buffer.from(raw); enc.writeUInt16LE(0x801, enc.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 8);
        const ze = zipFile("Enc.zip", enc);
        eq(await idx(ze), null, "encrypted member → null");
        const broken = Buffer.from(raw); broken.writeUInt32LE(0, 0);
        const zb = zipFile("Broken.zip", broken);
        eq(await idx(zb), null, "local header missing → null");
    }
    {
        // File replaced between the size probe and the directory read: If-Range → 200 → changed
        const s = await EJS_Stream.open({ emulatorstream: 1, base, files: [{ ...zips.plain.file, etag: '"stale"' }] });
        eq(await kindOf(() => s.readZipIndex(s.files[0])), "changed", "If-Range mismatch → changed");
    }
    // fromUrl: zip index attached for a big zip, members' data matches
    eq(await EJS_Stream.fromUrl(base + "Game.zip", null, false, { zipIndex: true }), null, "fromUrl: zip under 8 MiB → null (load whole)");
    const s = await EJS_Stream.fromUrl(base + "Big.zip", null, false, { zipIndex: true });
    ok(s && s.files[0].stream && s.files[0].zip && s.files[0].zip.entries.length === 4, "fromUrl + zipIndex: streamed file with 4 members");
    ok(s && /^"/.test(s.files[0].etag || ""), "fromUrl keeps the strong ETag");
    if (s) {
        const raw = fs.readFileSync(zips.big.p);
        const iso = s.files[0].zip.entries.find((e) => e.name === "Game.iso");
        ok(raw.subarray(iso.dataOffset, iso.dataOffset + iso.csize).equals(cdEntries[1].data), "fromUrl: stored iso bytes at dataOffset");
        const cueE = s.files[0].zip.entries.find((e) => e.name === "Game.cue");
        ok(zlib.inflateRawSync(raw.subarray(cueE.dataOffset, cueE.dataOffset + cueE.csize)).equals(cdEntries[0].data), "fromUrl: cue member inflates");
    }
    eq(await EJS_Stream.fromUrl(base + "NotZip.zip", null, false, { zipIndex: true }), null, "fromUrl: not a zip → null (load whole)");
    const c = await EJS_Stream.fromUrl(base + "Cart.zip", null, false, { zipIndex: true });
    eq(c && c.files[0].zip.entries.map((e) => e.name), ["Game.z64"], "fromUrl: cartridge zip directory");
    const nz = await EJS_Stream.fromUrl(base + "Big.zip", null, false);
    eq(nz && nz.files[0].zip, null, "fromUrl without zipIndex: no directory read");
    // 7z / RAR5 by URL: stored and LZMA/LZMA2 members → members mode, other coders → null (load whole) with the index in result
    const sevenZip = ["C:\\Program Files\\7-Zip\\7z.exe", "/usr/bin/7z"].find((p) => fs.existsSync(p));
    const rar = ["C:\\Program Files\\WinRAR\\Rar.exe", "/usr/local/bin/rar"].find((p) => fs.existsSync(p));
    const arcSrc = path.join(tmp, "arc-src");
    fs.mkdirSync(arcSrc, { recursive: true });
    fs.writeFileSync(path.join(arcSrc, "Game.iso"), bytes(9 * 1024 * 1024, 31));
    fs.writeFileSync(path.join(arcSrc, "Game.cue"), cue);
    const zdir = path.join(tmp, "z");
    const make = (exe, args) => spawnSync(exe, args, { cwd: arcSrc, stdio: "ignore" }).status === 0;
    const noiseSrc = path.join(tmp, "noise-src");
    fs.mkdirSync(noiseSrc, { recursive: true });
    fs.writeFileSync(path.join(noiseSrc, "Game.iso"), crypto.randomBytes(9 * 1024 * 1024));
    fs.writeFileSync(path.join(noiseSrc, "Game.cue"), cue);
    const packedOk = sevenZip && spawnSync(sevenZip, ["a", "-t7z", "-mx1", path.join(zdir, "Packed.7z"), "."], { cwd: noiseSrc, stdio: "ignore" }).status === 0;
    if (sevenZip && packedOk && make(sevenZip, ["a", "-t7z", "-m0=Copy", "-mf=off", path.join(zdir, "Stored.7z"), "."])) {
        const st = await EJS_Stream.fromUrl(base + "Stored.7z", null, false, { zipIndex: true });
        ok(st && st.files[0].zip && st.files[0].zip.kind === "7z" && st.files[0].zip.entries.every((e) => e.method === 0), "fromUrl: stored 7z → member index");
        if (st) {
            const raw = fs.readFileSync(path.join(zdir, "Stored.7z"));
            const iso = st.files[0].zip.entries.find((e) => e.name === "Game.iso");
            ok(raw.subarray(iso.dataOffset, iso.dataOffset + iso.csize).equals(fs.readFileSync(path.join(arcSrc, "Game.iso"))), "fromUrl: stored 7z iso bytes at dataOffset");
        }
        const pk = await EJS_Stream.fromUrl(base + "Packed.7z", null, false, { zipIndex: true });
        ok(pk && pk.files[0].zip && pk.files[0].zip.kind === "7z" && pk.files[0].zip.entries.every((e) => e.method === "lzma2"), "fromUrl: LZMA2 7z → member index (player decodes it)");
        ok(pk && pk.files[0].zip.headerCrc === fs.readFileSync(path.join(zdir, "Packed.7z")).readUInt32LE(28), "fromUrl: 7z end header CRC kept");
        if (spawnSync(sevenZip, ["a", "-t7z", "-m0=PPMd", path.join(zdir, "Ppmd.7z"), "."], { cwd: noiseSrc, stdio: "ignore" }).status === 0) {
            const result = {};
            eq(await EJS_Stream.fromUrl(base + "Ppmd.7z", null, false, { zipIndex: true, result }), null, "fromUrl: PPMd 7z → null (load whole)");
            ok(result.archive && result.archive.kind === "7z" && result.archive.entries.length === 2, "fromUrl: PPMd 7z index kept in result");
        }
    } else {
        console.log("SKIP 7z fromUrl cases (7-Zip not found)");
    }
    if (rar && make(rar, ["a", "-idq", "-ma5", "-m0", path.join(zdir, "Stored.rar"), "*"])) {
        const sr = await EJS_Stream.fromUrl(base + "Stored.rar", null, false, { zipIndex: true });
        ok(sr && sr.files[0].zip && sr.files[0].zip.kind === "rar5" && sr.files[0].zip.entries.length === 2 && sr.files[0].zip.entries.every((e) => e.method === 0), "fromUrl: stored RAR5 → member index");
    } else {
        console.log("SKIP RAR fromUrl cases (rar not found)");
    }
});
await withServer(8795, ["--no-range"], async (gbase) => {
    eq(await EJS_Stream.fromUrl(gbase.replace(/g\/$/, "z/") + "Big.zip", null, false, { zipIndex: true }), null, "no-range server → null (load whole)");
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
