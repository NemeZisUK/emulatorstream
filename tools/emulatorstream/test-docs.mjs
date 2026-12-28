#!/usr/bin/env node
// Checks that every EJS_* global the loader reads is documented in docs/embedding.md, and that local doc links resolve.
// node tools/emulatorstream/test-docs.mjs
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(root, p), "utf8");

let pass = 0, fail = 0;
function check(name, cond) {
    if (cond) pass++;
    else { fail++; console.log("FAIL " + name); }
}

const loader = read("data/loader.js");
const guide = read("docs/embedding.md");
const globals = [...new Set(loader.match(/EJS_[A-Za-z0-9_]+/g))].sort();
check("loader has globals", globals.length > 100);
const documented = new Set(guide.match(/EJS_[A-Za-z0-9_]+/g));
for (const g of globals) check("documented " + g, documented.has(g));
// names in the guide that the loader doesn't read (typos, removed options); EJS_pathToData is mentioned as upstream's spelling
for (const g of documented) if (g !== "EJS_pathToData") check("guide name exists " + g, globals.includes(g));

// relative links in the guides and the README point at files that exist
for (const [file, text] of [["docs/embedding.md", guide], ["README.md", read("README.md")], ["docs/static-site.md", read("docs/static-site.md")], ["docs/server.md", read("docs/server.md")], ["docs/upgrading.md", read("docs/upgrading.md")], ["docs/saves.md", read("docs/saves.md")]]) {
    for (const m of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        const target = m[1];
        if (/^[a-z]+:/i.test(target)) continue;
        check(file + " link " + target, existsSync(join(root, dirname(file), target)));
    }
}

console.log(`test-docs: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
