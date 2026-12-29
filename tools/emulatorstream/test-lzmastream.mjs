#!/usr/bin/env node
// Tests for the restartable LZMA/LZMA2 decoder, the 7z seek index v2 builder/verify and the player's 7z folder reader.
// Archives are made with the local 7-Zip (skipped when it isn't installed).
// node tools/emulatorstream/test-lzmastream.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

globalThis.document = { baseURI: "http://127.0.0.1/" };
const { LzmaStream, KIND_LZMA, KIND_LZMA2, lzma2DictSize } = await import("../../data/src/lzmastream.js");
const { encodeBlockList, parseBlockList, encodePoolBlock, parsePoolBlock, historyFromBlocks } = await import("../../data/src/seekindex2.js");
const { decodeFolderWhole, canDecodeWhole } = await import("../../data/src/archive7z.js");
const { bcjX86Decode } = await import("../../data/src/bcj.js");
const { EJS_BlockCache, EJS_SeekIndex2, EJS_LzmaFolder, EJS_FolderMemberFile } = await import("../../data/src/streamfs.js");
const { read7zFile, build7zIndex, verify7zIndex, info7z } = await import("./seekindex7z.mjs");

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);

// ---------- layout helpers ----------
eq(parseBlockList(encodeBlockList([3, 4, 9, 200000])), [3, 4, 9, 200000], "block list round trip");
eq(parseBlockList(encodeBlockList([])), [], "empty block list");
{
    const runs = [{ at: 5000000, len: 3 }, { at: 100, len: 2 }, { at: 102, len: 4 }];
    const data = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const back = parsePoolBlock(encodePoolBlock(runs, data));
    eq(back.map((r) => [r.at, r.len, [...r.bytes]]), [[5000000, 3, [1, 2, 3]], [100, 2, [4, 5]], [102, 4, [6, 7, 8, 9]]], "pool block round trip (gaps both ways)");
    const h = historyFromBlocks([back], 104, 4);
    eq(h.map(([a, b]) => [a, [...b]]), [[100, [4, 5]], [102, [6, 7]]], "history clipped to the ring window before the checkpoint");
}
eq(lzma2DictSize(40), 0xFFFFFFFF, "LZMA2 dict 40");
eq(lzma2DictSize(18), 2 * 2 ** 20, "LZMA2 dict 18 = 2 MiB");
eq(lzma2DictSize(19), 3 * 2 ** 20, "LZMA2 dict 19 = 3 MiB");

// ---------- archives ----------
const sevenZip = ["C:\\Program Files\\7-Zip\\7z.exe", "/usr/bin/7z", "/usr/bin/7zz"].find((p) => fs.existsSync(p));
if (!sevenZip) {
    console.log("SKIP archive tests (7-Zip not found)");
    console.log(`${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-lzmastream-"));
const src = path.join(tmp, "src");
fs.mkdirSync(src);
// Compressible but not trivial: text-like records, repeats from far back, and a random tail
const rnd = (n, seed) => { const b = Buffer.alloc(n); let x = seed >>> 0; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const words = "track sector frame audio video level sprite palette music voice index header block".split(" ");
let text = "";
for (let i = 0; text.length < 3 << 20; i++) text += words[(i * 7) % words.length] + " " + (i % 977) + (i % 13 ? " " : "\n");
const base = Buffer.from(text);
const big = Buffer.concat([base, rnd(1 << 20, 7), base.subarray(100000, 1600000), rnd(300000, 9), base.subarray(0, 900000)]);
fs.writeFileSync(path.join(src, "game.bin"), big);
fs.writeFileSync(path.join(src, "game.cue"), "FILE \"game.bin\" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n");
fs.writeFileSync(path.join(src, "readme.txt"), base.subarray(0, 20000));
const files = { "game.bin": big, "game.cue": fs.readFileSync(path.join(src, "game.cue")), "readme.txt": fs.readFileSync(path.join(src, "readme.txt")) };
const make = (name, args) => {
    const out = path.join(tmp, name);
    const r = spawnSync(sevenZip, ["a", "-t7z", "-bd", ...args, out, "game.cue", "game.bin", "readme.txt"], { cwd: src, stdio: "ignore" });
    return r.status === 0 ? out : null;
};
const archives = {
    lzma2: make("l2.7z", ["-m0=lzma2:d=1m", "-mx5", "-ms=on", "-mmt=1"]),
    lzma: make("l1.7z", ["-m0=lzma:d=1m", "-mx5", "-ms=on", "-mmt=1"]),
    lzma2mt: make("l2mt.7z", ["-m0=lzma2:d=256k:c=512k", "-mx5", "-ms=on", "-mmt=4"]),
    small: make("small.7z", ["-m0=lzma2:d=64k", "-mx3", "-ms=on", "-mmt=1"])
};
for (const [k, v] of Object.entries(archives)) ok(!!v, "7-Zip made " + k);

// Straight decode of a folder with LzmaStream (ring smaller than the output for the 64 KiB dictionary)
async function straight(file) {
    const idx = await read7zFile(file);
    const f = idx.folders[0];
    const kind = f.coders[0].method === "lzma" ? KIND_LZMA : KIND_LZMA2;
    const props = Uint8Array.from(f.coders[0].props.match(/../g).map((x) => parseInt(x, 16)));
    const d = new LzmaStream(kind, props, f.unpackSize);
    const raw = fs.readFileSync(file);
    d.setInput(raw.subarray(f.packOffset, f.packOffset + f.packSizes[0]), 0);
    const out = Buffer.alloc(f.unpackSize);
    let at = 0;
    while (d.total < f.unpackSize) {
        d.decodeTo(Math.min(f.unpackSize, d.total + Math.floor(d.rs / 2)));
        d.copyOut(at, d.total, out, at);
        at = d.total;
    }
    return { idx, out, ring: d.rs };
}
for (const k of ["lzma2", "lzma", "small"]) {
    if (!archives[k]) continue;
    const { idx, out, ring } = await straight(archives[k]);
    const expect = Buffer.concat(idx.entries.filter((e) => e.folder === 0).sort((a, b) => a.folderOffset - b.folderOffset).map((e) => files[e.name]));
    ok(out.equals(expect), k + ": straight ring decode = original files");
    if (k === "small") ok(ring < out.length, "small: ring (" + ring + ") smaller than the output (wraps)");
}

// ---------- index build + verify ----------
const idxDir = path.join(tmp, "idx");
fs.mkdirSync(idxDir);
const built = {};
for (const k of ["lzma2", "lzma", "lzma2mt"]) {
    const a = archives[k];
    if (!a) continue;
    const out = path.join(idxDir, path.basename(a) + ".esidx");
    const r = await build7zIndex(a, out, { stepKiB: 128, minSizeMiB: 1, quiet: true });
    ok(r && r.members.length >= 1 && r.members.every((m) => m.points > 10), k + ": index built with checkpoints", JSON.stringify(r && r.members));
    const v = await verify7zIndex(a, out, 1);
    ok(v.checked > 10 && v.failed === 0, k + ": every checkpoint restarts and reaches the next exactly", JSON.stringify(v));
    built[k] = out;
}
if (built.lzma2) {
    const info = info7z(built.lzma2);
    eq([info.version, info.kind, info.step, info.streams[0].method], [2, "7z", 128 * 1024, "lzma2"], "info: version, kind, step, method");
}
// Not indexed: no folder over the minimum size
if (archives.small) eq(await build7zIndex(archives.small, path.join(idxDir, "none.esidx"), { minSizeMiB: 64, quiet: true }), null, "no folder ≥ min size → null");
// Damaged index: a flipped byte in a pool block or state makes verify fail, not crash
if (built.lzma2) {
    const bad = path.join(idxDir, "bad.esidx");
    const b = fs.readFileSync(built.lzma2);
    for (let i = b.length - 2000; i < b.length - 1000; i += 37) b[i] ^= 0x55;
    fs.writeFileSync(bad, b);
    let v;
    try { v = await verify7zIndex(archives.lzma2, bad, 1, { quiet: true }); } catch (e) { v = { error: e.message }; }
    ok(v.error || v.failed > 0, "damaged pool → verify reports failures", JSON.stringify(v));
}

// ---------- player: EJS_LzmaFolder through EJS_SeekIndex2 ----------
const memFile = (buf) => ({ size: buf.length, error: null, reads: 0, read(pos, out, len) { this.reads++; const n = Math.min(len, buf.length - pos); out.set(buf.subarray(pos, pos + n)); return n; } });
for (const k of ["lzma2", "lzma", "lzma2mt"]) {
    if (!built[k]) continue;
    const arcBuf = fs.readFileSync(archives[k]);
    const arc = await read7zFile(archives[k]);
    const isf = memFile(fs.readFileSync(built[k]));
    const index = EJS_SeekIndex2.load(isf, arcBuf.length, arc.headerCrc);
    ok(!!index, k + ": player loads the v2 index");
    ok(EJS_SeekIndex2.load(isf, arcBuf.length + 1, arc.headerCrc) === null, k + ": index for another size rejected");
    ok(EJS_SeekIndex2.load(isf, arcBuf.length, (arc.headerCrc ^ 1) >>> 0) === null, k + ": index for another header CRC rejected");
    if (!index) continue;
    const zipFile = memFile(arcBuf);
    const cache = new EJS_BlockCache(64 * 1024 * 1024);
    for (const fi of new Set(arc.entries.map((e) => e.folder))) {
        const st = index.stream(fi);
        if (!st) continue;
        const folder = new EJS_LzmaFolder(zipFile, index, st, cache);
        const members = arc.entries.filter((e) => e.folder === fi);
        const binEntry = members.find((e) => e.name === "game.bin");
        if (!binEntry) continue;
        const mf = new EJS_FolderMemberFile(folder, "game.bin", binEntry, true);
        const whole = Buffer.alloc(mf.size);
        // Backwards jumps first (each one a restart), then a straight read
        const rng = rnd(64, 3);
        let good = true;
        for (let t = 0; t < 24; t++) {
            const pos = Math.floor((rng[t] / 256) * (mf.size - 70000)) + (t % 3) * 17;
            const len = 1 + ((rng[t + 24] * 263) % 65536);
            const out = new Uint8Array(len);
            mf.read(pos, out, len);
            if (!Buffer.from(out).equals(big.subarray(pos, pos + len))) { good = false; break; }
        }
        ok(good, k + " folder " + fi + ": random reads = original bytes");
        ok(folder.stats.restarts > 1 && index.blockFetches > 0, k + ": jumps restarted from checkpoints with pool history", JSON.stringify({ restarts: folder.stats.restarts, blocks: index.blockFetches, poolRequests: index.poolRequests }));
        for (let p = 0; p < mf.size;) p += mf.read(p, whole.subarray(p), Math.min(1 << 20, mf.size - p));
        ok(whole.equals(big), k + " folder " + fi + ": straight read of the whole member = original");
    }
}

// ---------- whole-folder decode (small folders) + BCJ ----------
if (archives.small) {
    const arc = await read7zFile(archives.small);
    const f = arc.folders[0];
    ok(canDecodeWhole(f), "small LZMA2 folder decodable whole");
    const raw = fs.readFileSync(archives.small);
    const out = decodeFolderWhole(f, raw.subarray(f.packOffset, f.packOffset + f.packSizes[0]));
    const e = arc.entries.find((x) => x.name === "game.bin");
    ok(Buffer.from(out.subarray(e.folderOffset, e.folderOffset + e.size)).equals(big), "decodeFolderWhole = original");
}
{
    // x86 code with CALL/JMP opcodes: 7-Zip's BCJ filter must round-trip through our decoder
    const exe = path.join(src, "prog.exe");
    const code = Buffer.alloc(300000);
    const r = rnd(code.length, 11);
    for (let i = 0; i < code.length; i++) code[i] = i % 23 === 0 ? 0xE8 : i % 41 === 0 ? 0xE9 : (r[i] & 3) === 0 ? 0 : r[i];
    for (let i = 5; i < code.length; i += 97) { code[i] = 0xE8; code[i + 4] = (i & 1) ? 0 : 0xFF; }
    fs.writeFileSync(exe, code);
    const out = path.join(tmp, "bcj.7z");
    const res = spawnSync(sevenZip, ["a", "-t7z", "-bd", "-mf=BCJ", "-m0=lzma2", out, "prog.exe"], { cwd: src, stdio: "ignore" });
    if (res.status === 0) {
        const arc = await read7zFile(out);
        const f = arc.folders[0];
        eq(arc.entries[0].method, "bcj+lzma2", "BCJ archive chain name");
        ok(canDecodeWhole(f), "bcj+lzma2 folder decodable whole");
        const dec = decodeFolderWhole(f, fs.readFileSync(out).subarray(f.packOffset, f.packOffset + f.packSizes[0]));
        ok(Buffer.from(dec).equals(code), "BCJ x86 decode = original exe bytes");
        ok(zlib.crc32(dec).toString(16).padStart(8, "0") === arc.entries[0].crc32, "BCJ output CRC = 7z CRC");
    } else {
        console.log("SKIP BCJ (7-Zip refused -mf=BCJ)");
    }
    const tiny = Uint8Array.from([0xE8, 1, 2, 3]);
    eq([...bcjX86Decode(tiny)], [0xE8, 1, 2, 3], "BCJ: under 5 bytes unchanged");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
