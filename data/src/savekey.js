// Which folder a game's saves live in: one folder per game (and per signed-in account), so games that share a
// boot file name (Disc 1.cue, game.chd, RUN.BAT) never share saves or states. Pure functions, unit tested.

export const SAVE_ROOT = "/data/saves";

// 53-bit string hash (cyrb53) as 14 hex digits
export function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

// Readable, filesystem-safe part of a folder name
export function slug(text, max = 40) {
    const s = String(text).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|_+$/g, "").slice(0, max).replace(/[._]+$/, "");
    return s || "game";
}

function present(v) {
    return (typeof v === "string" && v.trim() !== "") || (typeof v === "number" && Number.isFinite(v));
}

// Absolute URL without query string or fragment (signed URLs change their query on every visit)
export function stableUrl(url, base) {
    if (typeof url !== "string" || !url || /^(blob|data):/i.test(url)) return null;
    try {
        const u = new URL(url, base);
        if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "file:") return null;
        return u.origin + u.pathname;
    } catch (e) {
        return null;
    }
}

function fileStem(path) {
    const name = String(path).split("/").pop();
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The game's save identity, first match wins:
 * host key (EJS_saveKey) → manifest id → EJS_gameID → sha1 of the boot file → game URL → game name/file name.
 * in = { hostKey, manifestId, gameId, bootSha1, url, base, name, account }
 * → { key, source, kind, account, dir }   dir = folder under SAVE_ROOT
 */
export function saveIdentity(input = {}) {
    let kind, value, label;
    const url = stableUrl(input.url, input.base);
    if (present(input.hostKey)) {
        kind = "host"; value = String(input.hostKey); label = value;
    } else if (present(input.manifestId)) {
        kind = "id"; value = String(input.manifestId); label = value;
    } else if (present(input.gameId)) {
        kind = "gameid"; value = String(input.gameId); label = "game" + value;
    } else if (typeof input.bootSha1 === "string" && /^[0-9a-f]{40}$/i.test(input.bootSha1)) {
        kind = "sha1"; value = input.bootSha1.toLowerCase(); label = value.slice(0, 12);
    } else if (url) {
        kind = "url"; value = url; label = fileStem(decodeSafe(url));
    } else if (present(input.name)) {
        kind = "name"; value = String(input.name); label = fileStem(value);
    } else {
        kind = "name"; value = "game"; label = "game";
    }
    const source = kind + ":" + value;
    const key = slug(label) + "-" + hash(source);
    const account = present(input.account) ? "u-" + slug(String(input.account), 24) + "-" + hash("account:" + input.account) : null;
    return { key, source, kind, account, dir: SAVE_ROOT + "/" + (account ? account + "/" : "") + key };
}

function decodeSafe(s) {
    try {
        return decodeURIComponent(s);
    } catch (e) {
        return s;
    }
}

// Name RetroArch gives the content when it names save files: boot file name without its last extension
export function contentStem(bootPath) {
    return fileStem(bootPath);
}

// Files in the flat save folder that belong to this boot file: "<stem>.<ext>" or "<stem>.<word>.zip" (DOSBox Pure)
export function legacySaveNames(names, bootPath) {
    const stem = contentStem(bootPath);
    return names.filter((n) => n.startsWith(stem + ".") && /^[A-Za-z0-9]+(\.zip)?$/.test(n.slice(stem.length + 1)));
}

// A folder in SAVE_ROOT that isn't a game folder ("<label>-<14 hex>") or an account folder ("u-…"): a core's shared
// save folder, as RetroArch names them ("PCSX-ReARMed", "Genesis Plus GX")
export function isSharedSaveFolder(name) {
    return !/-[0-9a-f]{14}$/.test(name) && !name.startsWith("u-");
}

// Browser state key for a game
export function stateKey(identity) {
    return (identity.account ? identity.account + "/" : "") + identity.key + ".state";
}
