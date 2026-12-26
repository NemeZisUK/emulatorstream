/**
 * Sidecar files (seek indexes, DOS launch hints) kept in their own folder on any host (docs/embedding.md "Sidecars").
 * The game's library path = its URL with EJS_libraryBase cut off (or the whole URL path); the sidecar URL is
 * <base><library path><ext>.
 */

function pageUrl() {
    return typeof location !== "undefined" ? location.href : "http://localhost/";
}

// Encoded library path of the game ("dos/Red%20Alert.zip"), or null when the game isn't a plain http(s) URL
export function libraryPath(config = {}) {
    if (typeof config.gameUrl !== "string" || !config.gameUrl) return null;
    let game;
    try {
        game = new URL(config.gameUrl, pageUrl());
    } catch (e) {
        return null;
    }
    if (game.protocol !== "http:" && game.protocol !== "https:") return null;
    let path = game.pathname;
    if (typeof config.libraryBase === "string" && config.libraryBase) {
        try {
            const base = new URL(config.libraryBase.replace(/\/?$/, "/"), pageUrl());
            if (base.origin === game.origin && path.startsWith(base.pathname)) path = path.slice(base.pathname.length);
        } catch (e) { /* bad base: whole path */ }
    }
    const rel = path.split("/").filter((p) => p && p !== "." && p !== "..").join("/");
    return rel || null;
}

/**
 * <base><library path><ext> resolved against the page, or null when base isn't a usable string,
 * the game has no library path, or the path doesn't end in one of the given extensions.
 */
export function sidecarUrl(config, base, ext, only = /\.zip$/i) {
    if (typeof base !== "string" || !base) return null;
    const rel = libraryPath(config);
    if (!rel || (only && !only.test(rel))) return null;
    try {
        return new URL(base.replace(/\/?$/, "/") + rel + ext, pageUrl()).href;
    } catch (e) {
        return null;
    }
}

// Seek index URL from EJS_seekIndexBase: a URL, null = don't ask (false), undefined = standard <zip URL>.esidx
export function seekIndexSidecar(config = {}) {
    if (config.seekIndexBase === false) return null;
    if (typeof config.seekIndexBase !== "string" || !config.seekIndexBase) return undefined;
    return sidecarUrl(config, config.seekIndexBase, ".esidx");
}

// DOS launch hint URL from EJS_dosLaunchBase, or null when there is none to ask for
export function dosLaunchSidecar(config = {}) {
    return sidecarUrl(config, config.dosLaunchBase, ".json");
}

/**
 * The hint JSON at url; null on 404. opts.headers / opts.credentials follow the game stream's auth.
 */
export async function fetchSidecarJson(url, opts = {}, fetchFn = fetch) {
    if (!url) return null;
    const res = await fetchFn(url, { headers: opts.headers || {}, credentials: opts.credentials || "same-origin", cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
}
