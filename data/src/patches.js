// Patch picker helpers: patch list, formats, version match, what can be applied today. No DOM here.

// Formats the emulator's own soft-patching applies at start; the others wait for the in-browser patcher
export const PATCH_FORMATS = {
    ips: { name: "IPS", soft: true },
    bps: { name: "BPS", soft: true },
    ups: { name: "UPS", soft: true },
    xdelta: { name: "xdelta", soft: false },
    ppf: { name: "PPF", soft: false }
};

// Cores that load the ROM into memory, so RetroArch soft-patches it at start
export const SOFTPATCH_CORES = new Set([
    "fceumm", "nestopia", "snes9x", "bsnes", "gambatte", "mgba", "vba_next",
    "mupen64plus_next", "parallel_n64", "melonds", "desmume", "desmume2015",
    "handy", "beetle_vb", "mednafen_vb", "mednafen_ngp", "mednafen_wswan",
    "stella", "stella2014", "prosystem", "a5200", "virtualjaguar", "smsplus", "gearcoleco"
]);

export const NONE_ID = "none";

const HASHES = ["crc32", "md5", "sha1"];

export function formatOf(name, bytes) {
    if (bytes && bytes.length >= 5) {
        const s = String.fromCharCode(...bytes.subarray(0, 5));
        if (s === "PATCH") return "ips";
        if (s.startsWith("BPS1")) return "bps";
        if (s.startsWith("UPS1")) return "ups";
        if (s.startsWith("PPF")) return "ppf";
        if (bytes[0] === 0xd6 && bytes[1] === 0xc3 && bytes[2] === 0xc4) return "xdelta";
    }
    const ext = String(name || "").split(/[?#]/)[0].split(".").pop().toLowerCase();
    if (ext === "xdelta" || ext === "vcdiff" || ext === "xd") return "xdelta";
    return PATCH_FORMATS[ext] ? ext : null;
}

function fileName(url) {
    return decodeURIComponent(String(url || "").split(/[?#]/)[0].split("/").pop() || "");
}

function cleanHashes(src) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const h of HASHES) {
        if (typeof src[h] !== "string" || !src[h].trim()) continue;
        let v = src[h].trim().toLowerCase().replace(/^0x/, "");
        if (h === "crc32") v = v.padStart(8, "0");
        if (/^[0-9a-f]+$/.test(v)) out[h] = v;
    }
    return out;
}

function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "patch";
}

/**
 * Every patch offered for this game.
 * src = { patches: EJS_patches (array of url strings or objects), patchUrl: EJS_gamePatchUrl, manifest: [manifest files with role "patch"] }
 * Object fields: url, name, lang, version, author, notes, format, for: { crc32|md5|sha1 of the game it targets }
 */
export function buildPatchList(src = {}) {
    const out = [];
    const ids = new Set([NONE_ID]);
    const add = (raw, source, fallbackName) => {
        const o = typeof raw === "string" ? { url: raw } : raw;
        if (!o || typeof o !== "object" || !(o.url || o.file)) return;
        const url = o.url || o.file;
        const isFile = typeof File !== "undefined" && url instanceof File;
        const file = isFile ? url.name : fileName(url);
        const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : (fallbackName || file.replace(/\.[^.]*$/, "") || "Patch");
        let id = typeof o.id === "string" && o.id.trim() ? o.id.trim() : slug(name);
        for (let n = 2; ids.has(id); n++) id = slug(name) + "-" + n;
        ids.add(id);
        const format = (typeof o.format === "string" && PATCH_FORMATS[o.format.toLowerCase()]) ? o.format.toLowerCase() : formatOf(file);
        out.push({
            id, name, url, file, source, format,
            lang: typeof o.lang === "string" ? o.lang : null,
            version: typeof o.version === "string" ? o.version : null,
            author: typeof o.author === "string" ? o.author : null,
            notes: typeof o.notes === "string" ? o.notes : null,
            target: cleanHashes(o.for || o.target)
        });
    };
    if (Array.isArray(src.patches)) for (const p of src.patches) add(p, "host");
    else if (src.patches && typeof src.patches === "object") add(src.patches, "host");
    for (const f of src.manifest || []) {
        if (!f || f.role !== "patch") continue;
        add({ url: f.url || f.path, name: f.name, lang: f.lang, version: f.version, author: f.author, notes: f.notes, format: f.format, for: f.for, id: f.id }, "manifest");
    }
    if (src.patchUrl) add(typeof src.patchUrl === "string" ? src.patchUrl : { url: src.patchUrl }, "site");
    return out;
}

/** "match", "mismatch" or "unknown" from any hash both sides know */
export function matchState(patch, game) {
    const g = cleanHashes(game);
    const t = (patch && patch.target) || {};
    let compared = false;
    for (const h of HASHES) {
        if (!t[h] || !g[h]) continue;
        if (t[h] === g[h]) return "match";
        compared = true;
    }
    return compared ? "mismatch" : "unknown";
}

/** Whether the patch can be applied now: { usable, reason } */
export function patchSupport(patch, core) {
    const fmt = patch && PATCH_FORMATS[patch.format];
    if (!fmt) return { usable: false, reason: "unknown-format" };
    if (!fmt.soft) return { usable: false, reason: "format-later" };
    if (!SOFTPATCH_CORES.has(core)) return { usable: false, reason: "core-later" };
    return { usable: true, reason: null };
}

export const REASON_TEXT = {
    "unknown-format": "Not a patch file this player knows",
    "format-later": "This patch type isn't supported yet",
    "core-later": "This emulator can't apply patches at start yet"
};

export const MATCH_TEXT = {
    match: "made for this game version",
    mismatch: "made for a different version of this game",
    unknown: "game version not checked"
};

/**
 * The patch to use: the saved choice when it's still offered and usable, else the site's EJS_gamePatchUrl patch, else none.
 * Locked = the host's first usable patch (or none), the player can't change it.
 */
export function pickPatch(list, saved, core, lock) {
    const usable = (p) => p && patchSupport(p, core).usable;
    if (lock) {
        const first = list.find((p) => p.source !== "site" && usable(p)) || list.find(usable);
        return first ? first.id : NONE_ID;
    }
    if (saved === NONE_ID) return NONE_ID;
    const s = list.find((p) => p.id === saved);
    if (usable(s)) return s.id;
    const site = list.find((p) => p.source === "site");
    return usable(site) ? site.id : NONE_ID;
}

/** Path the emulator looks at for a soft patch: the game file's own name with the patch extension */
export function patchPath(romPath, format) {
    const p = String(romPath || "").replace(/^\/+/, "");
    if (!p || !PATCH_FORMATS[format]) return null;
    const slash = p.lastIndexOf("/");
    const dot = p.lastIndexOf(".");
    const stem = dot > slash ? p.slice(0, dot) : p;
    return "/" + stem + "." + format;
}

/** CRC32 of the game the patch was made from, read from the BPS/UPS footer; null for other formats */
export function patchSourceCrc(bytes, format) {
    if (!bytes || bytes.length < 12 || (format !== "bps" && format !== "ups")) return null;
    const at = bytes.length - 12;
    const v = (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
    return v.toString(16).padStart(8, "0");
}

let crcTable = null;
export function crc32(bytes) {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
        }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

/** One row per patch for the picker: { id, label, detail, usable, reason, match } */
export function pickerRows(list, ctx = {}) {
    const rows = [{ id: NONE_ID, label: "Original (no patch)", detail: "", usable: true, reason: null, match: null }];
    for (const p of list) {
        const sup = patchSupport(p, ctx.core);
        const match = matchState(p, ctx.game);
        const bits = [p.format ? PATCH_FORMATS[p.format].name : "?"];
        if (p.lang) bits.push(p.lang);
        if (p.version) bits.push("v" + String(p.version).replace(/^v/i, ""));
        if (p.author) bits.push(p.author);
        rows.push({
            id: p.id,
            label: p.name,
            detail: bits.join(" · "),
            usable: sup.usable,
            reason: sup.reason,
            match
        });
    }
    return rows;
}

/** Short text for Stream info and the Patches page */
export function patchSummary(state) {
    if (!state || !state.offered) return null;
    if (!state.selected || state.selected === NONE_ID) return "Original (no patch)";
    const p = state.patch;
    if (!p) return "Original (no patch)";
    if (state.error) return p.name + ": not applied (" + state.error + ")";
    if (state.mismatch) return p.name + " (" + PATCH_FORMATS[p.format].name + "), made for a different game version";
    return p.name + " (" + PATCH_FORMATS[p.format].name + ")" + (state.applied ? "" : ", not applied");
}
