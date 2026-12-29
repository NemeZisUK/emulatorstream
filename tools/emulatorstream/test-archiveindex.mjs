#!/usr/bin/env node
// Tests for the 7z / RAR5 member indexes (data/src/archive7z.js, archiverar.js) and the LZMA decoders (lzma.js).
// Builds archives with 7-Zip and RAR when they are installed (skipped otherwise).
// Usage: node tools/emulatorstream/test-archiveindex.mjs [extra archives…]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";

const { read7zIndex } = await import("../../data/src/archive7z.js");
const { readRar5Index, crc32 } = await import("../../data/src/archiverar.js");
const { decodeLzma, decodeLzma2 } = await import("../../data/src/lzma.js");

let pass = 0, fail = 0, skipped = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-arcidx-"));
const src = path.join(tmp, "src");

// Deterministic data: compressible text, incompressible noise, a fake x86 exe, an empty file, a nested file
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 16;
const words = ["track", "sector", "disc", "level", "boss", "the", "of", "stream", "range", "index", "audio", "mode2"];
const text = (n) => { let s = ""; while (s.length < n) s += words[rnd() % words.length] + (rnd() % 7 ? " " : "\n"); return Buffer.from(s.slice(0, n)); };
const noise = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = rnd() & 255; return b; };
const exe = (n) => { const b = text(n); for (let i = 0; i + 5 < n; i += 37) { b[i] = 0xE8; b.writeInt32LE(i * 3 - 5000, i + 1); } b[0] = 0x4D; b[1] = 0x5A; return b; };
const content = {
    "game.cue": Buffer.from('FILE "game.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\n'),
    "game.bin": Buffer.concat([text(1500000), noise(200000), text(900000)]),
    "noise.dat": noise(300000),
    "setup.exe": exe(400000),
    "empty.txt": Buffer.alloc(0),
    "sub/dir/readme.txt": text(5000),
    "ünïcødé name.txt": text(777)
};
for (const [rel, data] of Object.entries(content)) {
    fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
    fs.writeFileSync(path.join(src, rel), data);
}
fs.mkdirSync(path.join(src, "emptydir"), { recursive: true });
const want = Object.keys(content).sort();

const reader = (buf) => async (start, length) => {
    if (start < 0 || start + length > buf.length) throw new Error("read out of range " + start + "+" + length);
    return new Uint8Array(buf.buffer, buf.byteOffset + start, length);
};
const find = (cands) => cands.find((c) => fs.existsSync(c)) || null;
const sevenZip = find(["C:\\Program Files\\7-Zip\\7z.exe", "/usr/bin/7z", "/usr/bin/7zz"]);
const rar = find(["C:\\Program Files\\WinRAR\\Rar.exe", "/usr/local/bin/rar", "/usr/bin/rar"]);
const run = (exePath, args) => {
    const r = spawnSync(exePath, args, { cwd: src, encoding: "utf8" });
    if (r.status !== 0) throw new Error(path.basename(exePath) + " " + args.join(" ") + " failed: " + r.stdout + r.stderr);
};

// Every entry: names match the source, sizes and CRCs match, stored members' bytes are the file itself
function checkEntries(label, idx, buf, expectStored) {
    const names = idx.entries.map((e) => e.name.replace(/\\/g, "/")).sort();
    eq(names, want, label + ": member names");
    for (const e of idx.entries) {
        const data = content[e.name.replace(/\\/g, "/")];
        if (!data) continue;
        ok(e.size === data.length, label + ": size of " + e.name, e.size + " vs " + data.length);
        if (e.crc32 !== null && data.length) ok(e.crc32 === crc32(data).toString(16).padStart(8, "0"), label + ": crc of " + e.name);
        if (e.method === 0) {
            ok(Buffer.compare(buf.subarray(e.dataOffset, e.dataOffset + e.csize), data) === 0, label + ": stored bytes of " + e.name);
        } else if (e.method === 8) {
            ok(Buffer.compare(zlib.inflateRawSync(buf.subarray(e.dataOffset, e.dataOffset + e.csize)), data) === 0, label + ": deflate bytes of " + e.name);
        }
    }
    if (expectStored !== undefined) {
        const stored = idx.entries.filter((e) => e.size > 0).every((e) => e.method === 0);
        ok(stored === expectStored, label + ": all members stored = " + expectStored, JSON.stringify(idx.entries.map((e) => e.method)));
    }
}

// Decode each single-coder LZMA/LZMA2 folder and check the members' CRCs
function checkLzmaFolders(label, idx, buf) {
    let n = 0;
    idx.folders.forEach((f, i) => {
        if (f.coders.length !== 1 || !["lzma", "lzma2"].includes(f.coders[0].method)) return;
        const packed = new Uint8Array(buf.buffer, buf.byteOffset + f.packOffset, f.packSizes[0]);
        const props = Uint8Array.from(Buffer.from(f.coders[0].props, "hex"));
        const out = f.coders[0].method === "lzma" ? decodeLzma(props, packed, f.unpackSize) : decodeLzma2(packed, f.unpackSize);
        for (const e of idx.entries.filter((x) => x.folder === i)) {
            ok(crc32(out.subarray(e.folderOffset, e.folderOffset + e.size)).toString(16).padStart(8, "0") === e.crc32, label + ": " + f.coders[0].method + " decode of " + e.name);
        }
        n++;
    });
    return n;
}

const t0 = Date.now();
if (!sevenZip) {
    console.log("SKIP 7z cases (7-Zip not found)");
    skipped++;
} else {
    const cases = [
        { name: "lzma2 solid (packed header)", args: ["-t7z", "-mx5"], lzma: true },
        { name: "lzma2 non-solid", args: ["-t7z", "-mx5", "-ms=off"], lzma: true },
        { name: "lzma", args: ["-t7z", "-m0=LZMA", "-mf=off"], lzma: true },
        { name: "lzma2 plain header", args: ["-t7z", "-mhc=off"], lzma: true },
        { name: "lzma2 multithread blocks", args: ["-t7z", "-m0=LZMA2:d=64k", "-mmt=2", "-mf=off"], lzma: true },
        { name: "copy non-solid", args: ["-t7z", "-m0=Copy", "-ms=off", "-mf=off"], stored: true },
        { name: "copy solid", args: ["-t7z", "-m0=Copy", "-ms=on", "-mf=off"], stored: true },
        { name: "copy with bcj", args: ["-t7z", "-m0=Copy"] },
        { name: "deflate non-solid", args: ["-t7z", "-m0=Deflate", "-ms=off"] },
        { name: "ppmd", args: ["-t7z", "-m0=PPMd"] },
        { name: "bzip2", args: ["-t7z", "-m0=BZip2"] }
    ];
    for (const c of cases) {
        const file = path.join(tmp, c.name.replace(/\W+/g, "_") + ".7z");
        run(sevenZip, ["a", "-bd", "-y", ...c.args, file, "."]);
        const buf = fs.readFileSync(file);
        const idx = await read7zIndex(reader(buf), buf.length);
        ok(idx && idx.kind === "7z", "7z " + c.name + ": indexed");
        if (!idx) continue;
        ok(idx.requests <= 3, "7z " + c.name + ": requests " + idx.requests);
        checkEntries("7z " + c.name, idx, buf, c.stored);
        if (c.lzma) ok(checkLzmaFolders("7z " + c.name, idx, buf) > 0, "7z " + c.name + ": decoded a folder");
        if (c.name.startsWith("deflate")) ok(idx.entries.some((e) => e.method === 8), "7z deflate: method 8 members");
    }
    {
        const file = path.join(tmp, "bcj.7z");
        run(sevenZip, ["a", "-bd", "-y", "-t7z", "-mf=BCJ", file, "setup.exe"]);
        const buf = fs.readFileSync(file);
        const idx = await read7zIndex(reader(buf), buf.length);
        eq(idx && idx.entries.map((e) => e.method), ["bcj+lzma2"], "7z bcj: coder chain name");
    }
    {
        const file = path.join(tmp, "enc-header.7z");
        run(sevenZip, ["a", "-bd", "-y", "-t7z", "-pSECRET", "-mhe=on", file, "game.cue"]);
        const buf = fs.readFileSync(file);
        eq(await read7zIndex(reader(buf), buf.length), null, "7z encrypted header: null");
        const file2 = path.join(tmp, "enc-data.7z");
        run(sevenZip, ["a", "-bd", "-y", "-t7z", "-pSECRET", file2, "game.cue"]);
        const buf2 = fs.readFileSync(file2);
        const idx = await read7zIndex(reader(buf2), buf2.length);
        eq(idx && idx.entries.map((e) => e.method), ["lzma2+aes"], "7z encrypted data: aes chain");
    }
    {
        const file = path.join(tmp, "lzma2 solid _packed header_.7z".replace(/\W+/g, "_").replace(/_7z$/, ".7z"));
        const buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
        if (buf) {
            const cut = buf.subarray(0, buf.length - 10);
            eq(await read7zIndex(reader(cut), cut.length), null, "7z truncated: null");
        }
        const zip = Buffer.from("PK\x03\x04 not a 7z at all, padding padding padding");
        eq(await read7zIndex(reader(zip), zip.length), null, "7z wrong signature: null");
    }
}

if (!rar) {
    console.log("SKIP RAR cases (rar not found)");
    skipped++;
} else {
    const cases = [
        { name: "store", args: ["-m0"], stored: true },
        { name: "normal", args: ["-m3"], stored: false },
        { name: "solid", args: ["-m3", "-s"], stored: false },
        { name: "store solid", args: ["-m0", "-s"], stored: true },
        { name: "store no quick open", args: ["-m0", "-qo-"], stored: true },
        { name: "store quick open all", args: ["-m0", "-qo+"], stored: true },
        { name: "data password", args: ["-m3", "-pSECRET"] }
    ];
    for (const c of cases) {
        const file = path.join(tmp, c.name.replace(/\W+/g, "_") + ".rar");
        run(rar, ["a", "-idq", "-y", "-r", "-ma5", ...c.args, file, "*"]);
        const buf = fs.readFileSync(file);
        const idx = await readRar5Index(reader(buf), buf.length);
        ok(idx && idx.kind === "rar5", "rar " + c.name + ": indexed");
        if (!idx) continue;
        checkEntries("rar " + c.name, idx, buf, c.stored);
        if (c.name === "solid") ok(idx.solid && idx.entries.filter((e) => e.solid).length > 0, "rar solid: solid flags");
        if (c.name === "data password") ok(idx.entries.filter((e) => e.size > 0).every((e) => e.method === "rar5-encrypted"), "rar data password: encrypted members");
        if (c.name === "store") ok(idx.requests <= 5, "rar store: requests " + idx.requests);
        if (c.name === "store quick open all") ok(idx.requests <= 3, "rar quick open all: requests " + idx.requests);
        if (c.name.startsWith("store")) eq(idx.quickOpen, c.name !== "store no quick open", "rar " + c.name + ": quick open used");
    }
    for (const [name, args] of [["header password", ["-hpSECRET"]], ["volumes", ["-v200k", "-m0"]]]) {
        const file = path.join(tmp, name.replace(/\W+/g, "_") + ".rar");
        run(rar, ["a", "-idq", "-y", "-r", "-ma5", ...args, file, "*"]);
        const first = fs.readdirSync(tmp).filter((f) => f.startsWith(name.replace(/\W+/g, "_")) && f.endsWith(".rar")).sort()[0];
        const buf = fs.readFileSync(path.join(tmp, first));
        eq(await readRar5Index(reader(buf), buf.length), null, "rar " + name + ": null");
    }
    const notRar = Buffer.from("Rar!\x1a\x07\x00 rar4 signature, not handled here");
    eq(await readRar5Index(reader(notRar), notRar.length), null, "rar4 signature: null");
}

// Extra archives given on the command line: just index them and list what was found
for (const f of process.argv.slice(2)) {
    const buf = fs.readFileSync(f);
    const idx = /\.rar$/i.test(f) ? await readRar5Index(reader(buf), buf.length) : await read7zIndex(reader(buf), buf.length);
    console.log(f + ": " + (idx ? idx.entries.length + " members, methods " + [...new Set(idx.entries.map((e) => e.method))].join(",") + ", " + idx.requests + " requests" : "not indexed"));
    if (idx && idx.folders) {
        const t = Date.now();
        try {
            const n = checkLzmaFolders(path.basename(f), idx, buf);
            console.log("  decoded " + n + " LZMA folder(s) in " + (Date.now() - t) + " ms");
        } catch (e) {
            ok(false, path.basename(f) + ": decode", e.message);
        }
    }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed${skipped ? ", " + skipped + " group(s) skipped" : ""} (${Date.now() - t0} ms)`);
process.exit(fail ? 1 : 0);
