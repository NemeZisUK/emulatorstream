// Doom-engine add-on (PWAD) inspection: which IWAD does an add-on need?
// Pure functions, no DOM, no game data shipped. The host's own IWADs can be passed in
// (iwadInventory) so textures/flats are compared against the real files at run time.
//
// Detection, strongest first:
//   1. explicit: ZDoom GAMEINFO lump/file `IWAD = "doom2.wad"`, idgames .txt `Game:` / `IWAD Needed:`, host hint
//   2. map names: MAPxx = Doom II family (Hexen when the maps are Hexen format with Hexen things),
//      ExMy = Doom / Heretic, E4/E5 = Ultimate Doom or Heretic: Shadow of the Serpent Riders
//   3. THINGS types (Doom vs Heretic monsters, Hexen classes)
//   4. textures/flats used vs each host IWAD's own lists (TEXTURE1/2 + flats) -> the IWAD that has them all
//
// Kinds used everywhere here: doom (registered/Ultimate), doom2, tnt, plutonia, heretic, hexen, strife, chex.

export const KINDS = ["doom", "doom2", "tnt", "plutonia", "heretic", "hexen", "strife", "chex"];

// What the player sees ("This add-on needs …")
export const KIND_TITLES = {
    doom: "The Ultimate Doom",
    doom2: "Doom II",
    tnt: "Final Doom: TNT Evilution",
    plutonia: "Final Doom: The Plutonia Experiment",
    heretic: "Heretic",
    hexen: "Hexen",
    strife: "Strife",
    chex: "Chex Quest",
};

// Usual file names per kind (lower case, first = canonical). Freedoom counts as a stand-in, last.
export const KIND_FILES = {
    doom: ["doom.wad", "doomu.wad", "doom1.wad", "freedoom1.wad"],
    doom2: ["doom2.wad", "doom2f.wad", "freedoom2.wad"],
    tnt: ["tnt.wad"],
    plutonia: ["plutonia.wad"],
    heretic: ["heretic.wad", "heretic1.wad"],
    hexen: ["hexen.wad"],
    strife: ["strife1.wad", "strife.wad"],
    chex: ["chex.wad"],
};

// IWAD file names a host may hold (plain files or zip members) → kind
export const IWAD_FILES = {
    "doom.wad": "doom", "doomu.wad": "doom", "doom1.wad": "doom", "doom2.wad": "doom2", "tnt.wad": "tnt",
    "plutonia.wad": "plutonia", "heretic.wad": "heretic", "heretic1.wad": "heretic", "hexen.wad": "hexen",
    "strife1.wad": "strife", "strife0.wad": "strife", "chex.wad": "chex", "freedoom1.wad": "doom", "freedoom2.wad": "doom2"
};

// Which IWADs can run content made for a kind, best first (Doom II maps run on TNT/Plutonia too).
const FAMILY = {
    doom: ["doom"],
    doom2: ["doom2", "plutonia", "tnt"],
    tnt: ["tnt"],
    plutonia: ["plutonia"],
    heretic: ["heretic"],
    hexen: ["hexen"],
    strife: ["strife"],
    chex: ["chex"],
};

const MAP_LUMPS = new Set(["THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS",
    "REJECT", "BLOCKMAP", "BEHAVIOR", "SCRIPTS", "TEXTMAP", "ZNODES", "DIALOGUE", "ENDMAP", "LEAFS", "LIGHTS", "MACROS",
    "GL_VERT", "GL_SEGS", "GL_SSECT", "GL_NODES", "GL_PVS"]);

// ---------------------------------------------------------------- WAD reading

const asBytes = (b) => (b instanceof Uint8Array ? b : b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null);

function name8(bytes, at) {
    let s = "";
    for (let j = 0; j < 8; j++) {
        const c = bytes[at + j];
        if (!c) break;
        s += String.fromCharCode(c);
    }
    return s.toUpperCase();
}

const latin1 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return s;
};

// Returns { type: "IWAD"|"PWAD", lumps: [{ name, offset, size }], bytes } or null when it isn't a sane WAD.
export function readWad(input) {
    const bytes = asBytes(input);
    if (!bytes || bytes.length < 12) return null;
    const type = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (type !== "IWAD" && type !== "PWAD") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getInt32(4, true), dir = view.getInt32(8, true);
    if (count < 0 || count > 65536 || dir < 12 || dir + count * 16 > bytes.length) return null;
    const lumps = [];
    for (let i = 0; i < count; i++) {
        const e = dir + i * 16;
        const offset = view.getInt32(e, true), size = view.getInt32(e + 4, true);
        const ok = size >= 0 && offset >= 0 && offset + size <= bytes.length;
        lumps.push({ name: name8(bytes, e + 8), offset: ok ? offset : 0, size: ok ? size : 0 });
    }
    return { type, lumps, bytes };
}

export const lumpBytes = (wad, lump) => wad.bytes.subarray(lump.offset, lump.offset + lump.size);
const findLump = (wad, name) => wad.lumps.find((l) => l.name === name);

// Map markers = a lump followed by THINGS (binary map) or TEXTMAP (UDMF)
export function listMaps(wad) {
    const maps = [];
    const L = wad.lumps;
    for (let i = 0; i + 1 < L.length; i++) {
        const next = L[i + 1].name;
        if (next !== "THINGS" && next !== "TEXTMAP") continue;
        if (MAP_LUMPS.has(L[i].name)) continue;
        const map = { name: L[i].name, format: next === "TEXTMAP" ? "udmf" : "doom", lumps: {} };
        for (let j = i + 1; j < L.length && MAP_LUMPS.has(L[j].name); j++) {
            if (map.lumps[L[j].name]) break;
            map.lumps[L[j].name] = L[j];
            if (L[j].name === "ENDMAP") break;
        }
        if (map.format === "doom" && map.lumps.BEHAVIOR) map.format = "hexen";
        maps.push(map);
    }
    return maps;
}

// ---------------------------------------------------------------- explicit hints

const NAME_KIND = [
    [/\bfreedoom\s*(phase\s*)?2|freedoom2/i, "doom2"],
    [/\bfreedoom\s*(phase\s*)?1|freedoom1/i, "doom"],
    [/plutonia/i, "plutonia"],
    [/\btnt\b|evilution/i, "tnt"],
    [/heretic|shadow of the serpent/i, "heretic"],
    [/hexen/i, "hexen"],
    [/strife/i, "strife"],
    [/chex/i, "chex"],
    [/\bdoom\s*(2|ii)\b|doom2/i, "doom2"],
    [/ultimate\s*doom|doomu|\bdoom\s*(1|i)?\b|doom1|doom\.wad/i, "doom"],
];

// "doom2.wad" / "Doom II" / "TNT" -> kind; "Final Doom" -> "final" (tnt or plutonia); unknown -> null
export function kindFromName(text) {
    const t = String(text || "").trim();
    if (!t) return null;
    if (/final\s*doom/i.test(t) && !/plutonia|tnt|evilution|\bdoom\s*(2|ii)\b|doom2/i.test(t)) return "final";
    for (const [re, kind] of NAME_KIND) if (re.test(t)) return kind;
    return null;
}

// ZDoom GAMEINFO: IWAD = "doom2.wad", LOAD = "a.pk3", "b.pk3"
export function parseGameinfo(text) {
    const out = { iwad: null, load: [] };
    for (const raw of String(text || "").split(/\r?\n/)) {
        const line = raw.replace(/\/\/.*$/, "");
        const m = /^\s*(\w+)\s*=\s*(.+?)\s*$/.exec(line);
        if (!m) continue;
        const key = m[1].toUpperCase();
        const vals = [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
        if (key === "IWAD" && vals[0]) out.iwad = vals[0];
        else if (key === "LOAD") out.load.push(...vals);
    }
    return out;
}

// idgames text file: "Game : DOOM2", "IWAD Needed : DOOM2.WAD", "Required IWAD: Plutonia"
// Only these labelled lines count (a free-text "game, make use of" must not match).
export function parseIdgamesTxt(text) {
    const lines = [];
    for (const raw of String(text || "").split(/\r?\n/)) {
        const m = /^\s*(game|iwad(?:\s*needed)?|required\s*iwad|iwad\s*required)\s*:\s*(.+?)\s*$/i.exec(raw);
        if (m) lines.push({ label: m[1].toLowerCase().replace(/\s+/g, " "), value: m[2] });
    }
    for (const l of lines) {
        if (!/^game$/.test(l.label)) {
            const k = kindFromName(l.value);
            if (k) return { kind: k, from: l.label, value: l.value };
        }
    }
    for (const l of lines) {
        const k = kindFromName(l.value);
        if (k) return { kind: k, from: l.label, value: l.value };
    }
    return null;
}

// ---------------------------------------------------------------- THINGS + textures

// Monster types that settle Doom vs Heretic on ExMy maps (the numbers overlap a lot, these don't).
const DOOM_ONLY = new Set([3001, 3002, 3003, 3004, 3005, 3006]);
// In ExMy maps Doom 1 never has these, Heretic does (gargoyle, golem, knight, weredragon, sabreclaw, ophidian…)
const HERETIC_EXMY = new Set([64, 65, 66, 68, 69, 70, 90, 92]);
// Doom II-only monsters/items
const DOOM2_ONLY = new Set([64, 65, 66, 67, 68, 69, 71, 82, 83, 84, 88, 89]);
// Hexen-only (ettin, centaur, slaughtaur, bishop, stalkers, afrit, wendigo, reiver, wyvern, heresiarch, Korax…)
const HEXEN_ONLY = new Set([10030, 107, 115, 114, 120, 121, 8080, 8020, 34, 10011, 254, 10080, 10100, 10101, 10102, 10200]);

function mapThings(wad, map) {
    if (map.format === "udmf") {
        const t = map.lumps.TEXTMAP ? latin1(lumpBytes(wad, map.lumps.TEXTMAP)) : "";
        const types = [];
        for (const m of t.matchAll(/thing\s*(?:\/\/[^\n]*)?\s*\{([^}]*)\}/gi)) {
            const ty = /\btype\s*=\s*(\d+)/i.exec(m[1]);
            if (ty) types.push(+ty[1]);
        }
        return types;
    }
    const l = map.lumps.THINGS;
    if (!l) return [];
    const b = lumpBytes(wad, l);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const size = map.format === "hexen" ? 20 : 10, at = map.format === "hexen" ? 10 : 6;
    const types = [];
    for (let o = 0; o + size <= b.length; o += size) types.push(v.getUint16(o + at, true));
    return types;
}

function mapTextures(wad, map, tex, flats) {
    if (map.format === "udmf") {
        const t = map.lumps.TEXTMAP ? latin1(lumpBytes(wad, map.lumps.TEXTMAP)) : "";
        for (const m of t.matchAll(/\b(texture(?:top|bottom|middle)|texture(?:floor|ceiling))\s*=\s*"([^"]*)"/gi)) {
            const n = m[2].toUpperCase();
            if (!n || n === "-") continue;
            (/floor|ceiling/i.test(m[1]) ? flats : tex).add(n);
        }
        return;
    }
    const sd = map.lumps.SIDEDEFS, se = map.lumps.SECTORS;
    if (sd) {
        const b = lumpBytes(wad, sd);
        for (let o = 0; o + 30 <= b.length; o += 30)
            for (const at of [4, 12, 20]) {
                const n = name8(b, o + at);
                if (n && n !== "-") tex.add(n);
            }
    }
    if (se) {
        const b = lumpBytes(wad, se);
        for (let o = 0; o + 26 <= b.length; o += 26) {
            for (const at of [4, 12]) {
                const n = name8(b, o + at);
                if (n) flats.add(n);
            }
        }
    }
}

// Texture names defined in TEXTURE1/TEXTURE2 (Doom/Heretic/Hexen layout; Strife's short form works too for names)
function textureNames(wad, out) {
    for (const lump of wad.lumps) {
        if (lump.name !== "TEXTURE1" && lump.name !== "TEXTURE2") continue;
        const b = lumpBytes(wad, lump);
        if (b.length < 4) continue;
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        const n = v.getInt32(0, true);
        if (n < 0 || 4 + n * 4 > b.length) continue;
        for (let i = 0; i < n; i++) {
            const off = v.getInt32(4 + i * 4, true);
            if (off >= 0 && off + 8 <= b.length) out.add(name8(b, off));
        }
    }
    return out;
}

// Flats between F_START/F_END (also FF_START/FF_END, F1_/F2_ markers inside)
function flatNames(wad, out) {
    let inside = false;
    for (const lump of wad.lumps) {
        const n = lump.name;
        if (n === "F_START" || n === "FF_START") { inside = true; continue; }
        if (n === "F_END" || n === "FF_END") { inside = false; continue; }
        if (inside && lump.size > 0) out.add(n);
    }
    return out;
}

// What a host IWAD offers: kind (by its lumps) + texture and flat names. Read at run time from the host's own file.
export function iwadInventory(input, kindHint) {
    const wad = input && input.lumps ? input : readWad(input);
    if (!wad) return null;
    const names = new Set(wad.lumps.map((l) => l.name));
    let kind = kindHint || null;
    if (!kind) {
        if (names.has("MAP01") && (names.has("SCRIPT00") || names.has("ENDSTRF"))) kind = "strife";
        else if (names.has("MAP01") && names.has("BEHAVIOR") && !names.has("D_RUNNIN")) kind = "hexen";
        else if (names.has("MAP01") && names.has("D_RUNNIN")) kind = "doom2"; // TNT/Plutonia look the same: name/host key says which
        else if (names.has("E1M1") && names.has("MUS_E1M1")) kind = "heretic";
        else if (names.has("E1M1") && names.has("D_E1M1")) kind = names.has("W94_1") || names.has("CHEXMAP") ? "chex" : "doom";
    }
    return {
        kind,
        maps: new Set(listMaps(wad).map((m) => m.name)),
        textures: textureNames(wad, new Set()),
        flats: flatNames(wad, new Set()),
    };
}

// Same as iwadInventory, from a WAD directory + only its TEXTURE1/TEXTURE2 lumps (fetched by Range).
// lumps: [{ name, offset, size }]; textureLumps: { TEXTURE1: bytes, TEXTURE2: bytes }
export function inventoryFromParts(lumps, textureLumps, kindHint) {
    const parts = [];
    let total = 0;
    const out = lumps.map((l) => {
        const data = textureLumps && asBytes(textureLumps[l.name]);
        if (!data || (l.name !== "TEXTURE1" && l.name !== "TEXTURE2")) return { name: l.name, offset: 0, size: l.size };
        parts.push(data);
        total += data.length;
        return { name: l.name, offset: total - data.length, size: data.length };
    });
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.length; }
    return iwadInventory({ type: "IWAD", lumps: out, bytes }, kindHint);
}

// Directory of a WAD from its 12-byte header + the directory bytes: { type, count, dirOffset } / lumps
export function wadHeader(bytes) {
    const b = asBytes(bytes);
    if (!b || b.length < 12) return null;
    const type = String.fromCharCode(b[0], b[1], b[2], b[3]);
    if (type !== "IWAD" && type !== "PWAD") return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const count = v.getInt32(4, true), dirOffset = v.getInt32(8, true);
    if (count < 0 || count > 65536 || dirOffset < 12) return null;
    return { type, count, dirOffset };
}
export function wadDirectory(bytes, count) {
    const b = asBytes(bytes);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const lumps = [];
    for (let i = 0; i < count && (i + 1) * 16 <= b.length; i++) {
        lumps.push({ offset: v.getInt32(i * 16, true), size: v.getInt32(i * 16 + 4, true), name: name8(b, i * 16 + 8) });
    }
    return lumps;
}

// ---------------------------------------------------------------- analysis

// Inspect one PWAD: maps, things, textures it needs (minus the ones it defines itself), lumps of note.
export function inspectPwad(input) {
    const wad = input && input.lumps ? input : readWad(input);
    if (!wad) return null;
    const maps = listMaps(wad);
    const things = new Set(), tex = new Set(), flats = new Set();
    for (const m of maps) {
        for (const t of mapThings(wad, m)) things.add(t);
        mapTextures(wad, m, tex, flats);
    }
    const ownTextures = textureNames(wad, new Set()), ownFlats = flatNames(wad, new Set());
    for (const n of ownTextures) tex.delete(n);
    for (const n of ownFlats) flats.delete(n);
    const lumpNames = new Set(wad.lumps.map((l) => l.name));
    const gi = findLump(wad, "GAMEINFO");
    return {
        type: wad.type,
        maps,
        mapNames: maps.map((m) => m.name),
        things,
        textures: tex,
        flats,
        ownTextures,
        ownFlats,
        playpal: lumpNames.has("PLAYPAL"),
        gameinfo: gi ? parseGameinfo(latin1(lumpBytes(wad, gi))) : null,
        // a full game of its own (palette + colormap + textures + flats), not just a palette swap
        complete: lumpNames.has("PLAYPAL") && lumpNames.has("COLORMAP") && lumpNames.has("PNAMES") && lumpNames.has("TEXTURE1") && ownFlats.size > 0,
        zscript: lumpNames.has("ZSCRIPT"),
        decorate: lumpNames.has("DECORATE"),
        dehacked: lumpNames.has("DEHACKED"),
        umapinfo: lumpNames.has("UMAPINFO"),
        zmapinfo: lumpNames.has("ZMAPINFO") || lumpNames.has("MAPINFO"),
    };
}

// Guess kind from map names + formats + things. Returns { kind, alts, reason } or null.
function kindFromMaps(info) {
    const names = info.mapNames;
    if (!names.length) return null;
    const exmy = names.map((n) => /^E(\d)M(\d+)$/.exec(n)).filter(Boolean);
    const mapxx = names.filter((n) => /^MAP\d\d$/.test(n));
    const hexenFmt = info.maps.some((m) => m.format === "hexen");
    let hexenThings = 0, doomOnly = 0, hereticOnly = 0, doom2Only = 0;
    for (const t of info.things) {
        if (HEXEN_ONLY.has(t)) hexenThings++;
        if (DOOM_ONLY.has(t)) doomOnly++;
        if (HERETIC_EXMY.has(t)) hereticOnly++;
        if (DOOM2_ONLY.has(t)) doom2Only++;
    }
    if (mapxx.length >= exmy.length && mapxx.length) {
        if (hexenFmt && hexenThings && !doomOnly) return { kind: "hexen", alts: [], reason: "Hexen-format MAPxx maps with Hexen monsters" };
        return { kind: "doom2", alts: ["plutonia", "tnt"], reason: "MAPxx maps" + (hexenFmt ? " (ZDoom Hexen-format)" : "") };
    }
    if (exmy.length) {
        const maxEp = Math.max(...exmy.map((m) => +m[1]));
        const heretic = hereticOnly > 0 && doomOnly === 0;
        if (heretic) return { kind: "heretic", alts: [], reason: "ExMy maps with Heretic monsters" + (maxEp >= 4 ? " (E" + maxEp + " = Shadow of the Serpent Riders)" : ""), ultimate: maxEp >= 4 };
        if (doomOnly > 0 || doom2Only === 0) return { kind: "doom", alts: [], reason: "ExMy maps" + (maxEp >= 4 ? " (E" + maxEp + " = The Ultimate Doom)" : ""), ultimate: maxEp >= 4 };
        return { kind: "doom", alts: ["heretic"], reason: "ExMy maps (Doom or Heretic, unsure)", ultimate: maxEp >= 4 };
    }
    return null;
}

// How well each host IWAD covers the textures/flats an add-on uses. Lower missing = better.
export function scoreIwads(info, inventories) {
    const out = [];
    for (const [key, inv] of Object.entries(inventories || {})) {
        if (!inv) continue;
        let missing = 0;
        const examples = [];
        for (const n of info.textures) if (!inv.textures.has(n)) { missing++; if (examples.length < 5) examples.push(n); }
        for (const n of info.flats) if (!inv.flats.has(n)) { missing++; if (examples.length < 5) examples.push(n); }
        out.push({ key, kind: inv.kind || key, missing, examples });
    }
    return out.sort((a, b) => a.missing - b.missing);
}

/**
 * Work out which IWAD an add-on needs.
 * files: [{ name, bytes }] (the add-on's wads, .deh/.bex, .txt, GAMEINFO text), in archive order.
 * opts.inventories: { kind|key: iwadInventory(...) } of the IWADs the host has (optional).
 * opts.hint: kind the host/manifest says (wins over everything).
 * Returns { kind, alts, ambiguous, confidence, reasons[], bundledIwad, pwads[], dehs[], others[], ultimate, standalone,
 *           features[] (pk3, zscript, decorate, dehacked, umapinfo, mapinfo, udmf, hexen-maps) }.
 */
export function detectIwad(files, opts = {}) {
    const reasons = [];
    const res = { kind: null, alts: [], ambiguous: false, confidence: "none", reasons, bundledIwad: null, pwads: [], dehs: [], others: [], ultimate: false, standalone: false, features: [] };
    const infos = [];
    let txtHint = null, gameinfo = null;
    for (const f of files || []) {
        const name = String(f.name || "");
        const base = name.slice(name.replace(/\\/g, "/").lastIndexOf("/") + 1);
        const ext = (/\.([^.]+)$/.exec(base) || [, ""])[1].toLowerCase();
        const bytes = asBytes(f.bytes);
        if (ext === "deh" || ext === "bex") { res.dehs.push(name); continue; }
        if (/^gameinfo(\.txt)?$/i.test(base) && bytes) { gameinfo = parseGameinfo(latin1(bytes)); continue; }
        if (ext === "txt" && bytes) {
            const h = parseIdgamesTxt(latin1(bytes.subarray(0, 65536)));
            if (h && !txtHint) txtHint = { ...h, file: name };
            continue;
        }
        const wad = bytes ? readWad(bytes) : null;
        if (!wad) { res.others.push(name); continue; }
        if (wad.type === "IWAD" && !res.bundledIwad) {
            const byName = kindFromName(base);
            const inv = iwadInventory(wad, byName && byName !== "final" ? byName : null);
            res.bundledIwad = { name, kind: inv && inv.kind, inventory: inv };
            continue;
        }
        const info = inspectPwad(wad);
        res.pwads.push(name);
        infos.push(info);
        if (info.gameinfo && info.gameinfo.iwad && !gameinfo) gameinfo = info.gameinfo;
    }
    if (infos.some((i) => i.complete) && !res.bundledIwad && infos.some((i) => i.mapNames.length)) {
        res.standalone = true;
        reasons.push("has its own palette, textures and flats: may run without an IWAD");
    }
    // engine features, so the player can route ZDoom-only content to a ZDoom-family core later (step 32)
    const feats = new Set();
    for (const f of files || []) if (/\.(pk3|ipk3|pk7)(\/|$)/i.test(String(f.name || ""))) feats.add("pk3");
    for (const i of infos) {
        if (i.zscript) feats.add("zscript");
        if (i.decorate) feats.add("decorate");
        if (i.dehacked) feats.add("dehacked");
        if (i.umapinfo) feats.add("umapinfo");
        if (i.zmapinfo) feats.add("mapinfo");
        if (i.maps.some((m) => m.format === "udmf")) feats.add("udmf");
        if (i.maps.some((m) => m.format === "hexen")) feats.add("hexen-maps");
    }
    if (res.dehs.length) feats.add("dehacked");
    res.features = [...feats];
    // merge all PWADs
    const all = { maps: [], mapNames: [], things: new Set(), textures: new Set(), flats: new Set() };
    for (const i of infos) {
        all.maps.push(...i.maps);
        all.mapNames.push(...i.mapNames);
        for (const t of i.things) all.things.add(t);
        for (const t of i.textures) all.textures.add(t);
        for (const t of i.flats) all.flats.add(t);
    }
    // textures/flats defined by any PWAD of the set are covered by the set (e.g. a separate texture wad)
    for (const i of infos) {
        for (const n of i.ownTextures) all.textures.delete(n);
        for (const n of i.ownFlats) all.flats.delete(n);
    }

    const set = (kind, alts, confidence, reason) => {
        res.kind = kind;
        res.alts = alts || [];
        res.confidence = confidence;
        reasons.push(reason);
    };
    const byMaps = kindFromMaps(all);
    if (byMaps && byMaps.ultimate) res.ultimate = true;

    if (opts.hint && KINDS.includes(opts.hint)) set(opts.hint, [], "explicit", "host says " + opts.hint);
    else if (gameinfo && gameinfo.iwad && kindFromName(gameinfo.iwad) && kindFromName(gameinfo.iwad) !== "final") set(kindFromName(gameinfo.iwad), [], "explicit", "GAMEINFO IWAD = " + gameinfo.iwad);
    else if (txtHint && txtHint.kind !== "final" && !(txtHint.kind === "doom2" && byMaps && byMaps.kind === "hexen")) {
        let k = txtHint.kind;
        // a .txt saying "Doom" for MAPxx maps is sloppy wording, maps win
        if (k === "doom" && byMaps && byMaps.kind === "doom2") k = "doom2";
        set(k, k === "doom2" ? ["plutonia", "tnt"] : [], "explicit", txtHint.from + ": " + txtHint.value + " (" + txtHint.file + ")");
        if (k === "doom2") res.alts = ["plutonia", "tnt"];
    } else if (txtHint && txtHint.kind === "final") set("tnt", ["plutonia"], "maps", "text says Final Doom (TNT or Plutonia)");
    else if (byMaps) set(byMaps.kind, byMaps.alts, "maps", byMaps.reason);
    else if (res.bundledIwad) set(res.bundledIwad.kind, [], "bundled", "IWAD in the same archive");

    if (!res.kind && !infos.length) return res;
    if (!res.kind) { res.ambiguous = true; reasons.push("no maps or hints found"); return res; }

    // Doom II family: textures decide between doom2 / plutonia / tnt (also settles "Final Doom")
    const inv = opts.inventories || {};
    const family = res.confidence === "explicit" && !res.alts.length ? [res.kind] : [res.kind, ...res.alts];
    const candidates = {};
    for (const k of family) if (inv[k]) candidates[k] = inv[k];
    const scores = scoreIwads(all, candidates);
    if (scores.length > 1 || (scores.length === 1 && family.length > 1)) {
        const best = scores[0];
        const tied = scores.filter((s) => s.missing === best.missing).map((s) => s.kind);
        // keep family order on ties (doom2 first)
        const pick = family.find((k) => tied.includes(k)) || best.kind;
        if (pick !== res.kind) reasons.push("textures: " + pick + " has them all, " + res.kind + " misses " + (scores.find((s) => s.kind === res.kind) || {}).missing + " (e.g. " + ((scores.find((s) => s.kind === res.kind) || {}).examples || []).join(", ") + ")");
        else if (best.missing === 0) reasons.push("textures: all found in " + pick);
        res.kind = pick;
        res.alts = family.filter((k) => k !== pick);
        if (best.missing === 0 && tied.length === 1) res.confidence = res.confidence === "explicit" ? "explicit" : "textures";
        if (txtHint && txtHint.kind === "final" && tied.length > 1) res.ambiguous = true;
    } else if (txtHint && txtHint.kind === "final") res.ambiguous = true;
    else if (byMaps && byMaps.alts.includes("heretic") && res.confidence === "maps") {
        // Doom vs Heretic unsure: textures if both IWADs known
        const s = scoreIwads(all, { doom: inv.doom, heretic: inv.heretic });
        if (s.length === 2 && s[0].missing < s[1].missing) { res.kind = s[0].kind; res.alts = []; reasons.push("textures: " + s[0].kind); }
        else res.ambiguous = true;
    }
    return res;
}

// Which of the host's IWADs to use for a detected kind: { key, url } or null.
// iwads = { doom2: "https://…/DOOM2.WAD", tnt: …, … } (keys = kinds or IWAD file names)
export function pickIwad(result, iwads) {
    if (!result || !iwads) return null;
    const keyed = {};
    for (const [k, url] of Object.entries(iwads)) {
        if (!url) continue;
        const kind = KINDS.includes(k) ? k : kindFromName(k);
        if (kind && kind !== "final" && !keyed[kind]) keyed[kind] = { key: k, url, kind };
    }
    const order = result.kind ? [result.kind, ...(result.alts || [])] : [];
    // content for Doom II can fall back to TNT/Plutonia only when doom2 is missing; never the other way
    if (result.kind === "doom2") order.push(...FAMILY.doom2);
    for (const k of order) if (keyed[k]) return keyed[k];
    return null;
}

// Load list for the core: IWAD first, then PWADs/pk3s in archive order, then .deh/.bex.
// Paths are written as given (relative to the m3u's folder or absolute).
export function buildM3u(iwadPath, pwads, dehs) {
    const lines = ["# EmulatorStream: IWAD first, then add-ons in load order"];
    if (iwadPath) lines.push(iwadPath);
    for (const p of pwads || []) lines.push(p);
    for (const d of dehs || []) lines.push(d);
    return lines.join("\n") + "\n";
}

export const kindTitle = (kind) => KIND_TITLES[kind] || kind || "an IWAD";
