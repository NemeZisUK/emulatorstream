// Test data/compression/extract7z.js + extractzip.js in Node (fake worker scope), optionally against reference workers.
// Usage: node test-extractors.mjs [--ref DIR] [--worker-dir DIR] archive...   (DIR holds extract7z.js/extractzip.js)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const args = process.argv.slice(2);
let refDir = null;
let workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data/compression");
const archives = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ref") refDir = args[++i];
    else if (args[i] === "--worker-dir") workerDir = args[++i];
    else archives.push(args[i]);
}

function kind(b) {
    if (b[0] === 0x50 && b[1] === 0x4b) return "zip";
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return "7z";
    return null;
}

function runWorker(file, data) {
    return new Promise((resolve, reject) => {
        const out = new Map();
        const errors = [];
        const ctx = {
            console: { log() {}, warn() {}, error: (...a) => errors.push(a.join(" ")) },
            onmessage: null,
            postMessage(msg) {
                // Copy now, like a real worker's structured clone
                if (msg.t === 2) out.set(msg.file, new Uint8Array(msg.data));
                if (msg.t === 1) resolve({ out, errors });
            },
            close() {},
            importScripts() {},
            location: { href: "blob:test" },
            DecompressionStream, Blob, Response, TextDecoder, TextEncoder, WebAssembly, atob,
            setTimeout, clearTimeout, performance, Uint8Array, ArrayBuffer, DataView
        };
        ctx.self = ctx;
        vm.createContext(ctx);
        try {
            vm.runInContext(readFileSync(file, "utf8"), ctx, { filename: file });
            ctx.onmessage({ data: new Uint8Array(data) });
        } catch (e) {
            reject(e);
        }
        setTimeout(() => reject(new Error("timeout")), 600000).unref();
    });
}

const sha = d => createHash("sha256").update(d).digest("hex").slice(0, 16);
let fail = 0;
for (const a of archives) {
    const data = readFileSync(a);
    const k = kind(data);
    if (!k) { console.log(`SKIP ${a} (not zip/7z)`); continue; }
    const w = k === "7z" ? "extract7z.js" : "extractzip.js";
    const t0 = performance.now();
    const got = await runWorker(path.join(workerDir, w), data);
    const ms = Math.round(performance.now() - t0);
    const summary = [...got.out].map(([n, d]) => `${n}:${d.length}:${sha(d)}`).sort();
    let status = got.out.size && !got.errors.length ? "OK" : "FAIL";
    let note = got.errors.length ? " errors=" + JSON.stringify(got.errors) : "";
    if (refDir) {
        const t1 = performance.now();
        const ref = await runWorker(path.join(refDir, w), data);
        const refMs = Math.round(performance.now() - t1);
        const refSummary = [...ref.out].map(([n, d]) => `${n}:${d.length}:${sha(d)}`).sort();
        const same = JSON.stringify(summary) === JSON.stringify(refSummary);
        if (!same) {
            status = "DIFF";
            note += `\n  new: ${summary.join(" | ")}\n  ref: ${refSummary.join(" | ")}`;
        }
        note += ` (ref ${refMs} ms)`;
    }
    if (status !== "OK") fail++;
    console.log(`${status} ${k} ${path.basename(a)}: ${got.out.size} files, ${ms} ms${note}`);
}
process.exit(fail ? 1 : 0);
