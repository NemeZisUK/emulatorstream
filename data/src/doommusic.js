// Doom music packs: replacement soundtracks (OGG/MP3 in a .pk3/.wad) loaded after the game's own files on UZDoom.
// Pure functions; emulator.js fetches the list, streams the pack and adds it to the playlist.

export const OFF = "off";
export const CHOICE_KEY = "EmulatorStream-doomMusic";
// Default list next to the player: data/local/ is left alone by updates (see docs/doom.md)
export const DEFAULT_LIST = "local/doom-music/packs.json";

// Games a pack can name; TNT and Plutonia fall back to the Doom II file
const KINDS = ["doom", "doom2", "tnt", "plutonia"];
const FALLBACK = { tnt: "doom2", plutonia: "doom2" };

/**
 * List as given (EJS_doomMusicPacks object or the parsed packs.json) -> { packs: [{ id, name, files: { kind: url } }], default }
 * File URLs are resolved against base (the list's URL). Bad entries are dropped.
 */
export function parsePackList(list, base) {
    const out = { packs: [], default: null };
    if (!list || typeof list !== "object" || !Array.isArray(list.packs)) return out;
    const seen = new Set();
    for (const p of list.packs) {
        if (!p || typeof p.id !== "string" || !/^[\w.-]{1,64}$/.test(p.id) || p.id === OFF || seen.has(p.id)) continue;
        const files = {};
        for (const k of KINDS) {
            const f = p.files && p.files[k];
            if (typeof f !== "string" || !f) continue;
            try { files[k] = base ? new URL(f, base).href : f; } catch (e) {}
        }
        if (!Object.keys(files).length) continue;
        seen.add(p.id);
        out.packs.push({ id: p.id, name: typeof p.name === "string" && p.name ? p.name : p.id, files });
    }
    if (typeof list.default === "string" && seen.has(list.default)) out.default = list.default;
    return out;
}

// Pack id in use: the player's choice when it still exists, else the list's default, else off
export function chosenPack(list, saved) {
    if (saved === OFF) return OFF;
    if (saved && list.packs.some((p) => p.id === saved)) return saved;
    return list.default || OFF;
}

// URL of the pack's file for a game kind, or null
export function packFileFor(pack, kind) {
    if (!pack || !kind) return null;
    return pack.files[kind] || (FALLBACK[kind] && pack.files[FALLBACK[kind]]) || null;
}

// Where the pack goes on the core's file system (keeps the extension the engine needs)
export function packFsPath(url) {
    let name = "music.pk3";
    try { name = decodeURIComponent(new URL(url, "http://x/").pathname.split("/").pop() || name); } catch (e) {}
    const ext = (/\.(pk3|pk7|wad|zip)$/i.exec(name) || [, "pk3"])[1].toLowerCase();
    const stem = name.replace(/\.[^.]*$/, "").replace(/[^\w.-]+/g, "_").slice(0, 60) || "music";
    return "/uzdoom/music/" + stem + "." + ext;
}
