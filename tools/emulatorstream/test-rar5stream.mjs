#!/usr/bin/env node
// Tests for the restartable RAR5 decoder (data/src/rar5stream.js). Archives are made with the local RAR (skipped when
// it isn't installed).
// node tools/emulatorstream/test-rar5stream.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const { readRar5Index, crc32 } = await import("../../data/src/archiverar.js");
const { Rar5Stream, Rar5Output, decodeRar5, applyFilters, firstFilterAfter, FILTER_DELTA, FILTER_E8, FILTER_E8E9, FILTER_ARM } = await import("../../data/src/rar5stream.js");

let pass = 0, fail = 0, skipped = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const hex = (v) => (v >>> 0).toString(16).padStart(8, "0");

// ---------- filters ----------
{
    // Delta, 2 channels: source is channel-major differences
    const src = Uint8Array.from([256 - 1, 256 - 2, 256 - 3, 256 - 10, 256 - 20, 256 - 30]);
    const buf = src.slice();
    applyFilters(buf, 0, [{ start: 0, len: 6, type: FILTER_DELTA, channels: 2, fileOfs: 0 }]);
    eq([...buf], [1, 10, 3, 30, 6, 60], "delta filter, 2 channels");
}
{
    // E8: a relative call target stored as absolute (encoder added the position) comes back relative
    const at = 100, rel = 0x1234;
    const buf = new Uint8Array(16);
    buf[3] = 0xE8;
    const abs = rel + ((at + 4) % 0x1000000);
    buf[4] = abs & 255; buf[5] = (abs >>> 8) & 255; buf[6] = (abs >>> 16) & 255; buf[7] = abs >>> 24;
    applyFilters(buf, 0, [{ start: 0, len: 16, type: FILTER_E8, channels: 0, fileOfs: at }]);
    eq([buf[4], buf[5], buf[6], buf[7]], [0x34, 0x12, 0, 0], "E8 filter restores a relative address");
    const b2 = Uint8Array.from([0xE9, 9, 0, 0, 0, 0, 0, 0]);
    applyFilters(b2, 0, [{ start: 0, len: 8, type: FILTER_E8, channels: 0, fileOfs: 0 }]);
    eq([...b2.subarray(1, 5)], [9, 0, 0, 0], "E8 filter leaves E9 alone");
    const b3 = Uint8Array.from([0xE9, 9, 0, 0, 0, 0, 0, 0]);
    applyFilters(b3, 0, [{ start: 0, len: 8, type: FILTER_E8E9, channels: 0, fileOfs: 0 }]);
    eq([...b3.subarray(1, 5)], [8, 0, 0, 0], "E8E9 filter converts E9");
}
{
    // ARM BL: 24-bit word offset minus the instruction's word position in the file
    const buf = Uint8Array.from([0, 0, 0, 0, 0x10, 0x00, 0x00, 0xEB]);
    applyFilters(buf, 0, [{ start: 0, len: 8, type: FILTER_ARM, channels: 0, fileOfs: 400 }]);
    eq([...buf.subarray(4)], [0x10 - 101, 0xFF, 0xFF, 0xEB].map((x) => x & 255), "ARM filter");
}
{
    const fl = [{ start: 10, len: 5 }, { start: 20, len: 5 }, { start: 30, len: 5 }];
    eq([firstFilterAfter(fl, 0), firstFilterAfter(fl, 14), firstFilterAfter(fl, 15), firstFilterAfter(fl, 40)], [0, 0, 1, 3], "firstFilterAfter");
    const buf = new Uint8Array(10).fill(0xFF);
    applyFilters(buf, 100, [{ start: 95, len: 10, type: FILTER_DELTA, channels: 1, fileOfs: 0 }, { start: 108, len: 4, type: FILTER_DELTA, channels: 1, fileOfs: 0 }]);
    eq([...buf], new Array(10).fill(0xFF), "filters not wholly inside the buffer are left out");
}

// ---------- archives ----------
const rar = ["C:\\Program Files\\WinRAR\\Rar.exe", "/usr/local/bin/rar", "/usr/bin/rar"].find((p) => fs.existsSync(p));
if (!rar) {
    console.log("SKIP RAR cases (rar not found)");
    skipped++;
} else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-rar5-"));
    const src = path.join(tmp, "src");
    fs.mkdirSync(src);
    let seed = 4242;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 16;
    const words = ["track", "sector", "disc", "level", "boss", "the", "of", "stream", "range", "index"];
    const text = (n) => { let s = ""; while (s.length < n) s += words[rnd() % words.length] + (rnd() % 7 ? " " : "\n"); return Buffer.from(s.slice(0, n)); };
    const noise = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = rnd() & 255; return b; };
    // 16-bit stereo "audio" (RAR picks the delta filter for it)
    const wav = (n) => { const b = Buffer.alloc(n); let a = 0, c = 0; for (let i = 0; i + 4 <= n; i += 4) { a += (rnd() % 64) - 32; c += (rnd() % 32) - 16; b.writeInt16LE(Math.max(-32768, Math.min(32767, a)), i); b.writeInt16LE(Math.max(-32768, Math.min(32767, c)), i + 2); } return b; };
    const content = { "a.txt": text(1_500_000), "b.bin": Buffer.concat([text(300_000), noise(200_000), text(300_000)]), "c.wav": wav(1_200_000), "d.empty": Buffer.alloc(0), "e.txt": text(999) };
    // A real x86 binary when there is one, for the E8/E8E9 filters
    const pe = ["C:\\Windows\\System32\\shell32.dll", "C:\\Windows\\System32\\kernel32.dll"].find((p) => fs.existsSync(p));
    if (pe) content["f.dll"] = fs.readFileSync(pe);
    for (const [n, d] of Object.entries(content)) fs.writeFileSync(path.join(src, n), d);
    const names = Object.keys(content);
    const make = (name, args) => {
        const out = path.join(tmp, name + ".rar");
        const r = spawnSync(rar, ["a", "-idq", "-ep1", ...args, out, ...names.map((n) => path.join(src, n))], { encoding: "utf8" });
        if (r.status !== 0) throw new Error("rar failed: " + r.stdout + r.stderr);
        return fs.readFileSync(out);
    };
    const groupsOf = (idx) => {
        const groups = [];
        for (const e of idx.entries) {
            if (e.method === 0) continue;
            if (!e.solid || !groups.length) groups.push([]);
            groups[groups.length - 1].push(e);
        }
        return groups;
    };
    const packedOf = (buf, g) => Buffer.concat(g.map((e) => buf.subarray(e.dataOffset, e.dataOffset + e.csize)));
    const checkCrcs = (label, g, out) => {
        let o = 0;
        for (const e of g) {
            if (e.size) ok(hex(crc32(out.subarray(o, o + e.size))) === e.crc32, label + ": " + e.name);
            o += e.size;
        }
    };
    const cases = [["solid m3", ["-s", "-m3"]], ["non-solid m3", ["-s-", "-m3"]], ["solid m5 4 MB dict", ["-s", "-m5", "-md4m"]], ["solid m1", ["-s", "-m1"]]];
    for (const [label, args] of cases) {
        const buf = make(label.replace(/\W+/g, "_"), args);
        const idx = await readRar5Index(async (s, l) => new Uint8Array(buf.buffer, buf.byteOffset + s, l), buf.length);
        const groups = groupsOf(idx);
        ok(groups.length > 0, label + ": compressed members");
        const filterTypes = new Set();
        for (const g of groups) {
            const files = g.map((e) => ({ csize: e.csize, size: e.size }));
            const packed = packedOf(buf, g);
            checkCrcs(label + " whole", g, decodeRar5(files, packed, g[0].dictSize, { version: g[0].version }));
            // Streamed: small input windows (starved refills), ring = dictionary + 1 MiB, filtered output pulled as it's ready
            const dec = new Rar5Stream(files, g[0].dictSize, { version: g[0].version, extra: 1 << 20 });
            const outp = new Rar5Output(dec);
            const parts = [];
            let refills = 0;
            dec.setInput(packed.subarray(0, Math.min(packed.length, 4096)), 0);
            while (dec.total < dec.size) {
                dec.decodeTo(Math.min(dec.size, dec.total + 65536));
                if (dec.starved) { refills++; dec.setInput(packed.subarray(dec.ip, Math.min(packed.length, dec.ip + 4096)), dec.ip); }
                parts.push(outp.pull());
            }
            parts.push(outp.pull());
            const streamed = Buffer.concat(parts);
            ok(streamed.length === dec.size, label + ": streamed size");
            checkCrcs(label + " streamed", g, streamed);
            if (packed.length > 8192) ok(refills > 0, label + ": input refilled");
            for (const f of dec.filters) filterTypes.add(f.type);
            // Restart: export the state halfway, import it into a new decoder with the ring's history, finish there
            if (dec.size > 1 << 20) {
                const d1 = new Rar5Stream(files, g[0].dictSize, { version: g[0].version, extra: 1 << 20, collectFilters: false });
                d1.setInput(packed, 0);
                d1.decodeTo(dec.size >>> 1);
                const at = d1.total, ip = d1.ip;
                const state = d1.exportState();
                const lo = Math.max(0, at - d1.rs);
                const hist = d1.copyOut(lo, at);
                const d2 = new Rar5Stream(files, g[0].dictSize, { version: g[0].version, extra: dec.size, collectFilters: false });
                d2.importState(state, at, ip, [[lo, hist]]);
                d2.setInput(packed.subarray(ip), ip);
                d2.decodeTo(d2.size);
                const tail = d2.copyOut(at, d2.size);
                ok(d2.total === d2.size && !d2.starved, label + ": restart ran to the end");
                // Compare unfiltered output with a straight decode of the same range
                const d3 = new Rar5Stream(files, g[0].dictSize, { version: g[0].version, extra: 0, collectFilters: false });
                d3.rs = d3.size; d3.ring = new Uint8Array(d3.size);
                d3.setInput(packed, 0);
                d3.decodeTo(d3.size);
                ok(Buffer.compare(Buffer.from(tail), Buffer.from(d3.copyOut(at, d3.size))) === 0, label + ": restart output matches a straight decode");
                ok(d2.ip <= packed.length, label + ": restart stayed inside the packed data");
            }
        }
        if (label === "solid m3") {
            ok(filterTypes.has(FILTER_DELTA), label + ": delta filter seen");
            if (pe) ok(filterTypes.has(FILTER_E8) || filterTypes.has(FILTER_E8E9), label + ": E8 filter seen");
        }
    }
    {
        // Damaged data: a flipped block-header byte is reported, not decoded into garbage
        const buf = make("bad", ["-s-", "-m3"]);
        const idx = await readRar5Index(async (s, l) => new Uint8Array(buf.buffer, buf.byteOffset + s, l), buf.length);
        const e = idx.entries.find((x) => x.name === "a.txt");
        const packed = Buffer.from(buf.subarray(e.dataOffset, e.dataOffset + e.csize));
        packed[1] ^= 0x55;
        let msg = "";
        try { decodeRar5([{ csize: e.csize, size: e.size }], packed, e.dictSize); } catch (err) { msg = err.message; }
        ok(/checksum/.test(msg), "damaged block header is an error", msg);
        let msg2 = "";
        try { decodeRar5([{ csize: e.csize, size: e.size }], packed.subarray(0, 0), e.dictSize); } catch (err) { msg2 = err.message; }
        ok(msg2 !== "", "missing packed data is an error");
    }
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`test-rar5stream: ${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ""}`);
process.exit(fail ? 1 : 0);
