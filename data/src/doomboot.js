// Doom add-ons: decide how a game boots (which IWAD, which add-ons, in what order).
// Pure functions; emulator.js reads the files, fetches the IWAD and writes the playlist.
import * as WAD from "./wadinfo.js";

// Files of a game that matter for the boot plan (read whole only when they are WADs or text)
export const ADDON_RE = /\.(wad|iwad|pwad|deh|bex|txt|pk3|ipk3|pk7)$/i;
const READ_RE = /\.(wad|iwad|pwad|txt)$/i;
export const needsBytes = (name) => READ_RE.test(String(name)) || /(^|\/)gameinfo$/i.test(String(name));

const base = (p) => String(p).replace(/\\/g, "/").split("/").pop();
const ext = (p) => ((/\.([^./]+)$/.exec(base(p)) || [, ""])[1]).toLowerCase();
const magic = (b) => (b && b.length >= 4 ? String.fromCharCode(b[0], b[1], b[2], b[3]) : "");

// Kind of a WAD file the host or player gave: file name first (TNT/Plutonia look like Doom II inside), then lumps
export function iwadKind(path, bytes) {
    const byName = WAD.kindFromName(base(path).replace(/\.[^.]*$/, ""));
    if (byName && byName !== "final") return byName;
    const inv = bytes ? WAD.iwadInventory(bytes) : null;
    return inv && inv.kind;
}

// "doom2" / "TNT.WAD" / "Doom II" -> kind, or null
export function kindOf(text) {
    if (!text) return null;
    const t = String(text).toLowerCase();
    if (WAD.KINDS.includes(t)) return t;
    const k = WAD.kindFromName(text);
    return k && k !== "final" ? k : null;
}

// Host IWAD list { kind|filename: url } -> { kind: { key, url, kind } } (first wins)
export function hostByKind(host) {
    const out = {};
    for (const [k, url] of Object.entries(host || {})) {
        if (!url) continue;
        const kind = kindOf(k);
        if (kind && !out[kind]) out[kind] = { key: k, url, kind };
    }
    return out;
}

// Plain .wad URLs can be read by Range (directory + TEXTURE lumps); zips can't
export const rangeReadable = (url) => typeof url === "string" && /\.(wad|iwad)(?:[?#].*)?$/i.test(url);

// Order of IWADs that can run content of a kind (Doom II maps also run on Final Doom)
function familyOrder(det) {
    const order = det.kind ? [det.kind, ...(det.alts || [])] : [];
    if (det.kind === "doom2") order.push("doom2", "plutonia", "tnt");
    return [...new Set(order)];
}

/**
 * opts:
 *   boot: game file the player picked (path, no leading "/")
 *   files: [{ name, bytes }] the game's files in archive order (bytes for WADs/text, may be null for others)
 *   local: [{ path, bytes }] IWADs already on the file system outside the game (IWAD slot, host firmware)
 *   host: { kind|filename: url } IWADs the host can send
 *   inventories: { kind: iwadInventory } of host IWADs read by Range
 *   inventoriesTried: true once the Range reads were done (or failed)
 *   hint: kind or IWAD name the host says
 *   remembered: kind the player picked before for this game
 * Returns one of:
 *   { action: "none", reason }                      boot the file as it is
 *   { action: "inventories", kinds, urls }           read these host IWADs' textures, then plan again
 *   { action: "ask", choices: [kind], detect }       let the player pick, then plan again with remembered
 *   { action: "missing", kind, title, detect }       no IWAD for it
 *   { action: "boot", iwad: { path } | { url, kind, key }, kind, loads, dehs, m3u, detect, warning }
 */
export function planDoomBoot(opts) {
    const boot = String(opts.boot || "");
    if (!boot || ext(boot) === "m3u") return { action: "none", reason: "playlist or nothing to boot" };
    const files = (opts.files || []).filter((f) => f && ADDON_RE.test(String(f.name)));
    const iwadsInGame = files.filter((f) => magic(f.bytes) === "IWAD");
    const addons = files.filter((f) => magic(f.bytes) === "PWAD" || ["pk3", "ipk3", "pk7", "deh", "bex"].includes(ext(f.name)));
    if (!addons.length) return { action: "none", reason: "no add-ons" };

    // One bundled IWAD at most: the boot file when it is one, else the first in the archive
    const bundled = iwadsInGame.find((f) => f.name === boot) || iwadsInGame[0] || null;
    const detectFiles = files.filter((f) => magic(f.bytes) !== "IWAD" || f === bundled);

    const inventories = {};
    const localByKind = {};
    for (const l of opts.local || []) {
        if (magic(l.bytes) !== "IWAD") continue;
        const kind = iwadKind(l.path, l.bytes);
        if (!kind || localByKind[kind]) continue;
        localByKind[kind] = l.path;
        inventories[kind] = WAD.iwadInventory(l.bytes, kind);
    }
    const host = hostByKind(opts.host);
    for (const [k, inv] of Object.entries(opts.inventories || {})) if (inv && !inventories[k]) inventories[k] = inv;

    const det = WAD.detectIwad(detectFiles, { inventories, hint: kindOf(opts.hint) || undefined });
    const loads = files.filter((f) => det.pwads.includes(f.name) || ["pk3", "ipk3", "pk7"].includes(ext(f.name))).map((f) => f.name);
    const m3u = boot.replace(/\.[^./]*$/, "") + ".m3u";
    const result = (iwad, kind) => {
        const inv = inventories[kind];
        const warning = det.ultimate && kind === "doom" && inv && inv.maps.size && !inv.maps.has("E4M1")
            ? "This add-on has episode 4 maps: it needs The Ultimate Doom, the Doom IWAD given has no E4" : null;
        return { action: "boot", iwad, kind, loads, dehs: det.dehs, m3u, detect: det, warning };
    };

    if (det.bundledIwad) return result({ path: det.bundledIwad.name }, det.bundledIwad.kind);

    const order = familyOrder(det);
    const available = order.filter((k) => localByKind[k] || host[k]);
    if (!available.length) {
        if (det.standalone || !det.kind && !det.pwads.length) return { action: "none", reason: det.standalone ? "add-on runs on its own" : "no maps" };
        return { action: "missing", kind: det.kind, title: WAD.kindTitle(det.kind), detect: det };
    }
    const use = (k) => result(localByKind[k] ? { path: localByKind[k] } : { url: host[k].url, kind: k, key: host[k].key }, k);

    const remembered = kindOf(opts.remembered);
    if (remembered && (localByKind[remembered] || host[remembered])) return use(remembered);

    // Textures can still decide between candidates the host has but we haven't looked inside yet
    if (available.length > 1 && !opts.inventoriesTried && det.confidence !== "textures" && !(det.confidence === "explicit" && !det.alts.length)) {
        const kinds = available.filter((k) => !inventories[k] && host[k] && rangeReadable(host[k].url));
        if (kinds.length) return { action: "inventories", kinds, urls: Object.fromEntries(kinds.map((k) => [k, host[k].url])), detect: det };
    }
    if (det.ambiguous && available.length > 1) return { action: "ask", choices: available, detect: det };
    return use(available[0]);
}

// Playlist for the core: absolute paths, IWAD first
export const playlistText = (iwadPath, plan) => WAD.buildM3u(iwadPath, plan.loads.map((p) => "/" + p.replace(/^\/+/, "")), plan.dehs.map((p) => "/" + p.replace(/^\/+/, "")));

// Per-game key for the remembered IWAD choice
export const rememberKey = (config, fileName) => "EmulatorStream-doomIwad:" + String((config && (config.gameId || (typeof config.gameUrl === "string" && config.gameUrl))) || fileName || "");
