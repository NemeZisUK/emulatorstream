// Test data/compression/extract7z.js, extractzip.js and extractlibarchive.js in Node (fake worker scope).
// Usage: node test-extractors.mjs [--ref DIR] [--ref-7zip EXE] [--worker-dir DIR] [--expect-error] archive...
//   --ref DIR       compare against reference workers in DIR (same file names)
//   --ref-7zip EXE  compare against what 7-Zip extracts (e.g. "C:\Program Files\7-Zip\7z.exe")
//   --expect-error  every archive must fail with an error message (damaged, password protected, ...)
// 7z archives the LZMA SDK worker hands back as unsupported are rerun in extractlibarchive.js, like the player does.
import { readFileSync, readdirSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const args = process.argv.slice(2);
let refDir = null;
let ref7zip = null;
let expectError = false;
let workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data/compression");
const archives = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ref") refDir = args[++i];
    else if (args[i] === "--ref-7zip") ref7zip = args[++i];
    else if (args[i] === "--worker-dir") workerDir = args[++i];
    else if (args[i] === "--expect-error") expectError = true;
    else archives.push(args[i]);
}

function kind(b) {
    if (b[0] === 0x50 && b[1] === 0x4b) return "zip";
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return "7z";
    if (b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 && b[4] === 0x1a && b[5] === 0x07) return "rar";
    return null;
}

const WORKER = { "7z": "extract7z.js", "zip": "extractzip.js", "rar": "extractlibarchive.js", "libarchive": "extractlibarchive.js" };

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
                if (msg.t === 1) resolve({ out, errors, done: msg });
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

async function extract(dir, k, data) {
    let got = await runWorker(path.join(dir, WORKER[k]), data);
    let via = WORKER[k];
    if (k === "7z" && got.done.unsupported) {
        got = await runWorker(path.join(dir, WORKER.libarchive), new Uint8Array(got.done.data));
        via += " -> " + WORKER.libarchive;
    }
    return { ...got, via };
}

function sevenZipFiles(exe, archive) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "es-ref7z-"));
    try {
        execFileSync(exe, ["x", "-y", "-bso0", "-bsp0", "-o" + dir, archive], { stdio: ["ignore", "ignore", "pipe"] });
        const out = new Map();
        const walk = (d, rel) => {
            for (const n of readdirSync(d)) {
                const p = path.join(d, n), r = rel ? rel + "/" + n : n;
                if (statSync(p).isDirectory()) walk(p, r);
                else out.set(r, readFileSync(p));
            }
        };
        walk(dir, "");
        return out;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const sha = d => createHash("sha256").update(d).digest("hex").slice(0, 16);
const summarize = m => [...m].map(([n, d]) => `${n}:${d.length}:${sha(d)}`).sort();
let fail = 0;
for (const a of archives) {
    const data = readFileSync(a);
    const k = kind(data);
    if (!k) { console.log(`SKIP ${a} (not zip/7z/rar)`); continue; }
    const t0 = performance.now();
    const got = await extract(workerDir, k, data);
    const ms = Math.round(performance.now() - t0);
    const summary = summarize(got.out);
    const error = got.done.error;
    let status;
    let note = ` [${got.via}]`;
    if (expectError) {
        status = error ? "OK" : "FAIL";
        note += error ? ` error="${error}"` : " (no error)";
    } else {
        status = got.out.size && !error ? "OK" : "FAIL";
        if (error) note += ` error="${error}"`;
        if (refDir && k !== "rar") {
            const t1 = performance.now();
            const ref = await extract(refDir, k, data);
            const refMs = Math.round(performance.now() - t1);
            if (JSON.stringify(summary) !== JSON.stringify(summarize(ref.out))) {
                status = "DIFF";
                note += `\n  new: ${summary.join(" | ")}\n  ref: ${summarize(ref.out).join(" | ")}`;
            }
            note += ` (ref ${refMs} ms)`;
        }
        let refFiles = null;
        if (ref7zip) {
            try { refFiles = sevenZipFiles(ref7zip, a); } catch { note += " (7-Zip can't read it)"; }
        }
        if (refFiles) {
            const want = summarize(refFiles);
            if (JSON.stringify(summary) !== JSON.stringify(want)) {
                status = "DIFF";
                note += `\n  new:   ${summary.join(" | ")}\n  7-Zip: ${want.join(" | ")}`;
            } else {
                note += " (= 7-Zip)";
            }
        }
    }
    if (status !== "OK") fail++;
    console.log(`${status} ${k} ${path.basename(a)}: ${got.out.size} files, ${ms} ms${note}`);
}
process.exit(fail ? 1 : 0);
