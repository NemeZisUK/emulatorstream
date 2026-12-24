#!/usr/bin/env node
// Tests for data/src/inflate.js against Node's zlib. Usage: node tools/emulatorstream/test-inflate.mjs
import zlib from "node:zlib";
import { inflateRaw, crc32 } from "../../data/src/inflate.js";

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
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
