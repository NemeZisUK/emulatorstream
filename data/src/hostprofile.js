/**
 * Host profiles: hosts that embed the player and handle saves/states themselves get matching defaults.
 * EJS_host picks one by name ("none" turns detection off); otherwise the game URL is checked.
 */
export const HOST_PROFILES = {
    // RomM 5.x: syncs saves/states through its own API and passes EJS_threads=false for most cores
    romm: { name: "romm", ownSaves: true, threadsWhenNeeded: true, romInfo: rommRomInfo, firmware: rommFirmware }
};

// URLs of every firmware file RomM has for the rom's platform (its player passes one BIOS file at most)
export async function rommFirmware(config, rom, fetchFn = fetch) {
    if (!rom || rom.platformId == null) return [];
    const base = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), base).origin;
    const res = await fetchFn(origin + "/api/firmware?platform_id=" + encodeURIComponent(rom.platformId) + "&missing=false", { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const list = await res.json();
    const given = new Set((Array.isArray(config.biosUrl) ? config.biosUrl : [config.biosUrl]).filter(Boolean).map((u) => new URL(String(u), origin).pathname));
    return (Array.isArray(list) ? list : [])
        .filter((f) => f && !f.missing_from_fs && typeof f.file_name === "string" && f.id != null)
        .map((f) => origin + "/api/firmware/" + encodeURIComponent(f.id) + "/content/" + encodeURIComponent(f.file_name))
        .filter((u) => !given.has(new URL(u).pathname));
}

// Amiga CD models RomM's URL doesn't show (the platform folder isn't part of it)
const ROMM_PLATFORM_MODELS = { "amiga-cd32": "CD32", "commodore-cdtv": "CDTV" };

// RomM's own rom record (same origin, the page's login cookie): platform and RetroAchievements hash
export async function rommRomInfo(config, fetchFn = fetch) {
    if (config.gameId == null) return null;
    const base = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), base).origin;
    const res = await fetchFn(origin + "/api/roms/" + encodeURIComponent(config.gameId), { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const rom = await res.json();
    return { platform: rom.platform_slug || null, platformId: rom.platform_id ?? null, raHash: rom.ra_hash || null };
}

/**
 * What the player takes from the host's rom record: { model, options, raHash }.
 * model = machine hint ("CD32"/"CDTV"), options = core options to default, raHash = RetroAchievements hash.
 */
export function romHints(rom, config = {}) {
    const hints = { model: null, options: {}, raHash: null };
    if (!rom) return hints;
    const model = ROMM_PLATFORM_MODELS[rom.platform] || null;
    if (model) {
        hints.model = model;
        if (model === "CDTV") hints.options.puae_model_cd = "CDTV";
    }
    if (rom.raHash && !config.raHash) hints.raHash = rom.raHash;
    return hints;
}

export function detectHost(config = {}) {
    if (typeof config.host === "string" && config.host) {
        const name = config.host.toLowerCase();
        return HOST_PROFILES[name] ? name : null;
    }
    const url = typeof config.gameUrl === "string" ? config.gameUrl : "";
    if (config.gameId != null && /\/api\/roms\/\d+\/content\//.test(url)) return "romm";
    return null;
}

/**
 * Fills in the profile's defaults; settings the host gave explicitly are kept.
 * Returns the profile, or null when no profile applies.
 */
export function applyHostProfile(config = {}) {
    const name = detectHost(config);
    if (!name) return null;
    const profile = HOST_PROFILES[name];
    if (profile.ownSaves) {
        const hostStore = (config.storage && typeof config.storage === "object") ||
            (typeof config.storageUrl === "string" && config.storageUrl) || config.saveStorage !== undefined;
        if (!hostStore) config.saveStorage = "none";
        if (config.saveNotice === undefined) config.saveNotice = false;
        if (config.autoSaveState === undefined) config.autoSaveState = false;
    }
    return profile;
}
