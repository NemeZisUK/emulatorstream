#!/usr/bin/env node
// EmulatorStream.js install check: looks at a served data/ folder and, optionally, the site's pages, and reports
// cores the pages use that the folder doesn't have, plus cores that need threads or are non-commercial only.
// Only reads files. Self-contained (shipped next to data/ in the release zip).
//
// node check-install.mjs <data folder> [page or folder ...] [--json]
//   <data folder>   the folder loader.js is in (what EJS_pathtodata points at)
//   page / folder   site files to scan for EJS_core = "..." (folders are searched, node_modules and .git skipped)
// Exit code: 0 = fine, 1 = something the pages use is missing, 2 = bad arguments / not a player folder.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PAGE_EXT = /\.(html?|php|js|mjs|cjs|jsx|ts|tsx|vue|svelte|astro|twig|erb|cshtml|ejs|hbs|njk|liquid|j2|jinja2?)$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", ".svn", "vendor", ".cache"]);
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const CORE_FILE = /^(.+?)(-thread)?(-legacy)?-wasm\.data$/;

// Folder → { ok, problems[], kind: "emulatorstream" | "emulatorjs" | "unknown", version, cores: Map(core → variants) }
export function inspectDataFolder(dir) {
    const problems = [];
    const has = (p) => fs.existsSync(path.join(dir, p));
    if (!has("loader.js")) problems.push("no loader.js: this isn't the folder EJS_pathtodata should point at");
    if (!has("emulator.min.js") && !has("src/emulator.js")) problems.push("no emulator.min.js");
    for (const sub of ["compression", "localization"]) if (!has(sub)) problems.push("no " + sub + "/ folder");
    let kind = "unknown";
    const min = path.join(dir, "emulator.min.js");
    if (fs.existsSync(min)) {
        const text = fs.readFileSync(min, "latin1");
        kind = text.includes("EmulatorStream.js") ? "emulatorstream" : "emulatorjs";
    } else if (has("src/consts.js")) kind = "emulatorstream";
    const cores = new Map();
    const coreDir = path.join(dir, "cores");
    if (!fs.existsSync(coreDir)) problems.push("no cores/ folder");
    else {
        for (const name of fs.readdirSync(coreDir)) {
            const m = name.match(CORE_FILE);
            if (!m) continue;
            const variant = (m[2] ? "thread" : "") + (m[3] ? "legacy" : "") || "plain";
            if (!cores.has(m[1])) cores.set(m[1], new Set());
            cores.get(m[1]).add(variant);
        }
        if (!cores.size) problems.push("cores/ has no *-wasm.data files");
    }
    return { ok: problems.length === 0, problems, kind, version: null, cores };
}

// Core lists from the folder's own src/consts.js (release zips ship it), else this repo's copy
export async function loadConsts(dataDir) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [path.join(dataDir, "src", "consts.js"), path.join(here, "../../data/src/consts.js"), path.join(here, "data/src/consts.js")];
    for (const file of candidates) {
        if (!fs.existsSync(file)) continue;
        const mod = await import(pathToFileURL(file).href);
        if (mod.cores) return { file, ...mod };
    }
    return null;
}

// Site files → [{ file, line, value, dynamic }] for every EJS_core assignment
export function findCoreSettings(targets) {
    const found = [];
    const visit = (p) => {
        let st;
        try {
            st = fs.statSync(p);
        } catch {
            found.push({ file: p, missing: true });
            return;
        }
        if (st.isDirectory()) {
            for (const name of fs.readdirSync(p)) {
                if (SKIP_DIRS.has(name)) continue;
                const child = path.join(p, name);
                let cst;
                try {
                    cst = fs.statSync(child);
                } catch {
                    continue;
                }
                if (cst.isDirectory() || PAGE_EXT.test(name)) visit(child);
            }
            return;
        }
        if (st.size > MAX_PAGE_BYTES) return;
        const text = fs.readFileSync(p, "utf8");
        if (!text.includes("EJS_core")) return;
        const lines = text.split(/\r?\n/);
        lines.forEach((line, i) => {
            for (const m of line.matchAll(/EJS_core\s*=(?!=)\s*([^;\n]+)/g)) {
                const lit = m[1].trim().match(/^(["'`])([A-Za-z0-9_]+)\1/);
                found.push({ file: p, line: i + 1, value: lit ? lit[2] : m[1].trim().slice(0, 60), dynamic: !lit });
            }
        });
    };
    for (const t of targets) visit(t);
    return found;
}

// EJS_core value → { system, core (default), alternates[], known }
export function resolveCore(value, cores) {
    if (cores[value]) return { system: value, core: cores[value][0], alternates: cores[value].slice(1), known: true };
    for (const sys in cores) if (cores[sys].includes(value)) return { system: sys, core: value, alternates: [], known: true };
    return { system: null, core: value, alternates: [], known: false };
}

export async function checkInstall(dataDir, targets = []) {
    const folder = inspectDataFolder(dataDir);
    const consts = await loadConsts(dataDir);
    if (consts && path.resolve(consts.file).startsWith(path.resolve(dataDir) + path.sep)) folder.version = consts.streamVersion || null;
    const report = { dataDir, folder: { ...folder, cores: Object.fromEntries([...folder.cores].map(([k, v]) => [k, [...v].sort()])) }, errors: [], warnings: [], notes: [], used: [] };
    if (folder.kind === "emulatorjs") report.errors.push("this data/ folder is stock EmulatorJS, not EmulatorStream.js (emulator.min.js has no EmulatorStream.js name)");
    for (const p of folder.problems) report.errors.push(p);
    if (!consts) {
        report.errors.push("no src/consts.js found, so core names can't be checked");
        return report;
    }
    const threads = new Set(consts.requiresThreads || []);
    const nc = new Set(consts.nonCommercialCores || []);
    const noState = new Set(consts.noStateCores || []);
    for (const [core, variants] of folder.cores) {
        if (threads.has(core) && ![...variants].some((v) => v.startsWith("thread"))) report.warnings.push(core + " needs threads but cores/ has no " + core + "-thread-wasm.data");
    }
    const settings = findCoreSettings(targets);
    const seen = new Map();
    for (const s of settings) {
        if (s.missing) {
            report.errors.push("not found: " + s.file);
            continue;
        }
        const where = s.file + ":" + s.line;
        if (s.dynamic) {
            report.notes.push(where + ": EJS_core is set from code (" + s.value + "), check those values by hand");
            continue;
        }
        if (!seen.has(s.value)) seen.set(s.value, []);
        seen.get(s.value).push(where);
    }
    for (const [value, places] of seen) {
        const r = resolveCore(value, consts.cores);
        const entry = { value, places, system: r.system, core: r.core, present: folder.cores.has(r.core), missingAlternates: r.alternates.filter((c) => !folder.cores.has(c)) };
        report.used.push(entry);
        const at = " (" + places[0] + (places.length > 1 ? " and " + (places.length - 1) + " more" : "") + ")";
        if (!r.known) report.errors.push("EJS_core \"" + value + "\" is not a system or core this version knows" + at);
        else if (!entry.present) report.errors.push("EJS_core \"" + value + "\" needs core " + r.core + ", which isn't in cores/" + at + ": copy it in or set EJS_cdnFallback = true");
        if (entry.missingAlternates.length) report.notes.push(value + ": players can switch to " + entry.missingAlternates.join(", ") + " in Settings, but cores/ doesn't have " + (entry.missingAlternates.length > 1 ? "them" : "it"));
        if (threads.has(r.core)) report.warnings.push(r.core + " (" + value + ") only runs on a cross-origin isolated page: see docs/cross-origin-isolation.md");
        if (nc.has(r.core)) report.warnings.push(r.core + " (" + value + ") is licensed for non-commercial use only: no ads, paywalls or selling access (THIRD_PARTY.md)");
        if (noState.has(r.core)) report.notes.push(r.core + " (" + value + ") has no save states");
    }
    if (targets.length && !settings.length) report.notes.push("no EJS_core = \"...\" found in the files given");
    return report;
}

function printReport(r) {
    const f = r.folder;
    const label = f.kind === "emulatorstream" ? "EmulatorStream.js" + (f.version ? " " + f.version : "") : f.kind === "emulatorjs" ? "EmulatorJS (stock)" : "unknown player";
    console.log("Data folder: " + r.dataDir + "  [" + label + ", " + Object.keys(f.cores).length + " cores]");
    for (const u of r.used) console.log("  uses " + u.value + (u.core && u.core !== u.value ? " -> " + u.core : "") + (u.present ? "  ok" : "  MISSING") + "  (" + u.places.length + " place" + (u.places.length > 1 ? "s" : "") + ")");
    for (const e of r.errors) console.log("ERROR   " + e);
    for (const w of r.warnings) console.log("WARNING " + w);
    for (const n of r.notes) console.log("note    " + n);
    console.log(r.errors.length ? "\n" + r.errors.length + " problem(s) to fix before switching." : "\nNo problems found.");
}

const isMain = (() => {
    if (!process.argv[1]) return false;
    const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
    return real(process.argv[1]) === real(fileURLToPath(import.meta.url));
})();

if (isMain) {
    const args = process.argv.slice(2);
    const json = args.includes("--json");
    const rest = args.filter((a) => a !== "--json");
    if (!rest.length || rest.includes("-h") || rest.includes("--help")) {
        console.log("usage: node check-install.mjs <data folder> [page or folder ...] [--json]");
        process.exit(rest.length ? 0 : 2);
    }
    const [dataDir, ...targets] = rest;
    if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
        console.error("not a folder: " + dataDir);
        process.exit(2);
    }
    const report = await checkInstall(dataDir, targets);
    if (json) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
    process.exit(report.errors.length ? (report.folder.ok ? 1 : 2) : 0);
}
