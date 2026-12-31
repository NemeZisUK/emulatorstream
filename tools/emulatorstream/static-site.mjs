#!/usr/bin/env node
// EmulatorStream.js static folder mode: turns a plain game library (one folder per system, like RetroBat/ES-DE/RomM
// layouts) into a static site: library.json + one manifest per game + a list page and a play page.
// The library is only read, never written. Nothing in the output holds game data except optional seek indexes.
//
// node tools/emulatorstream/static-site.mjs build --games DIR --out DIR [options]
//   --games-url URL   where the library is served (default "games/" = next to the site); absolute URL for another host
//   --site-url URL    the site's own URL; only needed for seek indexes when --games-url is on another origin
//   --data-url URL    EmulatorStream.js data folder as seen from the pages (default "data/")
//   --copy-data       copy this repo's data/ folder (loader, cores) into OUT/data
//   --title T         site title (default "Game library")
//   --systems a,b     only these library folders
//   --map F=S[:core]  library folder F is system S (repeatable), e.g. --map mygames=psx  --map cdi=arcade:same_cdi
//   --bios S=URL      BIOS file(s) for system S (repeatable; several URLs comma separated), relative to the site
//   --doom-iwad K=URL IWAD for Doom add-ons, K = doom, doom2, tnt, plutonia, heretic, hexen, strife or chex (repeatable);
//                     IWADs found in the Doom folders (plain .wad or zips holding one) are listed without it
//   --hints DIR       DOS launch hints, library layout: DIR/<folder>/<file>.json (embedded in the manifests)
//   --index-dir DIR   seek indexes, library layout: DIR/<folder>/<archive>.esidx (default OUT/idx)
//   --index-url URL   where --index-dir is served, when it isn't inside OUT
//   --build-index     build missing seek indexes for big zip, 7z, RAR and split archives into --index-dir (reads each
//                     whole archive)
//   --archive-step KIB  restart point spacing for 7z/RAR indexes (default 1024)
//   --hash            add sha1/crc32 to the manifests (slow on big libraries)
//   --no-coi-sw       don't copy coi-sw.js (pages then need COOP/COEP from the server for threaded cores)
//   --force           rebuild every manifest (default: reuse a game's manifest while its files are unchanged)
//   --quiet
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generate, validate } from "./manifest.mjs";
import { parseDosLaunch } from "../../data/src/doslaunch.js";
import { indexWork, indexState, buildOrMark, markNone, isIndexedArchive } from "./seekindex.mjs";
import { isMain } from "./ismain.mjs";
import { fileIwadKind } from "../../data/src/hostprofile.js";
import { KINDS } from "../../data/src/wadinfo.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const TEMPLATES = path.join(HERE, "static-site");
export const LIBRARY_VERSION = 1;

// Library folder name → system (EmulatorStream.js system names, data/src/consts.js). RetroBat/Batocera/ES-DE names,
// RomM slugs and the system names themselves.
const S = (system, extra) => ({ system, ...extra });
export const FOLDER_SYSTEMS = {
    psx: S("psx"), ps1: S("psx"), playstation: S("psx"),
    megacd: S("segaCD"), segacd: S("segaCD"), "sega-cd": S("segaCD"), "mega-cd": S("segaCD"),
    megadrive: S("segaMD"), genesis: S("segaMD"), segamd: S("segaMD"), "sega-genesis": S("segaMD"),
    mastersystem: S("segaMS"), sms: S("segaMS"), segams: S("segaMS"), "sega-master-system": S("segaMS"),
    gamegear: S("segaGG"), gg: S("segaGG"), segagg: S("segaGG"), "game-gear": S("segaGG"),
    sega32x: S("sega32x"), "32x": S("sega32x"), "sega-32x": S("sega32x"),
    saturn: S("segaSaturn"), segasaturn: S("segaSaturn"), "sega-saturn": S("segaSaturn"),
    pcengine: S("pce"), pcenginecd: S("pce"), pce: S("pce"), tg16: S("pce"), "tg-cd": S("pce"),
    turbografx16: S("pce"), "turbografx-16": S("pce"), "turbografx-cd": S("pce"),
    pcfx: S("pcfx"), "pc-fx": S("pcfx"),
    "3do": S("3do"),
    neogeocd: S("neogeocd"), "neo-geo-cd": S("neogeocd"),
    psp: S("psp"),
    amiga: S("amiga"), amiga500: S("amiga"), amiga600: S("amiga"), amiga1200: S("amiga"),
    amigacd32: S("amiga"), "amiga-cd32": S("amiga"), cd32: S("amiga"),
    amigacdtv: S("amiga", { options: { puae_model_cd: "CDTV" } }), "commodore-cdtv": S("amiga", { options: { puae_model_cd: "CDTV" } }),
    cdtv: S("amiga", { options: { puae_model_cd: "CDTV" } }),
    x68000: S("x68000"), "sharp-x68000": S("x68000"),
    x1: S("x1"), "sharp-x1": S("x1"),
    atarist: S("atarist"), "atari-st": S("atarist"),
    msx: S("msx"), msx1: S("msx"), msx2: S("msx"), "msx2+": S("msx"), msx2plus: S("msx"),
    dos: S("dos"), pc: S("dos"),
    cdi: S("arcade", { core: "same_cdi" }), "philips-cd-i": S("arcade", { core: "same_cdi" }),
    nes: S("nes"), famicom: S("nes"),
    snes: S("snes"), sfc: S("snes"), superfamicom: S("snes"),
    gb: S("gb"), gbc: S("gb"),
    gba: S("gba"),
    n64: S("n64"),
    nds: S("nds"),
    atari2600: S("atari2600"), atari5200: S("atari5200"), atari7800: S("atari7800"),
    atari800: S("atari800"), atari8bit: S("atari800"), xegs: S("atari800"),
    lynx: S("lynx"), jaguar: S("jaguar"),
    ngp: S("ngp"), ngpc: S("ngp"),
    wswan: S("ws"), wswanc: S("ws"), ws: S("ws"), wonderswan: S("ws"), "wonderswan-color": S("ws"),
    virtualboy: S("vb"), vb: S("vb"),
    colecovision: S("coleco"), coleco: S("coleco"),
    c64: S("c64"), c128: S("c128"), vic20: S("vic20"), c20: S("vic20"),
    c16: S("plus4"), cplus4: S("plus4"), plus4: S("plus4"), pet: S("pet"),
    intellivision: S("intv"), intv: S("intv"),
    zx81: S("zx81"), "sinclair-zx81": S("zx81"),
    pico8: S("pico8"), "pico-8": S("pico8"), pico: S("pico8"),
    vectrex: S("vectrex"),
    odyssey2: S("odyssey2"), "odyssey-2": S("odyssey2"), videopac: S("odyssey2"), "videopac+": S("odyssey2"),
    channelf: S("channelf"), "channel-f": S("channelf"), "fairchild-channel-f": S("channelf"),
    pokemini: S("pokemini"), "pokemon-mini": S("pokemini"),
    supervision: S("supervision"), "watara-supervision": S("supervision"),
    megaduck: S("megaduck"), "mega-duck": S("megaduck"),
    uzebox: S("uzebox"),
    enterprise: S("enterprise"), ep128: S("enterprise"), "enterprise-64-128": S("enterprise"),
    thomson: S("thomson"), "thomson-mo5": S("thomson"), "thomson-to8": S("thomson"), mo5: S("thomson"), to8: S("thomson"),
    samcoupe: S("samcoupe"), "sam-coupe": S("samcoupe"), sam: S("samcoupe"),
    pc98: S("pc98"), "pc-98": S("pc98"), "pc-9800-series": S("pc98"),
    pc88: S("pc88"), "pc-88": S("pc88"), "pc-8800-series": S("pc88"),
    "3ds": S("3ds"),
    doom: S("doom"), prboom: S("doom"), uzdoom: S("doom"),
    fbneo: S("arcade"), arcade: S("arcade"),
    mame: S("mame")
};

const SYSTEM_NAMES = {
    psx: "PlayStation", segaCD: "Mega CD", segaMD: "Mega Drive", segaMS: "Master System", segaGG: "Game Gear",
    sega32x: "32X", segaSaturn: "Saturn", pce: "PC Engine", pcfx: "PC-FX", "3do": "3DO", neogeocd: "Neo Geo CD",
    psp: "PSP", amiga: "Amiga", x68000: "X68000", atarist: "Atari ST", msx: "MSX", dos: "DOS", arcade: "Arcade",
    nes: "NES", snes: "SNES", gb: "Game Boy", gba: "Game Boy Advance", n64: "Nintendo 64", nds: "Nintendo DS",
    atari2600: "Atari 2600", atari5200: "Atari 5200", atari7800: "Atari 7800", atari800: "Atari 800/XE", lynx: "Lynx", jaguar: "Jaguar",
    ngp: "Neo Geo Pocket", ws: "WonderSwan", vb: "Virtual Boy", coleco: "ColecoVision", c64: "C64", c128: "C128",
    vic20: "VIC-20", plus4: "C16/Plus4", pet: "PET", intv: "Intellivision", zx81: "ZX81", pico8: "PICO-8", vectrex: "Vectrex", odyssey2: "Odyssey² / Videopac", channelf: "Channel F",
    pokemini: "Pokémon Mini", supervision: "Supervision", megaduck: "Mega Duck", uzebox: "Uzebox", enterprise: "Enterprise 64/128",
    thomson: "Thomson MO/TO", samcoupe: "SAM Coupé", pc98: "PC-98", pc88: "PC-88", x1: "Sharp X1", doom: "Doom", "3ds": "Nintendo 3DS", mame: "MAME"
};
const FOLDER_NAMES = { amigacd32: "Amiga CD32", "amiga-cd32": "Amiga CD32", cd32: "Amiga CD32", amigacdtv: "Amiga CDTV",
    "commodore-cdtv": "Amiga CDTV", cdtv: "Amiga CDTV", cdi: "CD-i", "philips-cd-i": "CD-i", gbc: "Game Boy Color",
    pcenginecd: "PC Engine CD", "tg-cd": "PC Engine CD", "turbografx-cd": "PC Engine CD", msx2: "MSX2", "msx2+": "MSX2+",
    msx2plus: "MSX2+", ngpc: "Neo Geo Pocket Color", wswanc: "WonderSwan Color", "wonderswan-color": "WonderSwan Color",
    fbneo: "Arcade (FBNeo)", c16: "C16", cplus4: "Plus/4" };

// Never games: artwork, docs, frontend data, saves, our own sidecars
const SKIP_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".txt", ".nfo", ".diz", ".xml",
    ".pdf", ".md", ".html", ".htm", ".json", ".db", ".dat", ".srm", ".sav", ".state", ".esidx", ".none", ".lnk", ".url",
    ".mp4", ".mkv", ".avi", ".webm", ".mp3", ".ogg", ".ini", ".cfg", ".log", ".keep", ".bak", ".tmp", ".sh", ".bat",
    ".ps1", ".exe", ".dll"]);
const SKIP_DIRS = new Set(["images", "videos", "media", "manuals", "downloaded_images", "downloaded_media", "snap",
    "snaps", "boxart", "covers", "screenshots", "titles", "marquees", "wheel", "fanart", "music"]);
// Files that hold other files: tried first so the files they point at aren't listed as games of their own
const CONTAINER_ORDER = [".m3u", ".cue", ".gdi", ".ccd"];

const toPosix = (p) => p.split(path.sep).join("/");
const naturalSort = (a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");
const isUrl = (u) => /^[a-z][a-z0-9+.-]*:/i.test(u);
const withSlash = (u) => (u.endsWith("/") ? u : u + "/");

function skipName(name, isDir) {
    if (name.startsWith(".") || name.startsWith("_")) return true;
    return isDir ? SKIP_DIRS.has(name.toLowerCase()) : SKIP_EXT.has(path.extname(name).toLowerCase());
}

// "Game (Europe) (Disc 1) (Allies).chd" → "Game (Europe)": everything from the disc tag on is per disc
export function titleOf(name) {
    const base = name.replace(/\.[^./]+$/, "");
    const m = /\s*\((?:Disc|Disk|CD)\s*\d+/i.exec(base);
    return (m ? base.slice(0, m.index) : base).trim() || base;
}

export function parseMap(list = []) {
    const out = {};
    for (const s of list) {
        const m = /^([^=]+)=([A-Za-z0-9_]+)(?::([A-Za-z0-9_]+))?$/.exec(s);
        if (!m) throw new Error(`--map wants FOLDER=SYSTEM[:core], got "${s}"`);
        out[m[1].toLowerCase()] = { system: m[2], ...(m[3] ? { core: m[3] } : {}) };
    }
    return out;
}

export function systemFor(folder, map = {}) {
    const k = folder.toLowerCase();
    return map[k] ?? FOLDER_SYSTEMS[k] ?? null;
}

// Relative URL from the folder `fromDir` to `to` (both site-relative, posix); absolute URLs pass through
function relUrl(fromDir, to) {
    if (isUrl(to) || to.startsWith("/")) return to;
    const r = path.posix.relative(fromDir || ".", to);
    return (r || ".") + (to.endsWith("/") ? "/" : "");
}

function statStamp(full) {
    const st = fs.statSync(full);
    if (!st.isDirectory()) return `${st.size}:${Math.floor(st.mtimeMs)}`;
    let n = 0, size = 0, mt = Math.floor(st.mtimeMs);
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const f = path.join(d, e.name);
            if (e.isDirectory()) walk(f);
            else if (e.isFile()) { const s = fs.statSync(f); n++; size += s.size; mt = Math.max(mt, Math.floor(s.mtimeMs)); }
        }
    };
    walk(full);
    return `d${n}:${size}:${mt}`;
}

// Every game in one library folder: [{ rel (posix, from the folder), full, isDir }]
// A sub folder that holds one game is one entry; one that doesn't is read as a category folder.
export async function findGames(folderPath, o = {}, prefix = "") {
    const games = [], notes = [];
    const dirents = fs.readdirSync(folderPath, { withFileTypes: true }).sort((a, b) => naturalSort(a.name, b.name));
    const files = dirents.filter((d) => d.isFile() && !skipName(d.name, false)).map((d) => d.name);
    const dirs = dirents.filter((d) => d.isDirectory() && !skipName(d.name, true)).map((d) => d.name);
    const claimed = new Set();
    const rank = (n) => { const i = CONTAINER_ORDER.indexOf(path.extname(n).toLowerCase()); return i < 0 ? CONTAINER_ORDER.length : i; };
    for (const name of [...files].sort((a, b) => rank(a) - rank(b) || naturalSort(a, b))) {
        if (claimed.has(name)) continue;
        const full = path.join(folderPath, name);
        let res;
        try { res = await generate([full], { noHash: true, noZipIndex: true }); } catch (e) {
            notes.push(`${prefix}${name}: skipped (${e.message})`);
            continue;
        }
        // Split archives own every part file
        const parts = res.manifest.files.flatMap((f) => (Array.isArray(f.parts) ? f.parts.map((p) => decodeURIComponent(p.url)) : [f.path])).filter((p) => !p.includes("/"));
        if (parts.some((p) => claimed.has(p))) { notes.push(`${prefix}${name}: skipped (shares files with another game)`); continue; }
        for (const p of parts) claimed.add(p);
        games.push({ rel: prefix + name, full, isDir: false, parts: parts.map((p) => path.join(folderPath, p)) });
    }
    for (const name of dirs) {
        const full = path.join(folderPath, name);
        try {
            await generate([full], { noHash: true, noZipIndex: true });
            games.push({ rel: prefix + name, full, isDir: true, parts: [full] });
        } catch (e) {
            if (!/can't tell which file boots|no input files/.test(e.message)) { notes.push(`${prefix}${name}/: skipped (${e.message})`); continue; }
            const sub = await findGames(full, o, prefix + name + "/");
            games.push(...sub.games);
            notes.push(...sub.notes);
        }
    }
    return { games, notes };
}

// Range reads from a local file in the shape of fetch(), for the shared IWAD probe
function fileFetch(full) {
    return async (_url, opts = {}) => {
        const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range ?? "");
        if (!m) return new Response(fs.readFileSync(full), { status: 200 });
        const from = +m[1], len = +m[2] - from + 1;
        const fd = fs.openSync(full, "r");
        try {
            const buf = Buffer.alloc(len);
            const n = fs.readSync(fd, buf, 0, len, from);
            return new Response(buf.subarray(0, n), { status: 206 });
        } finally { fs.closeSync(fd); }
    };
}

// IWADs among a Doom folder's games (plain IWADs, zips holding one, game folders with one): [{ kind, rel }], first per kind
export async function findDoomIwads(games) {
    const files = [];
    for (const g of games) {
        if (!g.isDir) { files.push({ rel: g.rel, full: g.full }); continue; }
        const walk = (d, pre) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => naturalSort(a.name, b.name))) {
                if (e.isDirectory()) walk(path.join(d, e.name), pre + e.name + "/");
                else if (/\.(wad|iwad)$/i.test(e.name)) files.push({ rel: pre + e.name, full: path.join(d, e.name) });
            }
        };
        walk(g.full, g.rel + "/");
    }
    // Full games first: "Ultimate Doom" before "DOOM V1.2"
    files.sort((a, b) => (/ultimate/i.test(b.rel) ? 1 : 0) - (/ultimate/i.test(a.rel) ? 1 : 0));
    const out = [], seen = new Set();
    for (const f of files) {
        if (!/\.(wad|iwad|zip)$/i.test(f.rel)) continue;
        let kind = null;
        try { kind = await fileIwadKind("file:", path.basename(f.rel), fs.statSync(f.full).size, fileFetch(f.full)); } catch { continue; }
        if (!kind || !KINDS.includes(kind) || seen.has(kind)) continue;
        seen.add(kind);
        out.push({ kind, rel: f.rel });
    }
    return out;
}

export function parseDoomIwads(list = []) {
    const out = {};
    for (const s of list) {
        const m = /^([a-z0-9]+)=(.+)$/i.exec(s);
        if (!m || !KINDS.includes(m[1].toLowerCase())) throw new Error(`--doom-iwad wants KIND=URL (KIND one of ${KINDS.join(", ")}), got "${s}"`);
        out[m[1].toLowerCase()] = m[2].trim();
    }
    return out;
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }

function writeIfChanged(file, text) {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return true;
}

function copyDir(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dst, e.name);
        if (e.isDirectory()) copyDir(s, d);
        else if (e.isFile()) {
            const ss = fs.statSync(s), ds = fs.existsSync(d) ? fs.statSync(d) : null;
            if (!ds || ds.size !== ss.size || ds.mtimeMs < ss.mtimeMs) fs.copyFileSync(s, d);
        }
    }
}

export function headerFiles(o) {
    const games = o.gamesUrl;
    const local = !isUrl(games) && !games.startsWith("//");
    const gamePath = local ? "/" + games.replace(/^\.?\//, "") : null;
    const pages = "Cross-Origin-Opener-Policy: same-origin\nCross-Origin-Embedder-Policy: require-corp";
    const gameHeaders = [
        "Cache-Control: no-store",
        "Accept-Ranges: bytes",
        "Access-Control-Allow-Origin: *",
        "Access-Control-Allow-Headers: Range, If-Range, Authorization",
        "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, ETag",
        "Cross-Origin-Resource-Policy: cross-origin"
    ];
    const note = local ? `games under ${gamePath}` : `games are on ${games}: put the game headers on that server`;
    const nginx = [
        "# EmulatorStream.js static site (generated by static-site.mjs). Paths assume the site is at the server root;",
        `# ${note}.`,
        "location / {",
        "    add_header Cross-Origin-Opener-Policy same-origin always;",
        "    add_header Cross-Origin-Embedder-Policy require-corp always;",
        "    add_header Cross-Origin-Resource-Policy same-origin always;",
        "}",
        `location ${gamePath ?? "/games/"} {`,
        "    # nginx answers Range by itself; keep etag on (strong for unmodified static files)",
        "    add_header Cache-Control no-store always;",
        "    add_header Access-Control-Allow-Origin * always;",
        "    add_header Access-Control-Allow-Headers \"Range, If-Range, Authorization\" always;",
        "    add_header Access-Control-Expose-Headers \"Content-Range, Content-Length, Accept-Ranges, ETag\" always;",
        "    add_header Cross-Origin-Resource-Policy cross-origin always;",
        "    if ($request_method = OPTIONS) { return 204; }",
        "}",
        ""
    ].join("\n");
    const caddy = [
        "# EmulatorStream.js static site (generated by static-site.mjs); goes inside your site block.",
        `# ${note}.`,
        "header {",
        "    Cross-Origin-Opener-Policy same-origin",
        "    Cross-Origin-Embedder-Policy require-corp",
        "}",
        `@games path ${(gamePath ?? "/games/") + "*"}`,
        "header @games {",
        ...gameHeaders.map((h) => "    " + h.replace(": ", " ").replace(/^(\S+) (.*,.*)$/, "$1 \"$2\"")),
        "}",
        "file_server",
        ""
    ].join("\n");
    const apache = [
        "# EmulatorStream.js static site (generated by static-site.mjs); needs mod_headers. Copy to the site folder as .htaccess.",
        `# ${note}; for the games folder put the second block in its own .htaccess there.`,
        "Header always set Cross-Origin-Opener-Policy \"same-origin\"",
        "Header always set Cross-Origin-Embedder-Policy \"require-corp\"",
        "",
        "# --- games folder ---",
        ...gameHeaders.map((h) => { const [k, v] = h.split(": "); return `# Header always set ${k} "${v}"`; }),
        ""
    ].join("\n");
    const netlify = [
        "# EmulatorStream.js static site (Netlify / Cloudflare Pages _headers, generated by static-site.mjs)",
        "/*",
        ...pages.split("\n").map((h) => "  " + h),
        ...(local ? [`${gamePath}*`, ...gameHeaders.map((h) => "  " + h)] : []),
        ""
    ].join("\n");
    return { "server-headers/nginx.conf": nginx, "server-headers/Caddyfile": caddy, "server-headers/apache.htaccess": apache, "_headers": netlify };
}

export async function build(o) {
    if (!o.games || !o.out) throw new Error("build needs --games DIR and --out DIR");
    const gamesDir = path.resolve(o.games), out = path.resolve(o.out);
    if (!fs.statSync(gamesDir).isDirectory()) throw new Error(`not a folder: ${gamesDir}`);
    const rel = path.relative(gamesDir, out);
    if (!rel || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error("--out must not be inside the game library (the library is never written)");
    const gamesUrl = withSlash(o.gamesUrl ?? "games/");
    const dataUrl = withSlash(o.dataUrl ?? "data/");
    const map = parseMap(o.map);
    const only = o.systems ? new Set(String(o.systems).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) : null;
    const indexDir = path.resolve(o.indexDir ?? path.join(out, "idx"));
    const idxRel = path.relative(out, indexDir);
    const indexInOut = !idxRel.startsWith("..") && !path.isAbsolute(idxRel);
    const indexUrl = o.indexUrl ? withSlash(o.indexUrl) : indexInOut ? withSlash(toPosix(idxRel) || ".") : null;
    const hintsDir = o.hints ? path.resolve(o.hints) : null;
    const bios = {};
    for (const s of o.bios ?? []) {
        const i = s.indexOf("=");
        if (i <= 0) throw new Error(`--bios wants SYSTEM=URL[,URL], got "${s}"`);
        const urls = s.slice(i + 1).split(",").map((u) => u.trim()).filter(Boolean);
        bios[s.slice(0, i)] = urls.length === 1 ? urls[0] : urls;
    }
    const doomGiven = parseDoomIwads(o.doomIwad);
    const log = o.quiet ? () => {} : (s) => console.log(s);
    const notes = [];

    const old = o.force ? null : readJson(path.join(out, "library.json"));
    const oldById = new Map((old?.games ?? []).map((g) => [g.id, g]));

    const library = { emulatorstream: LIBRARY_VERSION, title: o.title ?? "Game library", generated: new Date().toISOString(),
        dataUrl, coiServiceWorker: o.noCoiSw ? null : "coi-sw.js", bios, doomIwads: {}, systems: [], games: [] };
    if (Object.keys(doomGiven).length) library.doomIwads.doom = { ...doomGiven };
    const counts = { games: 0, reused: 0, written: 0, hints: 0, indexes: 0, built: 0 };
    const folders = fs.readdirSync(gamesDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !skipName(d.name, true))
        .map((d) => d.name).sort(naturalSort);
    const manifestNames = new Set();

    for (const folder of folders) {
        if (only && !only.has(folder.toLowerCase())) continue;
        const sys = systemFor(folder, map);
        if (!sys) { if (!only) notes.push(`${folder}/: no system for this folder name (use --map ${folder}=SYSTEM)`); else notes.push(`${folder}/: unknown system`); continue; }
        const { games, notes: fnotes } = await findGames(path.join(gamesDir, folder), o);
        notes.push(...fnotes.map((n) => `${folder}/${n}`));
        if (!games.length) continue;
        library.systems.push({ folder, system: sys.system, name: FOLDER_NAMES[folder.toLowerCase()] ?? SYSTEM_NAMES[sys.system] ?? folder, count: games.length });
        log(`${folder}: ${games.length} game(s)`);
        if (sys.system === "doom") {
            const found = {};
            for (const f of await findDoomIwads(games)) found[f.kind] = gamesUrl + encodePath(`${folder}/${f.rel}`);
            if (Object.keys(found).length || Object.keys(doomGiven).length) library.doomIwads[folder] = { ...found, ...doomGiven };
        }

        for (const g of games) {
            const id = `${folder}/${g.rel}`;
            let mfile = `manifests/${folder}/${g.rel.replace(/\.[^./]+$/, "")}.json`;
            if (g.isDir) mfile = `manifests/${folder}/${g.rel}.json`;
            while (manifestNames.has(mfile.toLowerCase())) mfile = mfile.replace(/\.json$/, "_.json");
            manifestNames.add(mfile.toLowerCase());
            const mDir = path.posix.dirname(mfile);
            const gameDirRel = g.isDir ? id : path.posix.dirname(id);
            const base = relUrl(mDir, gamesUrl + encodePath(gameDirRel) + "/");
            const hintFile = hintsDir ? path.join(hintsDir, folder, ...g.rel.split("/")) + ".json" : null;
            const hintText = hintFile && fs.existsSync(hintFile) ? fs.readFileSync(hintFile, "utf8") : null;
            // Seek indexes: <index-dir>/<folder>/<sub path>/<archive>.esidx for zip, 7z, RAR and split archives (first part)
            const idxFolder = path.join(indexDir, folder, ...path.posix.dirname(g.rel).split("/").filter((p) => p !== "."));
            const idxFile = !g.isDir && isIndexedArchive(path.basename(g.full)) ? path.join(idxFolder, path.basename(g.full) + ".esidx") : null;
            if (idxFile && o.buildIndex && indexState(g.full, idxFile) === "missing") {
                try {
                    if ((await indexWork(g.full)).count) {
                        log(`  indexing ${id} ...`);
                        if (await buildOrMark(g.full, idxFile, { quiet: true, archiveStepKiB: o.archiveStep ? +o.archiveStep : undefined })) counts.built++;
                    } else markNone(g.full, idxFile);
                } catch (e) { notes.push(`${id}: no seek index (${e.message})`); }
            }
            const idxStamp = idxFile && fs.existsSync(idxFile) ? statStamp(idxFile) : "";
            const entry = { id, title: titleOf(path.posix.basename(g.rel)), system: sys.system, folder, manifest: mfile };
            const stamp = [g.parts.map(statStamp).join(","), hintText ?? "", idxStamp, base, indexUrl ?? "", o.hash ? "h" : "",
                entry.title, sys.system, sys.core ?? ""].join("|");
            const prev = oldById.get(id);
            counts.games++;
            if (sys.core) entry.core = sys.core;
            if (sys.options) entry.options = sys.options;
            if (prev && prev.stamp === stamp && prev.manifest === mfile && fs.existsSync(path.join(out, mfile))) {
                Object.assign(entry, { size: prev.size, discs: prev.discs, hint: prev.hint, index: prev.index, stamp });
                library.games.push(entry);
                counts.reused++;
                if (entry.hint) counts.hints++;
                if (entry.index) counts.indexes++;
                continue;
            }
            const gen = { noHash: !o.hash, id, title: entry.title, system: sys.system, base };
            if (sys.core) gen.core = sys.core;
            if (idxStamp) {
                if (!indexUrl) throw new Error(`seek indexes in ${indexDir} (outside --out) need --index-url`);
                gen.indexDir = idxFolder;
                // Index URLs resolve against the manifest's base (the game's folder)
                const idxSite = indexUrl + encodePath(gameDirRel) + "/";
                if (isUrl(idxSite) || idxSite.startsWith("/")) gen.indexUrl = idxSite;
                else if (isUrl(gamesUrl) || gamesUrl.startsWith("/")) {
                    if (!o.siteUrl) throw new Error("seek indexes with an absolute --games-url need --site-url (or an absolute --index-url)");
                    gen.indexUrl = new URL(idxSite, withSlash(o.siteUrl)).href;
                } else gen.indexUrl = path.posix.relative(gamesUrl + encodePath(gameDirRel), idxSite) + "/";
            }
            const { manifest, warnings } = await generate([g.full], gen);
            for (const w of warnings) if (!/sibling disc/.test(w)) notes.push(`${id}: ${w}`);
            if (hintText) {
                try {
                    const h = JSON.parse(hintText);
                    if (!parseDosLaunch(h)) throw new Error("not a valid DOS launch hint");
                    manifest.dosLaunch = h;
                    entry.hint = true;
                    counts.hints++;
                } catch (e) { notes.push(`${id}: hint ignored (${e.message})`); }
            }
            const { errors } = validate(manifest);
            if (errors.length) { notes.push(`${id}: skipped, manifest invalid (${errors.join("; ")})`); counts.games--; continue; }
            entry.size = manifest.files.filter((f) => f.role !== "support").reduce((n, f) => n + f.size, 0);
            if (manifest.discs?.length > 1) entry.discs = manifest.discs.length;
            if (manifest.files.some((f) => /\.esidx$/i.test(f.path))) { entry.index = true; counts.indexes++; }
            entry.stamp = stamp;
            if (writeIfChanged(path.join(out, mfile), JSON.stringify(manifest, null, 2) + "\n")) counts.written++;
            library.games.push(entry);
        }
    }

    // Manifests of games that are gone
    const keep = new Set(library.games.map((g) => g.manifest));
    for (const g of old?.games ?? []) {
        if (!keep.has(g.manifest) && typeof g.manifest === "string" && g.manifest.startsWith("manifests/")) fs.rmSync(path.join(out, g.manifest), { force: true });
    }

    fs.mkdirSync(out, { recursive: true });
    writeIfChanged(path.join(out, "library.json"), JSON.stringify(library, null, 1) + "\n");
    for (const name of ["index.html", "play.html", "site.css", "site.js"]) {
        writeIfChanged(path.join(out, name), fs.readFileSync(path.join(TEMPLATES, name), "utf8"));
    }
    if (!o.noCoiSw) writeIfChanged(path.join(out, "coi-sw.js"), fs.readFileSync(path.join(REPO, "data", "coi-sw.js"), "utf8"));
    for (const [name, text] of Object.entries(headerFiles({ gamesUrl }))) writeIfChanged(path.join(out, name), text);
    if (o.copyData) {
        if (dataUrl !== "data/") notes.push("--copy-data copies into OUT/data, but --data-url points elsewhere");
        copyDir(path.join(REPO, "data"), path.join(out, "data"));
    } else if (!isUrl(dataUrl) && !dataUrl.startsWith("/") && !fs.existsSync(path.join(out, dataUrl, "loader.js"))) {
        notes.push(`${dataUrl}loader.js isn't in the output: serve the EmulatorStream.js data folder there, or use --copy-data`);
    }
    return { library, counts, notes, out };
}

// ---------- CLI ----------

async function main(argv) {
    const [cmd, ...rest] = argv;
    const o = { map: [], bios: [], doomIwad: [] };
    const valued = new Set(["--games", "--out", "--games-url", "--site-url", "--data-url", "--title", "--systems", "--hints", "--index-dir", "--index-url", "--archive-step"]);
    const repeat = { "--map": "map", "--bios": "bios", "--doom-iwad": "doomIwad" };
    const camel = (a) => a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (repeat[a]) o[repeat[a]].push(rest[++i]);
        else if (valued.has(a)) o[camel(a)] = rest[++i];
        else if (a.startsWith("--")) o[camel(a)] = true;
        else throw new Error(`unexpected argument: ${a}`);
    }
    if (cmd !== "build") {
        console.error("usage: static-site.mjs build --games DIR --out DIR [options]  (see the header of this file)");
        return 2;
    }
    const t0 = Date.now();
    const { counts, notes, out } = await build(o);
    for (const n of notes) console.error(`note: ${n}`);
    console.log(`${counts.games} games (${counts.written} manifests written, ${counts.reused} unchanged), ${counts.hints} DOS hints, `
        + `${counts.indexes} seek indexes${counts.built ? ` (${counts.built} built)` : ""} → ${out} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return 0;
}

if (isMain(import.meta.url)) {
    main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
