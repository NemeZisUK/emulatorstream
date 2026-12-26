#!/usr/bin/env node
// Turns eXoDOS launch metadata (!dos/<game>/dosbox.conf + the game's own RUN.BAT menus) into DOSBox Pure launch hints
// (docs/dos-launch.md). Server side only: the metadata and the hints it writes stay with the host, never in this repo.
//
//   node tools/emulatorstream/exo-hints.mjs --meta <!DOSmetadata.zip | folder holding !dos> --games <dir of game zips>
//        --out <hints dir> [--only "<zip name>"]... [--compare <dir of hand-written hints>] [--dry-run]
//
// Writes <out>/<zip name>.json per game plus <out>/exo-hints-report.json (what was guessed, dropped or left out).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { parseDosLaunch } from "../../data/src/doslaunch.js";

// ---------- zip reading (central directory + single members, zip64) ----------

export function openZip(file) {
    const fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, 65557 + 20));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error("not a zip: " + file);
    let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
    const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), eocd);
    if (loc >= 0 && (cdOff === 0xffffffff || cdSize === 0xffffffff || count === 0xffff)) {
        const b = Buffer.alloc(56);
        fs.readSync(fd, b, 0, 56, Number(tail.readBigUInt64LE(loc + 8)));
        count = Number(b.readBigUInt64LE(32));
        cdSize = Number(b.readBigUInt64LE(40));
        cdOff = Number(b.readBigUInt64LE(48));
    }
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    const entries = new Map();
    for (let p = 0, n = 0; n < count && p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; n++) {
        const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
        let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), lho = cd.readUInt32LE(p + 42);
        const name = cd.toString("utf8", p + 46, p + 46 + nlen).replace(/\\/g, "/");
        for (let x = p + 46 + nlen, xe = x + xlen; x + 4 <= xe;) {
            const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
            if (id === 1) {
                let q = x + 4;
                if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
                if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
                if (lho === 0xffffffff) lho = Number(cd.readBigUInt64LE(q));
            }
            x += 4 + len;
        }
        if (!name.endsWith("/")) entries.set(name.toLowerCase(), { name, method: cd.readUInt16LE(p + 10), csize, usize, lho });
        p += 46 + nlen + xlen + clen;
    }
    return {
        list: () => [...entries.values()].map((e) => e.name),
        read(name) {
            const e = entries.get(name.toLowerCase());
            if (!e || e.usize > 4 << 20) return null;
            const h = Buffer.alloc(30);
            fs.readSync(fd, h, 0, 30, e.lho);
            const data = Buffer.alloc(e.csize);
            fs.readSync(fd, data, 0, e.csize, e.lho + 30 + h.readUInt16LE(26) + h.readUInt16LE(28));
            if (e.method === 0) return data;
            if (e.method === 8) return zlib.inflateRawSync(data);
            return null;
        },
        close: () => fs.closeSync(fd)
    };
}

// Zip view over a plain folder (an unpacked !DOSmetadata.zip)
function openFolder(dir) {
    const files = [];
    const walk = (d, rel) => {
        for (const n of fs.readdirSync(d, { withFileTypes: true })) {
            if (n.isDirectory()) walk(path.join(d, n.name), rel + n.name + "/");
            else files.push(rel + n.name);
        }
    };
    walk(dir, "");
    const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
    return {
        list: () => files.slice(),
        read: (name) => {
            const f = byLower.get(name.toLowerCase());
            return f ? fs.readFileSync(path.join(dir, f)) : null;
        },
        close() {}
    };
}

// ---------- eXo metadata ----------

/** Finds the !dos folder of each game: the folder that holds "<zip base name>.bat". Returns Map(base → folder path). */
export function indexMetadata(meta) {
    const out = new Map();
    for (const f of meta.list()) {
        const m = /(?:^|\/)!dos\/([^/]+)\/([^/]+)\.bat$/i.exec(f);
        if (m && /\(\d{4}\)$/.test(m[2])) out.set(m[2].toLowerCase(), f.slice(0, f.length - m[2].length - 4));
    }
    return out;
}

/** dosbox.conf text → { sections: { name: { key: value } }, autoexec: [lines] } */
export function parseConf(text) {
    const sections = {};
    const autoexec = [];
    let cur = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        const sec = /^\[([^\]]+)\]$/.exec(line);
        if (sec) {
            cur = sec[1].toLowerCase();
            sections[cur] = sections[cur] || {};
            continue;
        }
        if (cur === "autoexec") {
            if (line) autoexec.push(line);
            continue;
        }
        if (!cur || !line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq > 0) sections[cur][line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
    }
    return { sections, autoexec };
}

const VIDEO = { hercules: "generic_hercules", cga: "generic_cga", ega: "generic_ega", vgaonly: "generic_vga", tandy: "generic_tandy",
    pcjr: "generic_pcjr", svga_et3000: "svga_tseng_et3000", svga_et4000: "svga_tseng_et4000", svga_paradise: "svga_paradise_pvga1a" };
const SBTYPE = { sb1: "sb1", sb2: "sb2", sbpro1: "sbpro1", sbpro2: "sbpro2", gb: "gameblaster", none: "none" };
// Fixed cycle counts above this are left to DOSBox Pure's own auto speed (a browser rarely keeps up with them anyway)
export const MAX_FIXED_CYCLES = 50000;

function cyclesSetting(v, notes) {
    const m = /^(?:fixed\s+)?(\d+)$/i.exec(String(v || "").trim());
    if (!m) return undefined;
    const n = parseInt(m[1], 10);
    if (n < 100) return undefined;
    if (n > MAX_FIXED_CYCLES) {
        notes.push("cycles " + n + " left to auto");
        return undefined;
    }
    return String(n);
}

/** dosbox.conf sections → DOS.YML settings (only what differs from DOSBox Pure's defaults) */
export function confSettings(sections, notes = []) {
    const s = {};
    const get = (sec, key) => (sections[sec] || {})[key];
    const mem = parseInt(get("dosbox", "memsize"), 10);
    if (mem > 0) s.mem_size = String(mem * 1024);
    const video = VIDEO[(get("dosbox", "machine") || "").toLowerCase()];
    if (video) s.video_card = video;
    const cycles = cyclesSetting(get("cpu", "cycles") || get("cpu", "cpu_cycles"), notes);
    if (cycles) s.cpu_cycles = cycles;
    const sb = SBTYPE[(get("sblaster", "sbtype") || "").toLowerCase()];
    if (sb) s.sound_card = sb;
    const irq = get("sblaster", "irq");
    if (/^\d+$/.test(irq || "") && irq !== "7") s.sound_irq = irq;
    if (/^true$/i.test(get("gus", "gus") || "")) s.sound_gus = "true";
    if (/^on$/i.test(get("speaker", "tandy") || "")) s.sound_tandy = "true";
    for (const k of ["xms", "ems", "umb"]) if (/^false$/i.test(get("dos", k) || "")) s["mem_" + k] = "false";
    return s;
}

// ---------- batch interpreter ----------

const BUILTIN = new Set(["echo", "cls", "rem", "pause", "type", "del", "erase", "copy", "xcopy", "set", "if", "goto", "call", "choice",
    "exit", "cd", "chdir", "mount", "imgmount", "config", "path", "aspect", "prompt", "ver", "md", "mkdir", "rd", "rmdir", "ren",
    "rename", "attrib", "lh", "loadhigh", "keyb", "mode", "break", "verify", "boot", "loadfix", "mixer", "mem", "dir"]);
const MAX_STEPS = 4000;
const MAX_BRANCHES = 64;

function splitArgs(s) {
    const out = [];
    const re = /"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(s))) out.push(m[1] !== undefined ? m[1] : m[2]);
    return out;
}

const norm = (p) => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "").replace(/\/$/, "");

// eXo host path (.\eXoDOS\<game>\...) → path inside the game zip
function exoToZip(p) {
    const n = norm(p);
    const m = /^(?:\.\/)?exodos(?:\/(.*))?$/i.exec(n);
    return m ? m[1] || "" : null;
}

function joinDos(dirSegs, rel) {
    const segs = rel.startsWith("\\") || rel.startsWith("/") ? [] : dirSegs.slice();
    for (const part of rel.replace(/\\/g, "/").split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") segs.pop();
        else segs.push(part);
    }
    return segs;
}

function wildcardRe(name) {
    return new RegExp("^" + name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]") + "$", "i");
}

/**
 * Runs the autoexec (and any batch files it calls inside the zip) down every menu branch.
 * game: { list(): [zip paths], read(path): Buffer|null }. Returns { branches: [...], notes: [...] }.
 * A branch = { names[], run, drive, mount, settings{}, midi, effects[], guessed[] } for the last program it started.
 */
export function runAutoexec(autoexec, game) {
    const files = game.list();
    const lower = new Map(files.map((f) => [f.toLowerCase(), f]));
    const notes = [];
    const results = [];
    let firstMount = null;
    const files_ = new Map();
    const loadBat = (zipPath) => {
        if (!files_.has(zipPath)) {
            const buf = game.read(zipPath);
            files_.set(zipPath, buf ? buf.toString("latin1").split(/\r?\n/) : null);
        }
        return files_.get(zipPath);
    };
    files_.set("<autoexec>", autoexec.slice());

    const start = { drive: "C", cRoot: null, cDir: [], dDir: [], dImages: [], aImages: [], env: {}, err: 0, names: [], echoes: [],
        seen: new Set(), settings: {}, midi: null, effects: [], created: new Set(), progs: [], path: ["C"], frames: [{ file: "<autoexec>", line: 0, dir: null }], steps: 0 };
    const clone = (s) => Object.assign({}, s, {
        cDir: s.cDir.slice(), dDir: s.dDir.slice(), dImages: s.dImages.slice(), aImages: s.aImages.slice(), env: Object.assign({}, s.env),
        names: s.names.slice(), echoes: s.echoes.slice(), seen: new Set(s.seen), settings: Object.assign({}, s.settings),
        effects: s.effects.slice(), created: new Set(s.created), progs: s.progs.slice(), path: s.path.slice(),
        frames: s.frames.map((f) => Object.assign({}, f))
    });

    const zipPathOnC = (s, segs) => [s.cRoot, ...segs].filter((x) => x).join("/");
    const existsOnC = (s, rel) => {
        const segs = joinDos(s.cDir, rel);
        const p = zipPathOnC(s, segs);
        if (/[*?]/.test(p)) {
            const re = wildcardRe(p);
            return files.some((f) => re.test(f)) || [...s.created].some((f) => re.test(f));
        }
        return lower.has(p.toLowerCase()) || s.created.has(p.toLowerCase());
    };
    const findProgram = (s, raw) => {
        const dr = /^([A-Za-z]):(.*)$/.exec(raw);
        const drive = dr ? dr[1].toUpperCase() : s.drive;
        const token = dr ? dr[2] : raw;
        const hasExt = /\.(com|exe|bat)$/i.test(token);
        const exts = hasExt ? [""] : [".COM", ".EXE", ".BAT"];
        if (drive === "D") {
            if (hasExt && !/\.(exe|com)$/i.test(token)) return null;
            const segs = joinDos(s.dDir, token + (hasExt ? "" : ".EXE"));
            return { kind: "prog", drive: "D", dosPath: "D:\\" + segs.join("\\").toUpperCase(), unverified: true };
        }
        if (drive !== "C" || s.cRoot === null) return null;
        const dirs = /[\\/]/.test(token) ? [s.cDir] : [s.cDir, ...s.path.filter((d) => d === "C").map(() => [])];
        for (const dir of dirs) {
            for (const ext of exts) {
                const segs = joinDos(dir, token + ext);
                const zp = zipPathOnC(s, segs);
                const real = lower.get(zp.toLowerCase());
                if (!real) continue;
                const rel = real.slice(s.cRoot ? s.cRoot.length + 1 : 0);
                if (/\.bat$/i.test(real)) return { kind: "bat", zipPath: real, dir: rel.split("/").slice(0, -1) };
                return { kind: "prog", drive: "C", zipPath: real, dosPath: "C:\\" + real.toUpperCase().replace(/\//g, "\\") };
            }
        }
        return null;
    };
    const expand = (s, text) => text.replace(/%([A-Za-z0-9_]+)%/g, (_, v) => s.env[v.toLowerCase()] ?? "");
    const finish = (s, why) => {
        if (why !== "loop" && s.progs.length) {
            const last = s.progs[s.progs.length - 1];
            results.push({ names: s.names, run: last.dosPath + (last.args ? " " + last.args : ""), drive: last.drive, mount: s.dImages[0] || s.aImages[0] || null,
                settings: s.settings, midi: s.midi, effects: s.effects, before: s.progs.slice(0, -1).map((p) => p.dosPath), unverified: !!last.unverified });
        }
    };

    const queue = [start];
    while (queue.length) {
        if (results.length >= MAX_BRANCHES) {
            notes.push("stopped after " + MAX_BRANCHES + " branches");
            break;
        }
        const s = queue.pop();
        let forked = false;
        run: while (s.frames.length) {
            if (++s.steps > MAX_STEPS) {
                notes.push("branch stopped after " + MAX_STEPS + " lines");
                break;
            }
            const fr = s.frames[s.frames.length - 1];
            const lines = files_.get(fr.file);
            if (!lines || fr.line >= lines.length) {
                s.frames.pop();
                continue;
            }
            const lineNo = fr.line++;
            let line = lines[lineNo].trim().replace(/^@+/, "").trim();
            if (!line || line.startsWith(":") || /^rem(\s|$)/i.test(line) || line.startsWith("::")) continue;
            line = expand(s, line);
            // if ... → condition, then the rest of the line as a command
            for (let guard = 0; guard < 4; guard++) {
                let m;
                if ((m = /^if\s+(not\s+)?errorlevel\s*=?\s*(\d+)\s+(.*)$/i.exec(line))) {
                    const ok = s.err >= parseInt(m[2], 10);
                    if (ok === !!m[1]) { line = ""; break; }
                    line = m[3].trim();
                } else if ((m = /^if\s+(not\s+)?exist\s+("[^"]+"|\S+)\s+(.*)$/i.exec(line))) {
                    const ok = existsOnC(s, m[2].replace(/"/g, ""));
                    if (ok === !!m[1]) { line = ""; break; }
                    line = m[3].trim();
                } else if ((m = /^if\s+(not\s+)?("?)([^=\s"]*)\2\s*==\s*("?)([^\s"]*)\4\s+(.*)$/i.exec(line))) {
                    const ok = m[3] === m[5];
                    if (ok === !!m[1]) { line = ""; break; }
                    line = m[6].trim();
                } else break;
            }
            line = line.replace(/^@+/, "").trim();
            if (!line) continue;
            const dm = /^([A-Za-z]):$/.exec(line);
            if (dm) {
                const d = dm[1].toUpperCase();
                if (d === "C" || d === "D") s.drive = d;
                continue;
            }
            const sp = line.search(/[\s]/);
            let cmd = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
            let rest = sp < 0 ? "" : line.slice(sp + 1).trim();
            // "cd.." / "cd\x" without a space
            const glued = /^(cd|chdir)([\\.].*)$/i.exec(line);
            if (glued) { cmd = "cd"; rest = glued[2]; }
            const echoGlued = /^echo[.:,;](.*)$/i.exec(line);
            if (echoGlued) { cmd = "echo"; rest = echoGlued[1]; }
            const pm = /^path\s*=?\s*(.*)$/i.exec(line);
            if (pm) {
                s.path = pm[1].split(";").map((p) => p.trim().toUpperCase()).filter((p) => /^[A-Z]:\\?$/.test(p)).map((p) => p[0]);
                continue;
            }
            const setm = /^set\s+([A-Za-z0-9_]+)\s*=(.*)$/i.exec(line);
            if (setm) { s.env[setm[1].toLowerCase()] = setm[2].trim(); continue; }
            if (cmd === "echo") {
                const red = /^(.*?)\s*>\s*(\S+)\s*$/.exec(rest);
                if (red) {
                    const target = zipPathOnC(s, joinDos(s.cDir, red[2])).toLowerCase();
                    s.created.add(target);
                    s.effects.push("writes " + red[2]);
                } else s.echoes.push(rest.replace(/^\.\s*/, ""));
                continue;
            }
            if (cmd === "cls") { s.echoes = []; continue; }
            if (cmd === "type") {
                const red = /^(.*?)>\s*(\S+)\s*$/.exec(rest);
                if (red) { s.created.add(zipPathOnC(s, joinDos(s.cDir, red[2])).toLowerCase()); s.effects.push("writes " + red[2]); }
                continue;
            }
            if (cmd === "goto") {
                const label = rest.replace(/^:/, "").trim().toLowerCase();
                const at = lines.findIndex((l) => l.trim().replace(/^@/, "").toLowerCase().replace(/\s+$/, "") === ":" + label);
                if (at < 0) { notes.push("label " + label + " not found in " + fr.file); s.frames.pop(); continue; }
                fr.line = at + 1;
                continue;
            }
            if (cmd === "exit") break;
            if (cmd === "choice") {
                const key = fr.file + ":" + lineNo;
                if (s.seen.has(key)) { finish(s, "loop"); forked = true; break; }
                s.seen.add(key);
                const km = /\/c:?([^\s/]+)/i.exec(rest);
                const keys = (km ? km[1] : "YN").toUpperCase().split("");
                const named = keys.map((k) => {
                    for (const e of s.echoes) {
                        const pm2 = /^press\s+(\S+)\s+(?:for|to)\s+(.+?)\s*$/i.exec(e.trim());
                        if (pm2 && pm2[1].toUpperCase() === k) return pm2[2];
                    }
                    return null;
                });
                const any = named.some((n) => n);
                const picks = [];
                keys.forEach((k, i) => { if (any ? named[i] : i === 0) picks.push(i); });
                for (const i of picks.reverse()) {
                    const c = clone(s);
                    c.err = i + 1;
                    c.echoes = [];
                    if (named[i]) c.names.push(named[i]);
                    queue.push(c);
                }
                forked = true;
                break;
            }
            if (cmd === "cd" || cmd === "chdir") {
                const arg = rest.replace(/"/g, "").trim();
                if (!arg) continue;
                const dd = /^([A-Za-z]):(.*)$/.exec(arg);
                const drive = dd ? dd[1].toUpperCase() : s.drive;
                const rel = dd ? dd[2] : arg;
                if (drive === "C") s.cDir = joinDos(s.cDir, rel);
                else if (drive === "D") s.dDir = joinDos(s.dDir, rel);
                continue;
            }
            if (cmd === "mount") {
                const a = splitArgs(rest);
                if (a[0] && a[0].toLowerCase() === "c" && a[1]) {
                    const z = exoToZip(a[1]);
                    if (z === null) notes.push("C: mounted outside eXoDOS: " + a[1]);
                    else { s.cRoot = z; s.cDir = []; }
                } else if (a[0]) notes.push("mount " + a[0] + " ignored");
                continue;
            }
            if (cmd === "imgmount") {
                const a = splitArgs(rest);
                const drive = (a[0] || "").toUpperCase();
                const imgs = [];
                for (let i = 1; i < a.length; i++) {
                    if (/^-/.test(a[i])) { if (/^-(t|fs|size|ide)$/i.test(a[i])) i++; continue; }
                    const z = exoToZip(a[i]);
                    const real = z !== null ? lower.get(z.toLowerCase()) : null;
                    if (real) imgs.push(real);
                    else notes.push("image not in zip: " + a[i]);
                }
                if (!firstMount && imgs[0] && (drive === "D" || drive === "A")) firstMount = imgs[0];
                if (drive === "D") s.dImages = imgs;
                else if (drive === "A") s.aImages = imgs;
                else notes.push("imgmount " + drive + " ignored");
                continue;
            }
            if (cmd === "config") {
                const cm = /-set\s+"?([a-z0-9_.]+)\s*=\s*([^"]*)"?/i.exec(rest);
                if (cm) {
                    const k = cm[1].toLowerCase(), v = cm[2].trim();
                    if (k === "mididevice") s.midi = v.toLowerCase();
                    else if (k === "sbtype" && SBTYPE[v.toLowerCase()]) s.settings.sound_card = SBTYPE[v.toLowerCase()];
                    else if (k === "sbtype" && v.toLowerCase() === "sb16") delete s.settings.sound_card;
                    else if (k === "cycles") { const c = cyclesSetting(v, notes); if (c) s.settings.cpu_cycles = c; }
                    else s.effects.push("config " + k + "=" + v);
                }
                continue;
            }
            if (cmd === "copy" || cmd === "xcopy" || cmd === "del" || cmd === "erase" || cmd === "ren" || cmd === "rename" || cmd === "md" || cmd === "mkdir") {
                s.effects.push(cmd + " " + rest);
                continue;
            }
            if (cmd === "call") {
                const a = splitArgs(rest);
                const p = a[0] ? findProgram(s, a[0]) : null;
                if (p && p.kind === "bat") {
                    if (!loadBat(p.zipPath)) { notes.push("can't read " + p.zipPath); continue; }
                    s.frames.push({ file: p.zipPath, line: 0 });
                } else if (p) s.progs.push({ dosPath: p.dosPath, args: a.slice(1).join(" "), drive: p.drive, unverified: p.unverified });
                else notes.push("call target not found: " + rest);
                continue;
            }
            if (BUILTIN.has(cmd)) continue;
            // a program or batch file
            const token = line.slice(0, sp < 0 ? line.length : sp);
            const p = findProgram(s, token);
            if (!p) { notes.push("program not found: " + token + (s.drive === "C" ? " in C:\\" + s.cDir.join("\\") : "")); continue; }
            if (p.kind === "bat") {
                if (!loadBat(p.zipPath)) { notes.push("can't read " + p.zipPath); continue; }
                s.frames[s.frames.length - 1] = { file: p.zipPath, line: 0 };
                continue;
            }
            s.progs.push({ dosPath: p.dosPath, args: rest, drive: p.drive, unverified: p.unverified });
        }
        if (!forked) finish(s, "end");
    }
    return { branches: results, notes: [...new Set(notes)], firstMount };
}

// ---------- branches → hint ----------

const SKIP_NAME = /\b(quit|exit|network|multiplayer|multi-player|setup|install|configure|read about|cheat|cheats|keys|manual|readme|editor)\b/i;
const SKIP_PROG = /\\(setup|install|setsound|sndsetup|soundset|config|uninst|network|ipxsetup)\.(exe|com)$/i;
const SOUND_SUFFIX = /\s+with\s+(sound\s?blaster(\s?16)?|sb16|gravis ultrasound|gus|game blaster|adlib|pc speaker)$/i;

function cleanName(n) {
    return n.replace(/\bw\/\s*/gi, "with ").replace(/\s*:\s*/g, " - ").replace(/[\x00-\x1f\x7f\/\\\[\]:*?"<>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 64).trim();
}

/** Picks the playable branches and builds the hint object (or null). */
export function buildHint(baseSettings, branches, report) {
    let keep = branches.filter((b) => {
        if (b.names.some((n) => SKIP_NAME.test(n))) return report.dropped.push(b.names.join(" / ") + ": menu entry"), false;
        if (SKIP_PROG.test(b.run.split(" ")[0])) return report.dropped.push(b.names.join(" / ") + ": setup program"), false;
        return true;
    });
    // MT-32 and Sound Canvas need ROMs/soundfonts DOSBox Pure doesn't have by default
    const plainMidi = keep.filter((b) => !b.midi || b.midi === "default" || b.midi === "none" || b.midi === "auto");
    if (plainMidi.length) {
        for (const b of keep) if (!plainMidi.includes(b)) report.dropped.push(b.names.join(" / ") + ": needs " + b.midi);
        keep = plainMidi;
    }
    if (!keep.length) return null;
    let entries = keep.map((b) => ({
        name: cleanName(b.names.join(" - ")) || "Default",
        run: b.run,
        mount: b.mount || undefined,
        settings: Object.assign({}, baseSettings, b.settings),
        effects: b.effects
    }));
    // the same start twice (e.g. two sound cards that only differ in copied config files) → keep the first
    const seen = new Set();
    entries = entries.filter((e) => {
        const k = JSON.stringify([e.run.toUpperCase(), e.mount, e.settings]);
        if (seen.has(k)) return report.dropped.push(e.name + ": same start as an earlier entry"), false;
        seen.add(k);
        return true;
    });
    for (const e of entries) if (e.effects.length) report.effects.push(e.name + ": " + [...new Set(e.effects)].join("; "));
    if (entries.length > 1) {
        const stripped = entries.map((e) => e.name.replace(SOUND_SUFFIX, ""));
        if (new Set(stripped.map((n) => n.toLowerCase())).size === stripped.length) entries.forEach((e, i) => (e.name = stripped[i] || e.name));
    }
    const hint = {};
    const same = (f) => entries.every((e) => JSON.stringify(e[f]) === JSON.stringify(entries[0][f]));
    if (entries.length === 1 || same("mount")) { if (entries[0].mount) hint.mount = entries[0].mount; entries.forEach((e) => delete e.mount); }
    if (entries.length === 1 || same("run")) { hint.run = entries[0].run; entries.forEach((e) => delete e.run); }
    const common = {};
    for (const [k, v] of Object.entries(entries[0].settings)) if (entries.every((e) => e.settings[k] === v)) common[k] = v;
    if (Object.keys(common).length) hint.settings = common;
    if (entries.length > 1) {
        hint.variants = entries.map((e) => {
            const v = { name: e.name };
            if (e.mount) v.mount = e.mount;
            if (e.run) v.run = e.run;
            const own = {};
            for (const [k, val] of Object.entries(e.settings)) if (common[k] !== val) own[k] = val;
            if (Object.keys(own).length) v.settings = own;
            return v;
        });
    }
    return hint;
}

/** Last-resort guesses when the eXo launch chain can't be followed inside the zip */
function fallbacks(hint, game, cRoot, mountedAny, firstMount, report) {
    const files = game.list();
    if (firstMount && !hint.mount && !(hint.variants || []).some((v) => v.mount)) hint.mount = firstMount;
    const under = (f) => !cRoot || f.toLowerCase().startsWith(cRoot.toLowerCase() + "/");
    if (!hint.run && !(hint.variants || []).some((v) => v.run)) {
        const exes = files.filter((f) => under(f) && /\.(exe|com)$/i.test(f) && !SKIP_PROG.test("\\" + f.split("/").pop()));
        if (exes.length === 1) {
            hint.run = "C:\\" + exes[0].toUpperCase().replace(/\//g, "\\");
            report.guessed.push("run = the only game program in the zip");
        }
    }
    if (!mountedAny && !hint.mount && !(hint.variants || []).some((v) => v.mount)) {
        const imgs = files.filter((f) => under(f) && /\/cds?\//i.test(f) && /\.(cue|iso|ccd|chd)$/i.test(f)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
        if (imgs.length) {
            hint.mount = imgs[0];
            report.guessed.push("mount = first CD image (" + imgs.length + " found)");
        }
    }
}

/** True when ScummVM-compressed sound (.SOF) sits in a C: program's folder or above it, with no original .SOU in the zip */
export function scummvmOnly(files, run) {
    if (!run || !/^C:\\/i.test(run)) return false;
    const segs = run.split(" ")[0].slice(3).replace(/\\/g, "/").toLowerCase().split("/").slice(0, -1);
    const lower = files.map((f) => f.toLowerCase());
    const sou = new Set(lower.filter((f) => f.endsWith(".sou")).map((f) => f.split("/").pop().slice(0, -4)));
    return lower.some((f) => {
        if (!f.endsWith(".sof") || sou.has(f.split("/").pop().slice(0, -4))) return false;
        const dir = f.split("/").slice(0, -1);
        return dir.length <= segs.length && dir.every((d, i) => d === segs[i]);
    });
}

function dropScummvm(hint, files, report) {
    const why = ": ScummVM-only sound files (.SOF without .SOU)";
    if (hint.variants) {
        hint.variants = hint.variants.filter((v) => {
            if (!scummvmOnly(files, v.run || hint.run)) return true;
            report.dropped.push(v.name + why);
            return false;
        });
        if (hint.variants.length === 1) {
            const [v] = hint.variants;
            delete hint.variants;
            if (v.run) hint.run = v.run;
            if (v.mount) hint.mount = v.mount;
            if (v.settings) hint.settings = Object.assign({}, hint.settings, v.settings);
        } else if (!hint.variants.length) {
            delete hint.variants;
            delete hint.run;
        }
    } else if (scummvmOnly(files, hint.run)) {
        report.dropped.push(hint.run + why);
        delete hint.run;
    }
}

/** One game: metadata folder + zip view → { hint, report } */
export function convertGame(meta, folder, game) {
    const report = { folder, guessed: [], dropped: [], effects: [], notes: [] };
    const conf = meta.read(folder + "dosbox.conf");
    if (!conf) {
        report.notes.push("no dosbox.conf");
        return { hint: null, report };
    }
    const { sections, autoexec } = parseConf(conf.toString("latin1"));
    const base = confSettings(sections, report.notes);
    const others = meta.list().filter((f) => f.startsWith(folder) && /^dosbox.+\.conf$/i.test(f.slice(folder.length)));
    if (others.length) report.notes.push("other configs not used: " + others.map((f) => f.slice(folder.length)).join(", "));
    const { branches, notes, firstMount } = runAutoexec(autoexec, game);
    if (branches.some((b) => b.unverified)) report.notes.push("program on D: not checked (inside the CD image)");
    report.notes.push(...notes);
    const cm = autoexec.map((l) => /^@?mount\s+c\s+("[^"]+"|\S+)/i.exec(l)).find((m) => m);
    const cRoot = cm ? exoToZip(cm[1].replace(/"/g, "")) : null;
    const mountedAny = autoexec.some((l) => /^@?imgmount\s/i.test(l)) || branches.some((b) => b.mount);
    let hint = buildHint(base, branches, report) || {};
    if (Object.keys(base).length && !hint.settings && !hint.variants) hint.settings = base;
    fallbacks(hint, game, cRoot, mountedAny, firstMount, report);
    dropScummvm(hint, game.list(), report);
    const { hint: checked, errors } = parseDosLaunch(hint);
    report.notes.push(...errors);
    if (!checked || (!hint.run && !(hint.variants || []).some((v) => v.run))) {
        report.notes.push("no program to start found");
        return { hint: null, report };
    }
    return { hint, report };
}

// ---------- CLI ----------

function parseArgs(argv) {
    const o = { only: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--meta") o.meta = argv[++i];
        else if (a === "--games") o.games = argv[++i];
        else if (a === "--out") o.out = argv[++i];
        else if (a === "--only") o.only.push(argv[++i]);
        else if (a === "--compare") o.compare = argv[++i];
        else if (a === "--dry-run") o.dry = true;
        else throw new Error("unknown argument " + a);
    }
    if (!o.meta || !o.games || (!o.out && !o.dry)) throw new Error("usage: exo-hints.mjs --meta <zip|dir> --games <dir> --out <dir> [--only name] [--compare dir] [--dry-run]");
    return o;
}

function main() {
    const o = parseArgs(process.argv.slice(2));
    const meta = fs.statSync(o.meta).isDirectory() ? openFolder(o.meta) : openZip(o.meta);
    const folders = indexMetadata(meta);
    let zips = fs.readdirSync(o.games).filter((n) => /\.zip$/i.test(n));
    if (o.only.length) zips = zips.filter((n) => o.only.some((x) => x.toLowerCase() === n.toLowerCase() || x.toLowerCase() === n.slice(0, -4).toLowerCase()));
    const report = {};
    let written = 0;
    if (o.out && !o.dry) fs.mkdirSync(o.out, { recursive: true });
    for (const zip of zips) {
        const folder = folders.get(zip.slice(0, -4).toLowerCase());
        if (!folder) {
            report[zip] = { notes: ["not in the eXo metadata"] };
            console.log("--   " + zip + "  (not in eXo metadata)");
            continue;
        }
        const game = openZip(path.join(o.games, zip));
        let res;
        try { res = convertGame(meta, folder, game); } finally { game.close(); }
        report[zip] = res.report;
        const tag = !res.hint ? "none" : res.report.guessed.length ? "gues" : "ok  ";
        console.log(tag + " " + zip + (res.hint ? "  " + JSON.stringify(res.hint) : "  " + res.report.notes.slice(-1)[0]));
        if (o.compare) {
            const hp = path.join(o.compare, zip + ".json");
            if (fs.existsSync(hp)) {
                const hand = parseDosLaunch(JSON.parse(fs.readFileSync(hp, "utf8").replace(/^\uFEFF/, ""))).hint;
                const gen = res.hint ? parseDosLaunch(res.hint).hint : null;
                const starts = (h) => !h ? [] : (h.variants.length ? h.variants.map((v) => [v.run || h.run, v.mount || h.mount]) : [[h.run, h.mount]]);
                const key = (x) => (x[0] || "").toUpperCase() + " | " + (x[1] || "").toLowerCase();
                const hs = new Set(starts(hand).map(key)), gs = new Set(starts(gen).map(key));
                const missing = [...hs].filter((k) => !gs.has(k));
                res.report.compare = missing.length ? "hand-written starts missing: " + missing.join(", ") : "covers every hand-written start";
                console.log("     compare: " + res.report.compare);
            }
        }
        if (res.hint && o.out && !o.dry) {
            fs.writeFileSync(path.join(o.out, zip + ".json"), JSON.stringify(res.hint, null, 2) + "\n");
            written++;
        }
    }
    meta.close();
    if (o.out && !o.dry) fs.writeFileSync(path.join(o.out, "exo-hints-report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(written + " hint(s) written, " + zips.length + " game(s) looked at");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
    try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
