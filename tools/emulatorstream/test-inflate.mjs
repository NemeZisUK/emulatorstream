#!/usr/bin/env node
// Tests for data/src/inflate.js against Node's zlib. Usage: node tools/emulatorstream/test-inflate.mjs
import zlib from "node:zlib";
import { inflateRaw, crc32 } from "../../data/src/inflate.js";
import { inflateStream } from "./seekindex.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const err = (fn) => { try { fn(); return "no error"; } catch (e) { return e.message; } };

let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const samples = {
    empty: Buffer.alloc(0),
    zeros: Buffer.alloc(737280),
    random: Buffer.from(Array.from({ length: 200000 }, () => Math.floor(rand() * 256))),
    text: Buffer.from("Another World. Insert the other disk, then press the button. ".repeat(5000)),
    // floppy-like: sectors of patterns, runs and noise
    disk: Buffer.from(Array.from({ length: 819200 }, (_, i) => ((i >> 9) % 7 === 0 ? 0xe5 : (i * 31 + (i >> 9)) % 251 < 40 ? Math.floor(rand() * 256) : i & 0x3f)))
};
for (const [name, data] of Object.entries(samples)) {
    for (const level of [0, 1, 6, 9]) {
        for (const strategy of [zlib.constants.Z_DEFAULT_STRATEGY, zlib.constants.Z_FIXED, zlib.constants.Z_HUFFMAN_ONLY, zlib.constants.Z_RLE]) {
            const comp = zlib.deflateRawSync(data, { level, strategy });
            let got = null;
            const e = err(() => (got = inflateRaw(comp, data.length)));
            ok(e === "no error" && same(got, data), `${name} level ${level} strategy ${strategy}`, e);
        }
    }
    ok(crc32(data) === zlib.crc32(data), `${name} crc32`);
}
const d = samples.text, comp = zlib.deflateRawSync(d);
ok(/shorter/.test(err(() => inflateRaw(comp, d.length + 1))), "expected size too big = error");
ok(/longer/.test(err(() => inflateRaw(comp, d.length - 1))), "expected size too small = error");
ok(/ends early/.test(err(() => inflateRaw(comp.subarray(0, comp.length >> 1), d.length))), "truncated = error");
ok(err(() => inflateRaw(Buffer.from([0xff, 0xff, 0xff]), 10)) !== "no error", "garbage = error");

// Restart points (block boundaries found by seekindex.mjs) + partial output, as used for streamed zip members
{
    const big = Buffer.concat([samples.disk, samples.text, samples.random, samples.zeros, samples.disk]);
    for (const level of [1, 6, 9]) {
        const c = zlib.deflateRawSync(big, { level });
        const pts = [];
        inflateStream((pos, buf, len) => { const n = Math.min(len, c.length - pos); c.copy(buf, 0, pos, pos + n); return n; }, c.length, {}, () => {}, (outPos, inBit, getWindow) => {
            if (outPos > 0 && outPos < big.length) pts.push({ out: outPos, inBit, window: getWindow() });
        });
        ok(pts.length > 3, `level ${level}: found ${pts.length} block boundaries`);
        let good = 0;
        for (let k = 0; k < pts.length; k++) {
            const a = pts[k], b = pts[k + 1];
            const from = Math.floor(a.inBit / 8), to = b ? Math.ceil(b.inBit / 8) : c.length;
            const len = (b ? b.out : big.length) - a.out;
            let got = null;
            const e = err(() => (got = inflateRaw(c.subarray(from, to), len, { startBit: a.inBit - from * 8, window: a.window, partial: !!b })));
            if (e === "no error" && same(got, big.subarray(a.out, a.out + len))) good++;
            else if (good === k) console.log(`  level ${level} point ${k}: ${e}`);
        }
        ok(good === pts.length, `level ${level}: every interval decodes from its restart point (${good}/${pts.length})`);
        // Partial: first 1000 bytes from the middle point, and an end cut inside a back reference
        const m = pts[pts.length >> 1], mf = Math.floor(m.inBit / 8);
        for (const n of [1, 1000, 4097]) {
            let got = null;
            const e = err(() => (got = inflateRaw(c.subarray(mf), n, { startBit: m.inBit - mf * 8, window: m.window, partial: true })));
            ok(e === "no error" && same(got, big.subarray(m.out, m.out + n)), `level ${level}: partial ${n} bytes from a restart point`, e);
        }
        // From the start without a window, partial
        let head = null;
        ok(err(() => (head = inflateRaw(c, 70000, { partial: true }))) === "no error" && same(head, big.subarray(0, 70000)), `level ${level}: partial from the start`);
    }
}
ok(crc32(samples.text.subarray(1000), crc32(samples.text.subarray(0, 1000))) === zlib.crc32(samples.text), "crc32 continues from a previous value");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
