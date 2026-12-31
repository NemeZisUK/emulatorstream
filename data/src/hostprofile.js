import { kindFromName, IWAD_FILES } from "./wadinfo.js";

/**
 * Host profiles: hosts that embed the player and handle saves/states themselves get matching defaults.
 * EJS_host picks one by name ("none" turns detection off); otherwise the game URL is checked.
 */
export const HOST_PROFILES = {
    // RomM 5.x: syncs saves/states through its own API and passes EJS_threads=false for most cores
    // Its nginx isolates /rom/<id>/ejs only on a full page load, not after in-app navigation from the game page
    romm: { name: "romm", theme: "romm", ownSaves: true, threadsWhenNeeded: true, reloadForIsolation: true, romInfo: rommRomInfo, firmware: rommFirmware, seekIndexUrl: rommSeekIndexUrl, dosLaunch: rommDosLaunch, singleSaveFile: true, pureSave: rommPureSave, doomIwads: rommDoomIwads, quit: rommQuit, exitUrl: rommExitUrl },
    // Gaseous Server 2.x: syncs saves/states itself; sets EJS_threads from cores.json, which our release doesn't ship
    gaseous: { name: "gaseous", ownSaves: true, threadsWhenNeeded: true },
    // Retrom: syncs saves/states itself; restores a save by writing it back to the path it was uploaded from
    retrom: { name: "retrom", ownSaves: true, restoresByPath: true },
    // linuxserver/emulatorjs: its frontend was written for EmulatorJS 3.x; saves stay in the browser like before
    linuxserver: { name: "linuxserver", startOnLoad: true, legacyPage: true, optionalBios: true, doomIwads: linuxserverDoomIwads }
};

// File size from a one-byte Range answer ("Content-Range: bytes 0-0/<size>"); 0 when the server won't say
async function rangeSize(url, fetchFn) {
    const res = await fetchFn(url, { headers: { Range: "bytes=0-0" }, credentials: "same-origin" });
    if (res.status !== 206) return 0;
    const m = /\/(\d+)\s*$/.exec(res.headers.get("Content-Range") || "");
    return m ? Number(m[1]) : 0;
}

/**
 * IWADs in a linuxserver/emulatorjs game list: the full games in the add-on's own list
 * (user/config/<list>.json, files under user/<path>/roms/). Returns { kind: url }.
 */
export async function linuxserverDoomIwads(config, rom, fetchFn = fetch, win = typeof window !== "undefined" ? window : null) {
    const m = /^(?:\.\/)?user\/([^/]+)\/roms\/(.+)$/.exec(String(config.gameUrl || ""));
    if (!m) return {};
    const hash = win && win.location ? decodeURIComponent(String(win.location.hash || "").replace(/^#/, "").split("---")[0]) : "";
    const list = hash && hash !== "game" && /^[\w.-]+$/.test(hash) ? hash : decodeURIComponent(m[1]);
    const res = await fetchFn("user/config/" + encodeURIComponent(list) + ".json", { credentials: "same-origin" });
    if (!res.ok) return {};
    const data = await res.json();
    const defaults = (data && data.defaults) || {};
    const own = decodeURIComponent(m[2]);
    const cands = [];
    for (const [name, item] of Object.entries((data && data.items) || {})) {
        const it = item || {};
        const ext = it.rom_extension !== undefined ? it.rom_extension : defaults.rom_extension || "";
        const folder = it.path !== undefined ? it.path : defaults.path || m[1];
        const file = name + ext;
        if (file === own || !/\.(wad|iwad|zip)$/i.test(file) || !kindFromName(name)) continue;
        cands.push({ file, url: "user/" + encodeURI(folder) + "/roms/" + encodeURI(file).replace(/#/g, "%23").replace(/\?/g, "%3F") });
    }
    // Full games first: "Ultimate Doom" before "DOOM V1.2"
    cands.sort((a, b) => (/ultimate/i.test(b.file) ? 1 : 0) - (/ultimate/i.test(a.file) ? 1 : 0));
    const kinds = await Promise.all(cands.map(async (c) => {
        try {
            const size = /\.zip$/i.test(c.file) ? await rangeSize(c.url, fetchFn) : 0;
            return await fileIwadKind(c.url, c.file, size, fetchFn);
        } catch (e) { return null; }
    }));
    const out = {};
    cands.forEach((c, i) => { if (kinds[i] && IWAD_KINDS.has(kinds[i]) && !out[kinds[i]]) out[kinds[i]] = c.url; });
    return out;
}

/**
 * Page hooks for the linuxserver frontend: it puts the player in an unsized div, clicks the 3.x
 * fullscreen button at game start and calls Module._cmd_savefiles() when the player leaves.
 */
export function prepareLegacyPage(ejs, win = typeof window !== "undefined" ? window : null) {
    if (!win) return;
    const parent = ejs.frontend && ejs.frontend.elements && ejs.frontend.elements.parent;
    if (parent && parent.getBoundingClientRect().height < 100) {
        Object.assign(parent.style, { position: "fixed", inset: "0", width: "100%", height: "100%" });
    }
    if (typeof win.Module === "undefined") {
        win.Module = { _cmd_savefiles: () => { if (ejs.started && ejs.gameManager) ejs.gameManager.saveSaveFiles(); } };
    }
    // Registered before the page's own start handler, which clicks [data-btn="fullscreen"]
    ejs.on("start", () => {
        const enter = ejs.frontend.elements.bottomBar && ejs.frontend.elements.bottomBar.fullscreen && ejs.frontend.elements.bottomBar.fullscreen[0];
        if (enter) enter.setAttribute("data-btn", "fullscreen");
    });
    // Exit goes back to the game list, which the frontend shows when the #game hash goes away
    ejs.on("exit", () => {
        if (win.location && win.location.hash === "#game" && win.history) win.history.back();
    });
}

// RomM's Quit button in the player's menu bar: the exit-arrow icon (same as our own hidden Exit button, so `skip`
// takes ours out). It flushes the save, then shows the game page.
const ROMM_QUIT_ICON = "9.999939 12 L 21 12";
export function findRommQuitButton(doc, skip = []) {
    const bar = doc && typeof doc.querySelector === "function" ? doc.querySelector(".ejs_menu_bar") : null;
    if (!bar) return null;
    const found = Array.from(bar.querySelectorAll(".ejs_menu_button")).filter(b => {
        if (skip.includes(b)) return false;
        const paths = b.querySelectorAll("path");
        return Array.from(paths).some(p => String(p.getAttribute("d") || "").includes(ROMM_QUIT_ICON));
    });
    return found.length ? found[found.length - 1] : null;
}

/** The game page a RomM player was opened from: /rom/<id>/ejs → /rom/<id> */
export function rommExitUrl(win = typeof window !== "undefined" ? window : null) {
    const m = win && win.location ? /^(.*\/rom\/[^/]+)\/ejs\/?$/.exec(win.location.pathname) : null;
    return m ? m[1] : null;
}

/** A core that quit by itself under RomM: sync the save, then run RomM's own Quit. False when its button isn't there */
export function rommQuit(ejs, doc = typeof document !== "undefined" ? document : null) {
    const bar = ejs.frontend && ejs.frontend.elements && ejs.frontend.elements.bottomBar;
    const button = findRommQuitButton(doc, (bar && bar.exit) || []);
    if (!button) return false;
    try {
        if (ejs.started && ejs.gameManager) ejs.gameManager.saveSaveFiles();
    } catch (e) {
        console.warn("[EJS SAVES] Save before RomM quit failed", e);
    }
    button.click();
    return true;
}

/**
 * The save file a host wrote back this session somewhere other than where the core looks: the newest file with the
 * same extension as target, written at or after since and newer than target. files = [{ path, mtime }]; null if none.
 */
export function pickHostRestoredSave(files, target, since, targetMtime = -Infinity) {
    if (typeof target !== "string" || !target || !Array.isArray(files)) return null;
    const dot = target.lastIndexOf(".");
    const ext = dot > target.lastIndexOf("/") ? target.slice(dot).toLowerCase() : "";
    let best = null;
    for (const f of files) {
        if (!f || typeof f.path !== "string" || f.path === target) continue;
        if (!f.path.toLowerCase().endsWith(ext) || (ext === "" && f.path.slice(f.path.lastIndexOf("/")).includes("."))) continue;
        if (!(f.mtime >= since) || !(f.mtime > targetMtime)) continue;
        if (!best || f.mtime > best.mtime) best = f;
    }
    return best ? best.path : null;
}

/**
 * DOSBox Pure keeps game saves and AUTOBOOT.DBP in <content name>.pure.zip, not in the .srm a host syncs.
 * For hosts that sync one raw save file, the .srm carries the zip behind a short header (RomM refuses plain zips there).
 */
export const PURE_SAVE_MAGIC = new Uint8Array([0x45, 0x53, 0x50, 0x55, 0x52, 0x45, 0x31, 0x0a]); // "ESPURE1\n"

export function pureZipPath(srmPath) {
    if (typeof srmPath !== "string" || !srmPath) return null;
    const cut = srmPath.lastIndexOf("/");
    let dir = cut >= 0 ? srmPath.slice(0, cut) : "";
    const name = (cut >= 0 ? srmPath.slice(cut + 1) : srmPath).replace(/\.srm$/i, "");
    // RetroArch's per-core save folder already has DOSBox Pure's folder name
    if (!/\/DOSBox-pure$/.test(dir)) dir += "/DOSBox-pure";
    return dir + "/" + name + ".pure.zip";
}

export function wrapPureSave(zip) {
    const out = new Uint8Array(PURE_SAVE_MAGIC.length + zip.length);
    out.set(PURE_SAVE_MAGIC);
    out.set(zip, PURE_SAVE_MAGIC.length);
    return out;
}

// The zip inside a wrapped save, or null when the bytes aren't one
export function unwrapPureSave(bytes) {
    if (!bytes || bytes.length < PURE_SAVE_MAGIC.length) return null;
    for (let i = 0; i < PURE_SAVE_MAGIC.length; i++) if (bytes[i] !== PURE_SAVE_MAGIC[i]) return null;
    return bytes.subarray(PURE_SAVE_MAGIC.length);
}

function sameBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function readIfExists(FS, path) {
    return FS.analyzePath(path).exists ? FS.readFile(path) : null;
}

/**
 * Copies DOSBox Pure's .pure.zip into the wrapped .srm (direction "out") or back (direction "in").
 * Returns true when a file was written.
 */
export function syncPureSave(FS, srmPath, direction, writeFile) {
    const zipPath = pureZipPath(srmPath);
    if (!zipPath) return false;
    if (direction === "out") {
        const zip = readIfExists(FS, zipPath);
        if (!zip) return false;
        const wrapped = wrapPureSave(zip);
        if (sameBytes(readIfExists(FS, srmPath), wrapped)) return false;
        writeFile(srmPath, wrapped);
        return true;
    }
    const zip = unwrapPureSave(readIfExists(FS, srmPath));
    if (!zip || sameBytes(readIfExists(FS, zipPath), zip)) return false;
    writeFile(zipPath, zip.slice());
    return true;
}

/**
 * PrBoom writes one file per save slot to <save path without extension>/prbmsav<n>.dsg. For hosts that sync one
 * save file, that file carries all of them: "ESDSG1\n", then per file a u16 name length, the name, a u32 size, the bytes.
 */
export const DSG_SAVE_MAGIC = new Uint8Array([0x45, 0x53, 0x44, 0x53, 0x47, 0x31, 0x0a]); // "ESDSG1\n"
const DSG_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

export function dsgFolderPath(savePath) {
    if (typeof savePath !== "string" || !savePath) return null;
    const cut = savePath.lastIndexOf("/");
    const dot = savePath.lastIndexOf(".");
    return dot > cut ? savePath.slice(0, dot) : savePath + ".d";
}

// files = [{ name, data }] sorted by name; names must match DSG_NAME
export function packDsgSaves(files) {
    const enc = new TextEncoder();
    const parts = files.map((f) => ({ name: enc.encode(f.name), data: f.data }));
    let size = DSG_SAVE_MAGIC.length;
    for (const p of parts) size += 6 + p.name.length + p.data.length;
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    out.set(DSG_SAVE_MAGIC);
    let at = DSG_SAVE_MAGIC.length;
    for (const p of parts) {
        view.setUint16(at, p.name.length, true);
        out.set(p.name, at + 2);
        at += 2 + p.name.length;
        view.setUint32(at, p.data.length, true);
        out.set(p.data, at + 4);
        at += 4 + p.data.length;
    }
    return out;
}

// [{ name, data }] from a bundle, or null when the bytes aren't a whole, valid one
export function unpackDsgSaves(bytes) {
    if (!bytes || bytes.length < DSG_SAVE_MAGIC.length) return null;
    for (let i = 0; i < DSG_SAVE_MAGIC.length; i++) if (bytes[i] !== DSG_SAVE_MAGIC[i]) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dec = new TextDecoder();
    const files = [];
    let at = DSG_SAVE_MAGIC.length;
    while (at < bytes.length) {
        if (at + 2 > bytes.length) return null;
        const nameLen = view.getUint16(at, true);
        if (at + 2 + nameLen + 4 > bytes.length) return null;
        const name = dec.decode(bytes.subarray(at + 2, at + 2 + nameLen));
        at += 2 + nameLen;
        const size = view.getUint32(at, true);
        if (at + 4 + size > bytes.length || !DSG_NAME.test(name)) return null;
        files.push({ name, data: bytes.subarray(at + 4, at + 4 + size) });
        at += 4 + size;
    }
    return files;
}

// UZDoom keeps its savegames in <save dir>/uzdoom/savegames/*.zds
export function zdsFolderPath(savePath) {
    if (typeof savePath !== "string" || !savePath) return null;
    const cut = savePath.lastIndexOf("/");
    return (cut > 0 ? savePath.slice(0, cut) : "") + "/uzdoom/savegames";
}

const SAVE_BUNDLES = {
    prboom: { folder: dsgFolderPath, ext: /\.dsg$/i },
    uzdoom: { folder: zdsFolderPath, ext: /\.zds$/i }
};

/**
 * Packs a Doom core's savegame files (PrBoom .dsg, UZDoom .zds) into the host's save file (direction "out") or
 * unpacks them (direction "in"). Unpacking never removes files the bundle doesn't have. Returns true when a file was written.
 */
export function syncDsgSaves(FS, savePath, direction, writeFile, core = "prboom") {
    const kind = SAVE_BUNDLES[core];
    const dir = kind && kind.folder(savePath);
    if (!dir) return false;
    if (direction === "out") {
        if (!FS.analyzePath(dir).exists) return false;
        const names = FS.readdir(dir).filter((n) => kind.ext.test(n) && DSG_NAME.test(n) && FS.isFile(FS.stat(dir + "/" + n).mode)).sort();
        if (!names.length) return false;
        const bundle = packDsgSaves(names.map((n) => ({ name: n, data: FS.readFile(dir + "/" + n) })));
        if (sameBytes(readIfExists(FS, savePath), bundle)) return false;
        writeFile(savePath, bundle);
        return true;
    }
    const files = unpackDsgSaves(readIfExists(FS, savePath));
    if (!files) return false;
    let wrote = false;
    for (const f of files) {
        if (!kind.ext.test(f.name)) continue;
        const path = dir + "/" + f.name;
        if (sameBytes(readIfExists(FS, path), f.data)) continue;
        writeFile(path, f.data.slice());
        wrote = true;
    }
    return wrote;
}

// Where a RomM install serves seek indexes (docs/romm.md); EJS_seekIndexBase changes it, false turns lookups off
export const ROMM_SEEK_INDEX_BASE = "/emulatorstream/idx/";
// Where a RomM install serves DOS launch hints (docs/dos-launch.md); EJS_dosLaunchBase changes it, false turns them off
export const ROMM_DOS_LAUNCH_BASE = "/emulatorstream/hints/";

// URL of <base><library path of the zip>.json, or null when there is none to ask for
export function rommDosLaunchUrl(config, rom) {
    const base = config.dosLaunchBase === undefined ? ROMM_DOS_LAUNCH_BASE : config.dosLaunchBase;
    if (typeof base !== "string" || !base || !rom || rom.multiFile || typeof rom.fullPath !== "string" || !/\.zip$/i.test(rom.fullPath)) return null;
    const page = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), page).origin;
    const rel = rom.fullPath.split("/").filter((p) => p && p !== "." && p !== "..").map(encodeURIComponent).join("/");
    return new URL(base.replace(/\/?$/, "/") + rel + ".json", origin).href;
}

// The rom's launch hint from the RomM install's hint folder; null when it has none (404)
export async function rommDosLaunch(config, rom, fetchFn = fetch) {
    const url = rommDosLaunchUrl(config, rom);
    if (!url) return null;
    const res = await fetchFn(url, { credentials: "same-origin", cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
}

/**
 * Seek index URL for a RomM rom: <base><library path of the zip/7z/rar>.esidx, or null when there is none to ask for.
 * RomM answers any name under /content/ with the rom itself, so the content URL is never used for this.
 */
export function rommSeekIndexUrl(config, rom) {
    const base = config.seekIndexBase === undefined ? ROMM_SEEK_INDEX_BASE : config.seekIndexBase;
    if (typeof base !== "string" || !base || !rom || rom.multiFile || typeof rom.fullPath !== "string" || !/\.(zip|7z|rar)$/i.test(rom.fullPath)) return null;
    const page = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), page).origin;
    const rel = rom.fullPath.split("/").filter((p) => p && p !== "." && p !== "..").map(encodeURIComponent).join("/");
    return new URL(base.replace(/\/?$/, "/") + rel + ".esidx", origin).href;
}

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

const IWAD_KINDS = new Set(Object.values(IWAD_FILES));

// Names of the members of a zip, read by Range (end record + central directory); null if it can't be read
export async function zipMemberNames(url, size, fetchFn = fetch) {
    const range = async (from, len) => {
        const res = await fetchFn(url, { headers: { Range: "bytes=" + from + "-" + (from + len - 1) }, credentials: "same-origin" });
        if (res.status !== 206) throw new Error("no Range support (HTTP " + res.status + ")");
        return new Uint8Array(await res.arrayBuffer());
    };
    const tailLen = Math.min(size, 65557);
    const tail = await range(size - tailLen, tailLen);
    const t = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (t.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const count = t.getUint16(eocd + 10, true), cdSize = t.getUint32(eocd + 12, true), cdOffset = t.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff || cdOffset + cdSize > size || cdSize > 1 << 20) return null;
    const tailStart = size - tailLen;
    const cd = cdOffset >= tailStart ? tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize) : await range(cdOffset, cdSize);
    const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const latin1 = new TextDecoder("latin1"), utf8 = new TextDecoder("utf-8");
    const names = [];
    for (let i = 0, p = 0; i < count && p + 46 <= cd.length && v.getUint32(p, true) === 0x02014b50; i++) {
        const flags = v.getUint16(p + 8, true), nLen = v.getUint16(p + 28, true), xLen = v.getUint16(p + 30, true), cLen = v.getUint16(p + 32, true);
        names.push((flags & 0x800 ? utf8 : latin1).decode(cd.subarray(p + 46, p + 46 + nLen)));
        p += 46 + nLen + xLen + cLen;
    }
    return names;
}

// IWAD kind a rom holds: a plain IWAD file, or a zip with an IWAD-named member; null when it holds none
export function rommRomIwadKind(url, rom, fetchFn = fetch) {
    return fileIwadKind(url, rom.fs_name, rom.fs_size_bytes, fetchFn);
}

// IWAD kind of a host file by name + size, read by Range (any host)
export async function fileIwadKind(url, fileName, fileSize, fetchFn = fetch) {
    const name = String(fileName || "");
    const size = Number(fileSize || 0);
    if (/\.(wad|iwad)$/i.test(name)) {
        const res = await fetchFn(url, { headers: { Range: "bytes=0-3" }, credentials: "same-origin" });
        if (res.status !== 206) return null;
        const b = new Uint8Array(await res.arrayBuffer());
        if (String.fromCharCode(...b.subarray(0, 4)) !== "IWAD") return null;
        return kindFromName(name.replace(/\.[^.]*$/, "")) || "doom";
    }
    if (!/\.zip$/i.test(name) || !size) return null;
    const members = await zipMemberNames(url, size, fetchFn);
    for (const m of members || []) {
        const k = IWAD_FILES[m.split("/").pop().toLowerCase()];
        if (k) return k;
    }
    return null;
}

/**
 * IWADs a RomM install has for a Doom game: the platform's firmware .wad files, then the base games on the same
 * platform (roms that are an IWAD or a zip holding one). Returns { kind: url }; answers per rom are cached.
 */
export async function rommDoomIwads(config, rom, fetchFn = fetch, store = typeof localStorage !== "undefined" ? localStorage : null) {
    if (!rom || rom.platformId == null) return {};
    const base = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), base).origin;
    const out = {};
    try {
        for (const url of await rommFirmware(config, rom, fetchFn)) {
            const file = decodeURIComponent(url.split("/").pop());
            const kind = IWAD_FILES[file.toLowerCase()] || (/\.(wad|iwad)$/i.test(file) && kindFromName(file.replace(/\.[^.]*$/, "")));
            if (kind && kind !== "final" && !out[kind]) out[kind] = url;
        }
    } catch (e) {}
    const res = await fetchFn(origin + "/api/roms?platform_ids=" + encodeURIComponent(rom.platformId) + "&limit=500", { credentials: "same-origin" });
    if (!res.ok) return out;
    const j = await res.json();
    const roms = (Array.isArray(j) ? j : j.items || []).filter((r) => r && r.id != null && String(r.id) !== String(config.gameId)
        && typeof r.fs_name === "string" && kindFromName(r.fs_name.replace(/\.[^.]*$/, "")));
    // Full games first: "Ultimate Doom" before "DOOM V1.2"
    roms.sort((a, b) => (/ultimate/i.test(b.fs_name) ? 1 : 0) - (/ultimate/i.test(a.fs_name) ? 1 : 0));
    const cacheKey = "EmulatorStream-doomIwadRoms:" + origin + ":" + rom.platformId;
    let cache = {};
    try { cache = JSON.parse((store && store.getItem(cacheKey)) || "{}") || {}; } catch (e) {}
    const kinds = await Promise.all(roms.map(async (r) => {
        const tag = r.id + ":" + (r.fs_size_bytes || 0) + ":" + (r.updated_at || "");
        if (cache[r.id] && cache[r.id].tag === tag) return cache[r.id].kind;
        const url = origin + "/api/roms/" + encodeURIComponent(r.id) + "/content/" + encodeURIComponent(r.fs_name);
        let kind = null;
        try { kind = await rommRomIwadKind(url, r, fetchFn); } catch (e) { return null; }
        cache[r.id] = { tag, kind };
        return kind;
    }));
    try { if (store) store.setItem(cacheKey, JSON.stringify(cache)); } catch (e) {}
    roms.forEach((r, i) => {
        const kind = kinds[i];
        if (kind && IWAD_KINDS.has(kind) && !out[kind]) out[kind] = origin + "/api/roms/" + encodeURIComponent(r.id) + "/content/" + encodeURIComponent(r.fs_name);
    });
    return out;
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
    const saves = (Array.isArray(rom.user_saves) ? rom.user_saves : [])
        .filter((s) => s && typeof s.download_path === "string")
        .map((s) => ({ id: s.id, emulator: s.emulator || null, updatedAt: s.updated_at || "", downloadPath: s.download_path }));
    return {
        platform: rom.platform_slug || null, platformId: rom.platform_id ?? null, raHash: rom.ra_hash || null,
        fullPath: typeof rom.full_path === "string" ? rom.full_path : null, multiFile: !!rom.has_multiple_files, saves
    };
}

// The save RomM's player loads when none is picked: the newest one this core wrote
export function newestCoreSave(rom, core) {
    const list = (rom && Array.isArray(rom.saves) ? rom.saves : []).filter((s) => s.emulator === core);
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return list[0] || null;
}

/**
 * DOSBox Pure reads its save when it mounts C:, before RomM's player restores saves (game start),
 * so the newest DOSBox Pure save is fetched before the core starts. Returns the .pure.zip bytes or null.
 */
export async function rommPureSave(config, rom, fetchFn = fetch) {
    const save = newestCoreSave(rom, "dosbox_pure");
    if (!save) return null;
    const base = typeof location !== "undefined" ? location.href : "http://localhost/";
    const origin = new URL(String(config.gameUrl || "/"), base).origin;
    const url = new URL(save.downloadPath, origin);
    if (url.origin !== origin) return null;
    const res = await fetchFn(url.href, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const zip = unwrapPureSave(new Uint8Array(await res.arrayBuffer()));
    return zip ? zip.slice() : null;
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

const ISOLATION_RELOAD_KEY = "ejs_isolation_reload";

/**
 * Reloads the page once so the server's COOP/COEP headers apply. Returns true when a reload was started.
 * The sessionStorage guard stops a loop when the reloaded page still isn't isolated.
 */
export function reloadForIsolation(win = typeof window !== "undefined" ? window : null) {
    if (!win || !win.isSecureContext || win.crossOriginIsolated) return false;
    let store;
    try { store = win.sessionStorage; } catch (e) { return false; }
    if (!store) return false;
    const page = win.location.pathname + win.location.search;
    if (store.getItem(ISOLATION_RELOAD_KEY) === page) {
        store.removeItem(ISOLATION_RELOAD_KEY);
        return false;
    }
    store.setItem(ISOLATION_RELOAD_KEY, page);
    win.location.reload();
    return true;
}

export function clearIsolationReload(win = typeof window !== "undefined" ? window : null) {
    try { if (win && win.sessionStorage) win.sessionStorage.removeItem(ISOLATION_RELOAD_KEY); } catch (e) { /* storage blocked */ }
}

export function detectHost(config = {}) {
    if (typeof config.host === "string" && config.host) {
        const name = config.host.toLowerCase();
        return HOST_PROFILES[name] ? name : null;
    }
    const url = typeof config.gameUrl === "string" ? config.gameUrl : "";
    if (config.gameId != null && /\/api\/roms\/\d+\/content\//.test(url)) return "romm";
    if (/\/api\/v1(?:\.\d+)?\/Games\/\d+\/(?:roms|romgroup)\/\d+\//.test(url)) return "gaseous";
    if (config.gameId != null && /\/rest\/file\/\d+(?:[?#]|$)/.test(url)) return "retrom";
    if (/^(?:\.\/)?user\/[^/]+\/roms\/[^/]/.test(url)) return "linuxserver";
    return null;
}

export const DOOM_CORE_MIGRATED = "EmulatorStream-doomUzdoomDefault";

/**
 * RomM remembers the last core per platform and per game ([user:<id>:]player:<slug|id>:core). A "prboom" kept from before
 * UZDoom became the default Doom core moves to UZDoom, once per browser; a later pick of PrBoom stays.
 * Returns true when this start was switched to UZDoom.
 */
export function rommDoomCoreMigration(config, storage) {
    if (!storage || !["prboom", "doom"].includes(config.system)) return false;
    try {
        if (storage.getItem(DOOM_CORE_MIGRATED)) return false;
        storage.setItem(DOOM_CORE_MIGRATED, "1");
        const keys = [], settings = [];
        for (let i = 0; i < storage.length; i++) {
            const k = storage.key(i);
            if (/^(?:user:[^:]+:)?player:[^:]+:core$/.test(k) && storage.getItem(k) === "prboom") keys.push(k);
            if (/^ejs-.+-settings$/.test(k) && /"retroarch_core":"prboom"/.test(storage.getItem(k) || "")) settings.push(k);
        }
        // The player's own Core setting (per game) picked PrBoom the same way
        for (const k of settings) {
            const v = JSON.parse(storage.getItem(k));
            v.settings.retroarch_core = "uzdoom";
            storage.setItem(k, JSON.stringify(v));
        }
        if (!keys.length && !settings.length) return false;
        for (const k of keys) storage.setItem(k, "uzdoom");
        if (config.system === "prboom") config.system = "uzdoom";
        return true;
    } catch (e) {
        return false;
    }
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
    if (profile.startOnLoad && config.startOnLoad === undefined) config.startOnLoad = true;
    if (name === "romm" && typeof window !== "undefined" && rommDoomCoreMigration(config, window.localStorage)) {
        window.EJS_core = "uzdoom";
        console.log("[EmulatorStream] Doom now starts on UZDoom (RomM had PrBoom remembered from before; pick PrBoom in the core list to go back)");
    }
    return profile;
}
