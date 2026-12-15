#!/usr/bin/env node
// EmulatorStream.js: copy self-built cores into data/cores/.
//
// Usage: node tools/emulatorstream/cores/install-cores.mjs --from DIR core1 [core2 ...]
//   DIR = a copy of the build host's $WORK/build/output (needs <core>-*wasm.data + reports/<core>.json,
//   plus <core>-assets.zip for cores that have one).
//   If DIR/SHA256SUMS exists (sha256sum format, written on the build host), every file is checked against it,
//   so a broken transfer is caught. Copies are checked again after writing.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const dest = join(repo, "data", "cores");
const args = process.argv.slice(2);
const fi = args.indexOf("--from");
if (fi < 0 || !args[fi + 1]) {
    console.error("usage: install-cores.mjs --from DIR core1 [core2 ...]");
    process.exit(2);
}
const from = resolve(args[fi + 1]);
const cores = args.filter((_, i) => i !== fi && i !== fi + 1);
if (!cores.length) {
    console.error("no cores given");
    process.exit(2);
}

const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const sums = new Map();
const sumsFile = join(from, "SHA256SUMS");
if (existsSync(sumsFile)) {
    for (const line of readFileSync(sumsFile, "utf8").split("\n")) {
        const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
        if (m) sums.set(m[2].replace(/^\.\//, ""), m[1]);
    }
}

let bad = 0;
mkdirSync(join(dest, "reports"), { recursive: true });
for (const core of cores) {
    const files = readdirSync(from)
        .filter((f) => f.startsWith(core + "-") && f.endsWith("wasm.data"))
        // "<core>-wasm.data", "<core>-legacy-wasm.data", "<core>-thread-wasm.data", "<core>-thread-legacy-wasm.data"
        .filter((f) => /^-(thread-)?(legacy-)?wasm\.data$/.test(f.slice(core.length)))
        .map((f) => [f, f]);
    files.push([join("reports", core + ".json"), join("reports", core + ".json")]);
    const variants = files.length - 1;
    // Optional extra file some cores load at start (e.g. cores/ppsspp-assets.zip)
    if (existsSync(join(from, core + "-assets.zip"))) files.push([core + "-assets.zip", core + "-assets.zip"]);
    if (variants < 1) {
        console.error(`${core}: no wasm.data files in ${from}`);
        bad++;
        continue;
    }
    for (const [rel] of files) {
        const src = join(from, rel);
        const relKey = rel.replace(/\\/g, "/");
        if (!existsSync(src)) {
            console.error(`${core}: missing ${relKey}`);
            bad++;
            continue;
        }
        const h = sha(src);
        if (sums.size && sums.get(relKey) !== h) {
            console.error(`${core}: ${relKey} hash ${h.slice(0, 12)} != SHA256SUMS ${(sums.get(relKey) || "none").slice(0, 12)}`);
            bad++;
            continue;
        }
        const dst = join(dest, rel);
        copyFileSync(src, dst);
        if (sha(dst) !== h) {
            console.error(`${core}: copy of ${relKey} does not match`);
            bad++;
            continue;
        }
        console.log(`${h.slice(0, 12)}  ${basename(dst)}${sums.size ? "  (SHA256SUMS ok)" : ""}`);
    }
}
process.exit(bad ? 1 : 0);
