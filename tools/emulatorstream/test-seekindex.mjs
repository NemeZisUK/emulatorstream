#!/usr/bin/env node
// Tests for seekindex.mjs. Builds its own zips (dynamic, stored and fixed-Huffman Deflate blocks) in a temp dir.
// Usage: node tools/emulatorstream/test-seekindex.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { buildIndex, readIndex, verifyIndex, windowOf, inflateStream, addToManifest, MAGIC } from "./seekindex.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-seekindex-"));
let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);

// Deterministic data: text-like runs (dynamic blocks) mixed with noise (stored blocks)
function mixed(n, seed) {
    const b = Buffer.alloc(n);
    let x = seed >>> 0;
    const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0);
    const words = ["the ", "disc ", "stream ", "sector ", "index ", "block ", "\n", "DOS ", "zip "];
    for (let i = 0; i < n;) {
        const kind = (i >> 18) % 3;
        if (kind === 2) { const end = Math.min(n, i + 65536); for (; i < end; i++) b[i] = rnd() & 255; }
        else { const w = words[rnd() % words.length]; for (let k = 0; k < w.length && i < n; k++) b[i++] = w.charCodeAt(k); }
    }
    return b;
}

function makeZip(file, entries) {
    const locals = [], centrals = [];
    let off = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name);
        const data = e.method === 8 ? zlib.deflateRawSync(e.data, e.opts ?? {}) : e.data;
        const crc = zlib.crc32(e.data) >>> 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.method, 8);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.method, 10);
        ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(e.data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, name, data); centrals.push(ch, name);
        e.dataOffset = off + 30 + name.length; e.csize = data.length;
        off += 30 + name.length + data.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    fs.writeFileSync(file, Buffer.concat([...locals, cd, end]));
}

// ---------- inflateStream matches zlib ----------
{
    const samples = [
        ["empty", Buffer.alloc(0), {}],
        ["text", mixed(300000, 1).subarray(0, 200000), {}],
        ["noise", mixed(800000, 2).subarray(524288, 600000), {}],
        ["fixed", mixed(500000, 3), { strategy: zlib.constants.Z_FIXED }],
        ["level0", mixed(200000, 4), { level: 0 }],
        ["rle", Buffer.alloc(100000, 7), { strategy: zlib.constants.Z_RLE }]
    ];
    for (const [name, data, opts] of samples) {
        const comp = zlib.deflateRawSync(data, opts);
        const outs = [];
        const n = inflateStream((pos, buf, len) => comp.copy(buf, 0, pos, pos + len), comp.length, {}, (c) => outs.push(Buffer.from(c)));
        ok(n === data.length && Buffer.concat(outs).equals(data), `inflate ${name}`);
    }
}

// ---------- build + verify ----------
const big = mixed(12 << 20, 5), fixedBig = mixed(9 << 20, 6), small = mixed(100000, 7);
const zipA = path.join(tmp, "a.zip");
const entries = [
    { name: "game/cd/disc.bin", method: 8, data: big },
    { name: "game/cd/disc.cue", method: 8, data: Buffer.from("FILE \"disc.bin\" BINARY\n") },
    { name: "game/fixed.dat", method: 8, data: fixedBig, opts: { strategy: zlib.constants.Z_FIXED } },
    { name: "game/small.dat", method: 8, data: small },
    { name: "game/stored.bin", method: 0, data: mixed(9 << 20, 8) }
];
makeZip(zipA, entries);
const idxA = path.join(tmp, "a.zip.esidx");
const r = buildIndex(zipA, idxA, { stepKiB: 256, quiet: true });
ok(r && fs.existsSync(idxA) && !fs.existsSync(idxA + ".tmp"), "index written");
eq(r.members.map((m) => m.name), ["game/cd/disc.bin", "game/fixed.dat"], "only big Deflate members indexed");
const idx = readIndex(idxA);
ok(idx.bytes.subarray(0, 8).equals(MAGIC), "magic");
eq(idx.zipSize, fs.statSync(zipA).size, "zip size in header");
eq(idx.step, 256 * 1024, "step in header");
eq(idx.members.map((m) => m.dataOffset), [entries[0].dataOffset, entries[2].dataOffset], "member data offsets");
eq(idx.members.map((m) => m.csize), [entries[0].csize, entries[2].csize], "member compressed sizes");
eq(idx.members[0].crc32, (zlib.crc32(big) >>> 0).toString(16).padStart(8, "0"), "member crc");
for (const m of idx.members) {
    // points sit on Deflate block boundaries, so very compressible data gets fewer than size / step
    ok(m.points.length >= 8, `points for ${m.dataOffset}`, `got ${m.points.length}`);
    ok(m.points.every((p, i) => p.out > 0 && p.out < m.size && (!i || p.out - m.points[i - 1].out >= 256 * 1024)), "points sorted and spaced");
    ok(m.points.every((p) => p.clen <= 32768 + 1024 && Math.floor(p.inBit / 8) < m.csize), "points in range");
    ok(m.points.every((p) => p.checkLen === 4096 || p.out + p.checkLen === m.size), "check length");
}
// window blobs: ring order, byte at output position p sits at p & 32767
{
    const m = idx.members[0], p = m.points[3];
    const lin = windowOf(idx, p);
    ok(Buffer.from(lin).equals(big.subarray(p.out - 32768, p.out)), "window = last 32 KiB of output");
    const blob = idx.bytes.subarray(p.blobOfs, p.blobOfs + (p.clen || 32768));
    const ring = p.clen ? zlib.inflateRawSync(blob) : blob;
    ok(ring[(p.out - 1) & 32767] === big[p.out - 1] && ring[(p.out - 32768) & 32767] === big[p.out - 32768], "window ring layout");
    ok(idx.members[0].points.some((q) => q.clen > 0), "compressible windows stored compressed");
}
// restarting at every point reproduces the data (full 64 KiB compare, not just the stored CRC)
{
    let good = 0, total = 0;
    const fd = fs.openSync(zipA, "r");
    for (const [mi, data] of [[0, big], [1, fixedBig]]) {
        const m = idx.members[mi];
        for (const p of m.points) {
            total++;
            const outs = [];
            inflateStream((pos, buf, len) => fs.readSync(fd, buf, 0, len, m.dataOffset + pos), m.csize, { startBit: p.inBit, window: windowOf(idx, p), limit: p.out + 65536 }, (c) => outs.push(Buffer.from(c)));
            const got = Buffer.concat(outs);
            const n = Math.min(65536, m.size - p.out);
            if (got.length >= n && got.subarray(0, n).equals(data.subarray(p.out, p.out + n))) good++;
        }
    }
    fs.closeSync(fd);
    eq(good, total, "restart from every point");
}
eq(verifyIndex(zipA, idxA), { checked: idx.members.reduce((s, m) => s + m.count, 0), failed: 0 }, "verify command");

// ---------- mismatches ----------
{
    const zipB = path.join(tmp, "b.zip");
    fs.writeFileSync(zipB, Buffer.concat([fs.readFileSync(zipA), Buffer.alloc(1)]));
    let msg = "";
    try { verifyIndex(zipB, idxA); } catch (e) { msg = e.message; }
    ok(/different zip/.test(msg), "verify refuses an index for another zip");
    const bad = path.join(tmp, "bad.esidx");
    fs.writeFileSync(bad, Buffer.from("not an index at all, nope"));
    msg = "";
    try { readIndex(bad); } catch (e) { msg = e.message; }
    ok(/magic/.test(msg), "bad magic rejected");
    const zipC = path.join(tmp, "c.zip");
    makeZip(zipC, [{ name: "x.bin", method: 8, data: mixed(1 << 20, 9) }]);
    eq(buildIndex(zipC, path.join(tmp, "c.zip.esidx"), { quiet: true }), null, "no big member, no index");
    ok(!fs.existsSync(path.join(tmp, "c.zip.esidx")), "no file for a zip without big members");
    const r2 = buildIndex(zipC, path.join(tmp, "c.zip.esidx"), { quiet: true, minSizeMiB: 0.5, stepKiB: 128 });
    ok(r2 && r2.members.length === 1 && r2.members[0].points >= 1 && readIndex(path.join(tmp, "c.zip.esidx")).step === 128 * 1024, "--min-size and --step");
}

// ---------- manifest ----------
{
    const mf = path.join(tmp, "game.json");
    fs.writeFileSync(mf, JSON.stringify({ emulatorstream: 1, files: [{ path: "a.zip", size: fs.statSync(zipA).size, stream: true }] }));
    const e = addToManifest(mf, null, idxA, "https://idx.example/a.zip.esidx");
    const m = JSON.parse(fs.readFileSync(mf, "utf8"));
    eq(m.boot, "a.zip", "manifest boot set");
    eq(m.files[1], { path: "a.zip.esidx", size: fs.statSync(idxA).size, role: "support", stream: true, url: "https://idx.example/a.zip.esidx" }, "manifest index entry");
    addToManifest(mf, null, idxA);
    eq(JSON.parse(fs.readFileSync(mf, "utf8")).files.length, 2, "adding twice replaces");
    ok(e.path === "a.zip.esidx", "returned entry");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
