#!/usr/bin/env node
// EmulatorStream.js manifest tool: generate and validate streaming manifests (docs/streaming-protocol.md).
// Game files are only read, never written.
//
// node tools/emulatorstream/manifest.mjs generate <file|dir> [file...] [options]
//   --out FILE        write the manifest here (default: stdout)
//   --base URL        set "base" (default: none, the client uses the manifest's own directory)
//   --boot PATH       boot file when it can't be guessed
//   --system S --core C --title T --id ID   copied into the manifest
//   --no-hash         skip sha1/crc32 (fast on big discs)
//   --no-zip-index    don't add zip indexes
//   --no-siblings     a single "(Disc N)" file doesn't pull in its other discs
//   --index-dir DIR   look for "<zip>.esidx" seek indexes here instead of next to the zip (seekindex.mjs)
//   --index-url URL   with --index-dir: URL prefix the index files are served from
//   --ra-hash         add RetroAchievements hashes ("raHash", per disc too) with rahash/rahash.cjs; needs --system
//                     (or --ra-console N). For images the core can't hash itself, such as CHD.
//   --ra-console N    RetroAchievements console id, when --system doesn't give it
//
// node tools/emulatorstream/manifest.mjs validate <manifest.json> [options]
//   --dir DIR         check every file exists in DIR with the listed size
//   --hash            with --dir: recompute sha1/crc32 and compare
//   --probe [URL]     probe each file over HTTP (Range, ETag/If-Range); URL defaults to the manifest's base
//   --origin ORIGIN   with --probe: send Origin and check the CORS headers
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseAutoSwap } from "../../data/src/discswap.js";
import { parseDosLaunch } from "../../data/src/doslaunch.js";
import { isMain } from "./ismain.mjs";
import { volumeParts, isIndexedArchive } from "./volumes.mjs";

export const PROTOCOL_VERSION = 1;
export const BLOCK_SIZES = [65536, 131072, 262144, 524288, 1048576, 2097152, 4194304];
const ROLES = ["rom", "bios", "parent", "patch", "support"];
const AUTH_TYPES = ["none", "cookie", "bearer", "signed"];
const KNOWN_TOP = new Set(["emulatorstream", "id", "title", "system", "core", "base", "boot", "files", "discs",
    "generated", "auth", "expires", "blockSize", "autoSwap", "raHash", "dosLaunch"]);
const KNOWN_FILE = new Set(["path", "url", "size", "role", "sha1", "crc32", "md5", "etag", "stream", "zip", "parts"]);
const DISC_EXT = new Set([".chd", ".cue", ".iso", ".pbp", ".cso", ".ccd", ".gdi", ".mds", ".img", ".adf", ".ipf",
    ".dsk", ".d64", ".g64", ".fdi", ".d88", ".hdm", ".xdf", ".st", ".msa", ".stx", ".zip", ".7z"]);
const BOOT_ORDER = [".m3u", ".cue", ".gdi", ".ccd", ".chd", ".pbp", ".cso", ".iso"];

export function isValidPath(p) {
    return typeof p === "string" && p.length > 0 && !p.startsWith("/") && !p.includes("\\")
        && !p.split("/").includes("..");
}

const toPosix = (p) => p.split(path.sep).join("/");
const discNumber = (name) => { const m = /\((?:Disc|Disk|CD)\s*(\d+)/i.exec(name); return m ? Number(m[1]) : null; };
// Set title = everything before the disc tag, so "(Disc 1) (Allies)" and "(Disc 2) (Soviet)" share one title
const discTitle = (name) => {
    const base = path.basename(name, path.extname(name));
    const m = /\s*\((?:Disc|Disk|CD)\s*\d+/i.exec(base);
    return (m ? base.slice(0, m.index) : base).trim();
};
// Floppy image formats: their sets are named "Disk N"
const FLOPPY_EXT = new Set([".adf", ".adz", ".dms", ".ipf", ".fdi", ".d64", ".g64", ".d81", ".st", ".msa", ".stx", ".dsk", ".dim", ".d88", ".xdf", ".hdm", ".fdd", ".ssd", ".dsd", ".atr", ".atx", ".ima"]);
// "X (Disc 2) (Soviet).chd" → "Disc 2 (Soviet)", "X (Disk 2 of 4)[cr].adf" → "Disk 2" (dump tags in [] dropped)
const discName = (p, i) => {
    const base = path.basename(p, path.extname(p));
    const word = /\(Disk\s*\d/i.test(base) || FLOPPY_EXT.has(path.extname(p).toLowerCase()) ? "Disk" : "Disc";
    // "(Disk 1 of 4)(Disk A)" → "Disk A", the letter the game asks for
    const letter = /\((?:Disc|Disk)\s*([A-Z])\)/i.exec(base);
    if (letter) return `${word} ${letter[1].toUpperCase()}`;
    const m = /\((?:Disc|Disk|CD)\s*(\d+)(?:\s*of\s*\d+)?[^)]*\)(.*)$/i.exec(base);
    const extra = m ? m[2].replace(/\[[^\]]*\]/g, "").trim() : "";
    return m ? `${word} ${Number(m[1])}${extra ? " " + extra : ""}` : `${word} ${i + 1}`;
};
const naturalSort = (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

// ---------- hashing ----------

export async function hashFile(file) {
    const sha1 = crypto.createHash("sha1");
    let crc = 0;
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 << 20 })) {
        sha1.update(chunk);
        crc = zlib.crc32(chunk, crc);
    }
    return { sha1: sha1.digest("hex"), crc32: (crc >>> 0).toString(16).padStart(8, "0") };
}

// ---------- RetroAchievements hashes ----------

const RAHASH_JS = fileURLToPath(new URL("./rahash/rahash.cjs", import.meta.url));
// EmulatorStream system name → RetroAchievements console id (rcheevos rc_consoles.h). pce: disc images use 76
export const RA_CONSOLES = {
    segaMD: 1, n64: 2, snes: 3, gb: 4, gba: 5, gbc: 6, nes: 7, pce: 8, segaCD: 9, sega32x: 10, segaMS: 11, psx: 12,
    lynx: 13, ngp: 14, segaGG: 15, jaguar: 17, nds: 18, atari2600: 25, arcade: 27, vb: 28, msx: 29, c64: 30, segaSG: 33,
    vic20: 34, amiga: 35, atarist: 36, segaSaturn: 39, psp: 41, "3do": 43, coleco: 44, intv: 45, pcfx: 49, atari5200: 50,
    atari7800: 51, x68000: 52, ws: 53, neogeocd: 56
};
const RA_DISC_EXT = new Set([".chd", ".cue", ".iso", ".ccd", ".pbp", ".cso", ".gdi", ".bin", ".img"]);

export function raConsoleFor(system, file) {
    const id = RA_CONSOLES[system];
    if (system === "pce" && RA_DISC_EXT.has(path.extname(file).toLowerCase())) return 76;
    return id ?? null;
}

/** RetroAchievements hash of one file (rahash.cjs = rcheevos rhash + a CHD reader). null = no hash for this image. */
export function raHashFile(consoleId, file, rahash = RAHASH_JS) {
    const r = spawnSync(process.execPath, [rahash, String(consoleId), file], { encoding: "utf8" });
    if (r.error) throw r.error;
    const h = (r.stdout || "").trim();
    if (r.status === 0 && /^[0-9a-f]{32}$/.test(h)) return { hash: h };
    return { hash: null, reason: (r.stderr || "").trim().split(/\r?\n/).pop() || `rahash exit ${r.status}` };
}

// ---------- zip index ----------

function readAt(fd, pos, len) {
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, pos);
    return n === len ? buf : buf.subarray(0, n);
}

export function zipIndex(file) {
    const fd = fs.openSync(file, "r");
    try {
        const size = fs.fstatSync(fd).size;
        const tailLen = Math.min(size, 65557);
        const tail = readAt(fd, size - tailLen, tailLen);
        let eocd = -1;
        for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
        if (eocd < 0) throw new Error("not a zip (no end-of-central-directory record)");
        let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
        if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            const loc = eocd - 20;
            if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw new Error("zip64 locator missing");
            const z64 = readAt(fd, Number(tail.readBigUInt64LE(loc + 8)), 56);
            if (z64.readUInt32LE(0) !== 0x06064b50) throw new Error("zip64 end record missing");
            count = Number(z64.readBigUInt64LE(32)); cdSize = Number(z64.readBigUInt64LE(40)); cdOffset = Number(z64.readBigUInt64LE(48));
        }
        const cd = readAt(fd, cdOffset, cdSize);
        const entries = [], warnings = [];
        let p = 0;
        for (let i = 0; i < count; i++) {
            if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central directory entry ${i}`);
            const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
            let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), local = cd.readUInt32LE(p + 42);
            const nLen = cd.readUInt16LE(p + 28), xLen = cd.readUInt16LE(p + 30), cLen = cd.readUInt16LE(p + 32);
            const nameBuf = cd.subarray(p + 46, p + 46 + nLen);
            const name = flags & 0x800 ? nameBuf.toString("utf8") : nameBuf.toString("latin1");
            const extra = cd.subarray(p + 46 + nLen, p + 46 + nLen + xLen);
            for (let x = 0; x + 4 <= extra.length;) {
                const id = extra.readUInt16LE(x), len = extra.readUInt16LE(x + 2);
                if (id === 0x0001) {
                    let q = x + 4;
                    if (usize === 0xffffffff) { usize = Number(extra.readBigUInt64LE(q)); q += 8; }
                    if (csize === 0xffffffff) { csize = Number(extra.readBigUInt64LE(q)); q += 8; }
                    if (local === 0xffffffff) { local = Number(extra.readBigUInt64LE(q)); q += 8; }
                }
                x += 4 + len;
            }
            p += 46 + nLen + xLen + cLen;
            if (name.endsWith("/")) continue;
            if (flags & 1) warnings.push(`${name}: encrypted, can't be streamed`);
            if (!(flags & 0x800) && /[^\x20-\x7e]/.test(name)) warnings.push(`${name}: non-ASCII name without the UTF-8 flag (read as Latin-1)`);
            const lh = readAt(fd, local, 30);
            if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(`${name}: local header missing at ${local}`);
            const dataOffset = local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
            if (dataOffset + csize > size) throw new Error(`${name}: data runs past the end of the zip`);
            entries.push({ name, method, dataOffset, csize, size: usize, crc32: (crc >>> 0).toString(16).padStart(8, "0") });
        }
        return { entries, warnings };
    } finally { fs.closeSync(fd); }
}

// ---------- reference files (cue, m3u, gdi, ccd) ----------

// Finds a referenced file; falls back to a case-insensitive match (servers on Linux are case-sensitive)
function findRef(dir, ref, warnings, from) {
    const name = path.basename(ref);
    const sub = path.dirname(path.join(dir, ref));
    if (fs.existsSync(sub)) {
        // Compare against the real listing: Windows/macOS file systems ignore case, servers usually don't
        const names = fs.readdirSync(sub);
        if (names.includes(name)) return path.join(sub, name);
        const hit = names.find((n) => n.toLowerCase() === name.toLowerCase());
        if (hit) { warnings.push(`${from}: "${ref}" only matches "${hit}" ignoring case; fix the reference for case-sensitive servers`); return path.join(sub, hit); }
    }
    throw new Error(`${from}: referenced file not found: ${ref}`);
}

function refsOf(file, warnings) {
    const ext = path.extname(file).toLowerCase(), dir = path.dirname(file), from = path.basename(file);
    if (ext === ".ccd") {
        const base = file.slice(0, -4);
        return [".img", ".sub"].map((e) => base + e).filter((f) => fs.existsSync(f));
    }
    if (![".cue", ".m3u", ".gdi"].includes(ext)) return [];
    const text = fs.readFileSync(file, "latin1");
    const out = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (ext === ".cue") {
            const m = /^FILE\s+(?:"([^"]+)"|(\S+))/i.exec(line);
            if (m) out.push(findRef(dir, m[1] ?? m[2], warnings, from));
        } else if (ext === ".m3u") {
            if (!line.startsWith("#")) out.push(findRef(dir, line.replace(/\|.*$/, ""), warnings, from));
        } else {
            const m = /^\d+\s+\d+\s+\d+\s+\d+\s+(?:"([^"]+)"|(\S+))/.exec(line);
            if (m) out.push(findRef(dir, m[1] ?? m[2], warnings, from));
        }
    }
    return out;
}

// ---------- generate ----------

function listDir(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...listDir(full)); else if (e.isFile()) out.push(full);
    }
    return out;
}

function siblingsOf(file) {
    const dir = path.dirname(file), title = discTitle(file), ext = path.extname(file).toLowerCase();
    return fs.readdirSync(dir).filter((n) => path.extname(n).toLowerCase() === ext && discNumber(n) !== null && discTitle(n) === title)
        .map((n) => path.join(dir, n));
}

function chooseBoot(files, root) {
    const top = files.filter((f) => path.dirname(f) === root);
    for (const ext of BOOT_ORDER) {
        const hits = top.filter((f) => path.extname(f).toLowerCase() === ext);
        if (hits.length === 1) return { boot: hits[0] };
        if (hits.length > 1 && hits.every((f) => discNumber(path.basename(f)) !== null)) return { discs: hits.sort(naturalSort) };
        if (hits.length > 1) return null;
    }
    if (files.length === 1) return { boot: files[0] };
    const discy = top.filter((f) => DISC_EXT.has(path.extname(f).toLowerCase()) && discNumber(path.basename(f)) !== null);
    if (discy.length > 1) return { discs: discy.sort(naturalSort) };
    return null;
}

export async function generate(inputs, o = {}) {
    if (!inputs.length) throw new Error("no input files");
    const warnings = [];
    let root, picked = [], bootFile = null, discFiles = null;
    const abs = inputs.map((i) => path.resolve(i));
    if (abs.length === 1 && fs.statSync(abs[0]).isDirectory()) {
        root = abs[0];
        const all = listDir(root).sort(naturalSort);
        if (o.boot) bootFile = path.resolve(root, o.boot);
        else {
            const c = chooseBoot(all, root);
            if (!c) throw new Error("can't tell which file boots; pass --boot");
            bootFile = c.boot ?? null; discFiles = c.discs ?? null;
        }
        picked = all;
    } else {
        for (const f of abs) if (!fs.statSync(f).isFile()) throw new Error(`not a file: ${f}`);
        root = path.dirname(abs[0]);
        let list = abs;
        if (abs.length === 1 && !o.noSiblings && discNumber(path.basename(abs[0])) !== null && path.extname(abs[0]).toLowerCase() !== ".m3u") {
            list = siblingsOf(abs[0]).sort(naturalSort);
            if (list.length > 1) warnings.push(`disc set: added ${list.length - 1} sibling disc(s) (--no-siblings to stop)`);
        }
        if (o.boot) bootFile = path.resolve(root, o.boot);
        else if (list.length === 1) bootFile = list[0];
        else {
            const c = chooseBoot(list, root);
            if (!c) throw new Error("can't tell which file boots; pass --boot");
            bootFile = c.boot ?? null; discFiles = c.discs ?? null;
        }
        picked = list;
    }

    // Pull in everything the boot/disc files reference
    const set = new Map();
    const add = (f) => {
        const rel = toPosix(path.relative(root, f));
        if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`file outside the game folder: ${f}`);
        if (set.has(rel)) return;
        set.set(rel, f);
        for (const r of refsOf(f, warnings)) add(r);
    };
    for (const f of picked) add(f);

    const m = { emulatorstream: PROTOCOL_VERSION };
    if (o.id) m.id = o.id;
    if (o.title) m.title = o.title;
    if (o.system) m.system = o.system;
    if (o.core) m.core = o.core;
    if (o.base) m.base = o.base.endsWith("/") ? o.base : o.base + "/";

    let discs = null;
    if (discFiles) {
        const name = discTitle(discFiles[0]) + ".m3u";
        if (set.has(name)) throw new Error(`generated ${name} would clash with a real file`);
        m.boot = name;
        const rels = discFiles.map((f) => toPosix(path.relative(root, f)));
        m.generated = { [name]: rels.join("\n") + "\n" };
        discs = rels;
    } else if (bootFile) {
        m.boot = toPosix(path.relative(root, bootFile));
        if (!set.has(m.boot)) throw new Error(`boot file not in the game: ${m.boot}`);
        if (path.extname(bootFile).toLowerCase() === ".m3u") discs = refsOf(bootFile, []).map((f) => toPosix(path.relative(root, f)));
    }

    // Split archives (name.7z.001…, name.partN.rar): one file by its logical name with its parts in order
    const splits = new Map();
    for (const [rel, f] of [...set]) {
        const parts = volumeParts(f);
        if (!parts || parts.length < 2) continue;
        const relParts = parts.map((p) => toPosix(path.relative(root, p)));
        if (relParts.some((p) => p.startsWith(".."))) continue;
        const logical = /\.7z\.0*1$/i.test(rel) ? rel.replace(/\.0*1$/, "") : rel;
        if (logical !== rel && set.has(logical)) { warnings.push(`${rel}: split archive clashes with ${logical}, listed part by part`); continue; }
        splits.set(rel, { logical, relParts, abs: parts });
        for (const p of relParts.slice(1)) set.delete(p);
    }
    for (const [rel, sp] of splits) {
        if (m.boot === rel) m.boot = sp.logical;
        if (discs) discs = discs.map((d) => (d === rel ? sp.logical : d));
    }
    if (discs) m.discs = discs.map((p, i) => ({ name: discName(p, i), path: p }));

    const logicalOf = (rel) => splits.get(rel)?.logical ?? rel;
    const order = [...set.keys()].sort((a, b) => (logicalOf(a) === m.boot ? -1 : logicalOf(b) === m.boot ? 1 : naturalSort(a, b)));
    m.files = [];
    const indexNames = new Map();
    for (const rel of order) {
        const f = set.get(rel);
        const sp = splits.get(rel);
        if (sp) {
            const sizes = sp.abs.map((p) => fs.statSync(p).size);
            const entry = { path: sp.logical, size: sizes.reduce((n, s) => n + s, 0), parts: sp.relParts.map((p, i) => ({ url: p.split("/").map(encodeURIComponent).join("/"), size: sizes[i] })) };
            indexNames.set(entry.path, { name: path.basename(f) + ".esidx", dir: path.dirname(f) });
            m.files.push(entry);
            continue;
        }
        const entry = { path: rel, size: fs.statSync(f).size };
        if (isIndexedArchive(rel)) indexNames.set(rel, { name: path.basename(f) + ".esidx", dir: path.dirname(f) });
        if (!o.noHash) Object.assign(entry, await hashFile(f));
        if (!o.noZipIndex && path.extname(f).toLowerCase() === ".zip") {
            try {
                const z = zipIndex(f);
                entry.zip = { entries: z.entries };
                warnings.push(...z.warnings.map((w) => `${rel}: ${w}`));
            } catch (e) { warnings.push(`${rel}: no zip index (${e.message})`); }
        }
        if (/\.esidx$/i.test(rel)) Object.assign(entry, { role: "support", stream: true });
        m.files.push(entry);
    }
    // Seek index sidecars (seekindex.mjs): "<archive>.esidx" (split: "<first part>.esidx") next to it or in --index-dir
    for (const entry of [...m.files]) {
        const at = indexNames.get(entry.path);
        if (!at || set.has(entry.path + ".esidx")) continue;
        const name = at.name;
        const f = path.join(o.indexDir ? path.resolve(o.indexDir) : at.dir, name);
        if (!fs.existsSync(f)) continue;
        const ie = { path: entry.path + ".esidx", size: fs.statSync(f).size, role: "support", stream: true };
        if (o.indexUrl) ie.url = o.indexUrl.replace(/\/?$/, "/") + encodeURIComponent(name);
        else if (name !== path.posix.basename(ie.path)) {
            // Split archive: the index file is named after the first part
            const besideRel = path.posix.join(path.posix.dirname(entry.path), name);
            ie.url = besideRel.split("/").map(encodeURIComponent).join("/");
            m.files = m.files.filter((x) => x.path !== besideRel);
        }
        m.files.push(ie);
    }
    if (o.raHash) addRaHashes(m, set, o, warnings);
    if (m.files.length === 1 && !m.generated) delete m.boot;
    return { manifest: m, warnings };
}

function addRaHashes(m, set, o, warnings) {
    const targets = m.discs ? m.discs.map((d) => ({ d, rel: d.path })) : [{ d: null, rel: m.boot ?? m.files[0].path }];
    for (const t of targets) {
        const file = set.get(t.rel);
        if (!file) continue;
        if (/\.(zip|7z)$/i.test(t.rel)) { warnings.push(`${t.rel}: no raHash for archives (the core hashes what's inside)`); continue; }
        const id = o.raConsole ? Number(o.raConsole) : raConsoleFor(o.system, file);
        if (!id) throw new Error("--ra-hash needs --system (a system RetroAchievements knows) or --ra-console N");
        const r = raHashFile(id, file, o.rahashJs);
        if (!r.hash) { warnings.push(`${t.rel}: no RetroAchievements hash (${r.reason})`); continue; }
        if (t.d) t.d.raHash = r.hash;
        if (!m.raHash) m.raHash = r.hash;
    }
}

// ---------- validate ----------

export function validate(m) {
    const errors = [], warnings = [];
    const err = (s) => errors.push(s), warn = (s) => warnings.push(s);
    if (!m || typeof m !== "object" || Array.isArray(m)) return { errors: ["manifest is not a JSON object"], warnings };
    if (m.emulatorstream !== PROTOCOL_VERSION) err(`emulatorstream must be ${PROTOCOL_VERSION} (got ${JSON.stringify(m.emulatorstream)})`);
    for (const k of Object.keys(m)) if (!KNOWN_TOP.has(k)) warn(`unknown field "${k}" (ignored by the client)`);
    for (const k of ["id", "title", "system", "core", "base"]) if (k in m && typeof m[k] !== "string") err(`${k} must be a string`);
    if ("id" in m && m.id === "") err("id must not be empty");
    if ("raHash" in m && !(typeof m.raHash === "string" && /^[0-9a-f]{32}$/.test(m.raHash))) err("raHash must be 32 lower-case hex digits");
    if ("blockSize" in m && !BLOCK_SIZES.includes(m.blockSize)) err(`blockSize must be one of ${BLOCK_SIZES.join(", ")}`);
    if ("expires" in m && (typeof m.expires !== "string" || Number.isNaN(Date.parse(m.expires)))) err("expires must be an ISO 8601 date-time");
    if ("auth" in m) {
        if (!m.auth || typeof m.auth !== "object") err("auth must be an object");
        else {
            if (!AUTH_TYPES.includes(m.auth.type)) err(`auth.type must be one of ${AUTH_TYPES.join(", ")}`);
            if ("refresh" in m.auth && typeof m.auth.refresh !== "string") err("auth.refresh must be a string");
            if (m.auth.type === "signed" && !m.expires) warn("signed URLs without expires: the client can't refresh ahead of time");
        }
    }
    // Tokens belong in EJS_streamAuth, never in the manifest
    const scan = (v, where) => {
        if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
            if (/^(token|access_?token|password|secret|authorization)$/i.test(k)) err(`${where}${k}: secrets must not be in the manifest (pass bearer tokens in EJS_streamAuth)`);
            scan(x, `${where}${k}.`);
        }
    };
    scan(m, "");

    const paths = new Set();
    if (!Array.isArray(m.files) || m.files.length === 0) err("files must be a non-empty array");
    else m.files.forEach((f, i) => {
        const at = `files[${i}]`;
        if (!f || typeof f !== "object") { err(`${at} must be an object`); return; }
        if (!isValidPath(f.path)) err(`${at}.path invalid (${JSON.stringify(f.path)}): relative, "/" separators, no ".."`);
        else if (paths.has(f.path)) err(`${at}.path duplicated: ${f.path}`);
        else paths.add(f.path);
        for (const k of Object.keys(f)) if (!KNOWN_FILE.has(k)) warn(`${at}: unknown field "${k}"`);
        if (!Number.isSafeInteger(f.size) || f.size < 0) err(`${at}.size must be a whole number >= 0`);
        if ("url" in f && typeof f.url !== "string") err(`${at}.url must be a string`);
        if ("role" in f && !ROLES.includes(f.role)) err(`${at}.role must be one of ${ROLES.join(", ")}`);
        for (const [k, n] of [["sha1", 40], ["md5", 32], ["crc32", 8]])
            if (k in f && !(typeof f[k] === "string" && f[k].length === n && /^[0-9a-f]+$/.test(f[k]))) err(`${at}.${k} must be ${n} lower-case hex digits`);
        if ("etag" in f && typeof f.etag !== "string") err(`${at}.etag must be a string`);
        if ("stream" in f && typeof f.stream !== "boolean") err(`${at}.stream must be true or false`);
        if ("parts" in f) {
            const ps = f.parts;
            if (!Array.isArray(ps) || !ps.length || ps.length > 999) err(`${at}.parts must be an array of 1-999 parts`);
            else {
                ps.forEach((p, j) => {
                    if (!p || typeof p.url !== "string" || !p.url) err(`${at}.parts[${j}].url must be a string`);
                    if (!Number.isSafeInteger(p?.size) || p.size <= 0) err(`${at}.parts[${j}].size must be a whole number > 0`);
                });
                if (Number.isSafeInteger(f.size) && ps.reduce((n, p) => n + (p?.size || 0), 0) !== f.size) err(`${at}.parts sizes must add up to size`);
                if ("url" in f) warn(`${at}: url is ignored when parts are given`);
            }
        }
        if ("zip" in f) {
            const ents = f.zip?.entries;
            if (!Array.isArray(ents)) { err(`${at}.zip.entries must be an array`); return; }
            const names = new Set();
            ents.forEach((e, j) => {
                const z = `${at}.zip.entries[${j}]`;
                if (typeof e?.name !== "string" || !e.name) err(`${z}.name must be a string`);
                else if (names.has(e.name)) warn(`${z}: duplicate name ${e.name}`); else names.add(e.name);
                for (const k of ["method", "dataOffset", "csize", "size"]) if (!Number.isSafeInteger(e?.[k]) || e[k] < 0) err(`${z}.${k} must be a whole number >= 0`);
                if (Number.isSafeInteger(f.size) && e?.dataOffset + e?.csize > f.size) err(`${z}: data runs past the end of the zip`);
                if (e?.method === 0 && e.csize !== e.size) err(`${z}: stored entry with csize != size`);
                if ("crc32" in (e ?? {}) && !/^[0-9a-f]{8}$/.test(e.crc32)) err(`${z}.crc32 must be 8 lower-case hex digits`);
            });
        }
    });

    const gen = new Set();
    if ("generated" in m) {
        if (!m.generated || typeof m.generated !== "object" || Array.isArray(m.generated)) err("generated must be an object");
        else for (const [k, v] of Object.entries(m.generated)) {
            if (!isValidPath(k)) err(`generated path invalid: ${JSON.stringify(k)}`);
            else if (paths.has(k)) err(`generated "${k}" clashes with a file of the same path`);
            if (typeof v !== "string" || v.length > 65536) err(`generated["${k}"] must be a string up to 64 KiB`);
            gen.add(k);
            if (typeof v === "string" && k.toLowerCase().endsWith(".m3u"))
                for (const line of v.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")))
                    if (!paths.has(line.replace(/\|.*$/, ""))) err(`generated "${k}" lists "${line}", which isn't in files`);
        }
    }
    const known = (p) => paths.has(p) || gen.has(p);
    if ("boot" in m) { if (!isValidPath(m.boot)) err("boot path invalid"); else if (!known(m.boot)) err(`boot "${m.boot}" isn't in files or generated`); }
    else if ((Array.isArray(m.files) && m.files.length > 1) || gen.size) err("boot is required when there is more than one file");
    if ("discs" in m) {
        if (!Array.isArray(m.discs)) err("discs must be an array");
        else m.discs.forEach((d, i) => {
            if (!isValidPath(d?.path)) err(`discs[${i}].path invalid`);
            else if (!known(d.path)) err(`discs[${i}].path "${d.path}" isn't in files`);
            if ("name" in (d ?? {}) && typeof d.name !== "string") err(`discs[${i}].name must be a string`);
            if ("raHash" in (d ?? {}) && !/^[0-9a-f]{32}$/.test(d.raHash)) err(`discs[${i}].raHash must be 32 lower-case hex digits`);
        });
    }
    if ("autoSwap" in m) {
        const discCount = Array.isArray(m.discs) ? m.discs.length : 0;
        if (discCount < 2) err("autoSwap needs discs[] with at least 2 discs");
        else if (Array.isArray(m.files)) {
            const { rules, errors: bad } = parseAutoSwap(m.autoSwap, m.files.filter((f) => f && typeof f === "object"), discCount);
            bad.forEach(err);
            for (const r of rules) {
                const f = m.files.find((x) => x.path === r.file);
                const streamed = "stream" in f ? f.stream : f.size >= 8 * 1048576;
                if (!streamed) warn(`autoSwap[${r.index}]: ${r.file} isn't streamed (stream:false or < 8 MiB), so the rule never fires`);
            }
        }
    }
    if ("dosLaunch" in m) {
        const { hint, errors: bad } = parseDosLaunch(m.dosLaunch);
        bad.forEach((e) => (hint ? warn("dosLaunch: " + e) : err("dosLaunch: " + e)));
        if (hint && m.boot && !/\.zip$/i.test(m.boot)) warn("dosLaunch is only used when the boot file is a zip (DOSBox Pure)");
    }
    return { errors, warnings };
}

// ---------- checks against a folder / a server ----------

export async function checkDir(m, dir, withHash) {
    const errors = [];
    for (const f of m.files) {
        if (Array.isArray(f.parts)) {
            for (const p of f.parts) {
                const full = path.join(dir, ...decodeURIComponent(p.url).split("/"));
                if (!fs.existsSync(full)) errors.push(`missing: ${f.path} part ${p.url}`);
                else if (fs.statSync(full).size !== p.size) errors.push(`${f.path} part ${p.url}: size ${fs.statSync(full).size}, manifest says ${p.size}`);
            }
            continue;
        }
        // A relative url names the file on disk (e.g. a split archive's index); otherwise the path does
        const rel = typeof f.url === "string" && !/^([a-z][a-z0-9+.-]*:|\/)/i.test(f.url) ? decodeURIComponent(f.url) : f.path;
        const full = path.join(dir, ...rel.split("/"));
        if (!fs.existsSync(full)) { errors.push(`missing: ${f.path}`); continue; }
        const size = fs.statSync(full).size;
        if (size !== f.size) errors.push(`${f.path}: size ${size}, manifest says ${f.size}`);
        if (withHash && (f.sha1 || f.crc32)) {
            const h = await hashFile(full);
            if (f.sha1 && h.sha1 !== f.sha1) errors.push(`${f.path}: sha1 mismatch`);
            if (f.crc32 && h.crc32 !== f.crc32) errors.push(`${f.path}: crc32 mismatch`);
        }
    }
    return errors;
}

export const fileUrl = (m, f, base) => new URL(f.url ?? f.path.split("/").map(encodeURIComponent).join("/"), base ?? m.base).href;

async function get(url, headers) {
    const r = await fetch(url, { headers, cache: "no-store" });
    const body = r.status === 206 ? Buffer.from(await r.arrayBuffer()) : null;
    if (!body) await r.body?.cancel();
    return { r, body };
}

export async function probe(m, base, origin) {
    const results = [];
    // Each part of a split archive is checked as a file of its own
    const files = m.files.flatMap((f) => (Array.isArray(f.parts) ? f.parts.map((p, i) => ({ ...f, path: `${f.path}#part${i + 1}`, url: p.url, size: p.size, etag: undefined })) : [f]));
    for (const f of files) {
        const url = fileUrl(m, f, base);
        const errors = [], notes = [];
        const h = origin ? { Origin: origin } : {};
        try {
            const last = Math.min(f.size, 1) - 1;
            const { r } = await get(url, { ...h, Range: `bytes=0-${Math.max(last, 0)}` });
            if (f.size === 0) { notes.push(`empty file, got ${r.status}`); results.push({ path: f.path, errors, notes }); continue; }
            if (r.status === 200) errors.push("server ignores Range (200): memory-only fallback");
            else if (r.status !== 206) errors.push(`HTTP ${r.status}`);
            else {
                const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get("content-range") ?? "");
                if (!cr) errors.push(`bad Content-Range: ${r.headers.get("content-range")}`);
                else if (Number(cr[3]) !== f.size) errors.push(`size on server ${cr[3]}, manifest says ${f.size}`);
                if (r.headers.get("content-encoding")) errors.push(`Content-Encoding ${r.headers.get("content-encoding")} on a range reply`);
                const etag = r.headers.get("etag"), lm = r.headers.get("last-modified");
                if (f.etag && etag !== f.etag) errors.push(`ETag ${etag}, manifest says ${f.etag}`);
                const validator = etag && !etag.startsWith("W/") ? etag : lm;
                if (!validator) notes.push("no strong ETag or Last-Modified: the client can't detect a changed file");
                else {
                    const ok = await get(url, { ...h, Range: "bytes=0-0", "If-Range": validator });
                    if (ok.r.status !== 206) errors.push(`If-Range with the current validator gave ${ok.r.status}, expected 206`);
                    const bad = await get(url, { ...h, Range: "bytes=0-0", "If-Range": validator === etag ? '"emulatorstream-stale"' : "Thu, 01 Jan 1970 00:00:00 GMT" });
                    if (bad.r.status !== 200) errors.push(`If-Range with a stale validator gave ${bad.r.status}, expected 200`);
                    notes.push(`validator ${validator === etag ? "ETag" : "Last-Modified"} ok`);
                }
                const cc = r.headers.get("cache-control") ?? "";
                if (!/no-store/i.test(cc) && f.role !== "support") notes.push(`Cache-Control "${cc}" (no-store recommended; the client fetches no-store anyway)`);
                if (origin) {
                    const acao = r.headers.get("access-control-allow-origin");
                    if (acao !== "*" && acao !== origin) errors.push(`CORS: Access-Control-Allow-Origin is ${acao ?? "missing"}`);
                    const exp = (r.headers.get("access-control-expose-headers") ?? "").toLowerCase();
                    for (const need of ["content-range", "etag"]) if (exp !== "*" && !exp.includes(need)) errors.push(`CORS: ${need} not in Access-Control-Expose-Headers`);
                }
            }
        } catch (e) { errors.push(`request failed: ${e.cause?.code ?? e.message}`); }
        results.push({ path: f.path, url, errors, notes });
    }
    return results;
}

// ---------- CLI ----------

async function main(argv) {
    const [cmd, ...rest] = argv;
    const pos = [], o = {};
    const valued = new Set(["--out", "--base", "--boot", "--system", "--core", "--title", "--id", "--dir", "--origin", "--index-dir", "--index-url", "--ra-console"]);
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (valued.has(a)) o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = rest[++i];
        else if (a === "--probe") o.probe = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
        else if (a.startsWith("--")) o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
        else pos.push(a);
    }
    if (cmd === "generate") {
        const { manifest, warnings } = await generate(pos, o);
        for (const w of warnings) console.error(`warning: ${w}`);
        const { errors } = validate(manifest);
        if (errors.length) throw new Error(`generated manifest failed validation:\n  ${errors.join("\n  ")}`);
        const json = JSON.stringify(manifest, null, 2) + "\n";
        if (o.out) { fs.writeFileSync(o.out, json); console.error(`wrote ${o.out} (${manifest.files.length} files)`); } else process.stdout.write(json);
        return 0;
    }
    if (cmd === "validate") {
        if (pos.length !== 1) throw new Error("validate needs one manifest file");
        const m = JSON.parse(fs.readFileSync(pos[0], "utf8"));
        const { errors, warnings } = validate(m);
        for (const w of warnings) console.log(`warning: ${w}`);
        for (const e of errors) console.log(`error: ${e}`);
        let bad = errors.length;
        if (!bad && o.dir) {
            const d = await checkDir(m, o.dir, o.hash);
            for (const e of d) console.log(`error: ${e}`);
            bad += d.length;
            if (!d.length) console.log(`dir: all ${m.files.length} files present${o.hash ? ", hashes match" : ", sizes match"}`);
        }
        if (!bad && o.probe) {
            const base = o.probe === true ? (m.base ?? pathToFileURL(path.resolve(pos[0])).href) : o.probe;
            if (!/^https?:/.test(base)) throw new Error("--probe needs an http(s) base URL (pass one, or set base in the manifest)");
            for (const r of await probe(m, base, o.origin)) {
                console.log(`${r.errors.length ? "FAIL" : "ok  "} ${r.path}${r.notes.length ? "  (" + r.notes.join("; ") + ")" : ""}`);
                for (const e of r.errors) console.log(`       error: ${e}`);
                bad += r.errors.length;
            }
        }
        console.log(bad ? `${bad} problem(s)` : "valid");
        return bad ? 1 : 0;
    }
    console.error("usage: manifest.mjs generate <file|dir> [file...] [options] | validate <manifest.json> [options]  (see the header of this file)");
    return 2;
}

if (isMain(import.meta.url)) {
    main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
