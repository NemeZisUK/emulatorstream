// How each game file is loaded: streamed by Range, loaded whole, fetched on demand, or mounted as zip members.
// Pure rules (no DOM, no network) so they can be unit tested and listed by emulator.streamDecisions().
import * as CONSTS from "./consts.js";
import { rarGroups } from "./archiverar.js";

const MiB = 1024 * 1024;

// Files at least this big are streamed by default (manifest files with no `stream` flag, plain game URLs)
export const WHOLE_FILE_LIMIT = 8 * MiB;
// Deflate zip members at least this big use the seek index (or load before start when there is none)
export const BIG_MEMBER = 8 * MiB;
// On-demand files at least this big may serve small reads from a head fetch before the whole file arrives
export const HEAD_MIN_SIZE = 8 * MiB;

export const MODES = ["stream", "whole", "ondemand", "members", "skip"];

const GiB = 1024 * MiB;
const ARCHIVE_RE = /\.(zip|7z|rar)$/i;
const ZIP_RE = /\.zip$/i;
const DISC_IMAGE_RE = /\.(iso|bin|img|chd|cue|cso|pbp|mdf|mds|ccd|toc|gdi|nrg|ecm|m3u|cdi)$/i;
// Single-file disc images worth a size probe when given as a plain game URL
const DISC_URL_RE = /\.(chd|iso|cso|pbp)$/i;
// Track data of a cue/gdi/ccd/toc set
const TRACK_RE = /\.(bin|img|iso|raw|wav|ogg|flac|mp3|aif|aiff)$/i;
const SHEET_RE = /\.(cue|gdi|ccd|toc)$/i;

// ---- RAM budget ----
// Memory the game files may take when loaded whole: a quarter of the device RAM, 256 MiB to 2 GiB.
// env = { deviceMemory (GB, navigator.deviceMemory), mobile, overrideMB (EJS_streamMemoryBudget) }
export function memoryBudget(env = {}) {
    const mb = Number(env.overrideMB);
    if (Number.isFinite(mb) && mb > 0) return { bytes: Math.floor(mb * MiB), reason: "host set " + mb + " MB (EJS_streamMemoryBudget)" };
    let gb = Number(env.deviceMemory);
    let src = "device reports " + gb + " GB";
    if (!(gb > 0)) {
        gb = env.mobile ? 2 : 4;
        src = (env.mobile ? "phone" : "desktop") + " default " + gb + " GB";
    }
    return { bytes: Math.min(2 * GiB, Math.max(256 * MiB, Math.floor(gb * GiB / 4))), reason: src };
}

// Stream block cache: EJS_streamCacheSize (MB, >= 4) or 1/16 of the RAM budget, 32 to 128 MiB
export function cacheBytes(budget, overrideMB) {
    const mb = Number(overrideMB);
    if (Number.isFinite(mb) && mb >= 4) return Math.floor(mb * MiB);
    return Math.min(128 * MiB, Math.max(32 * MiB, Math.floor(budget.bytes / 16 / MiB) * MiB));
}

// RAM a whole load needs: archives are held once packed and once unpacked
export function wholeLoadBytes(size, extract) {
    return extract ? size * 2 : size;
}

export function formatBytes(n) {
    return n >= GiB ? (n / GiB).toFixed(1) + " GB" : Math.max(1, Math.round(n / MiB)) + " MB";
}

// Error shown before any download when a game can't be streamed and doesn't fit the RAM budget
export function tooBigMessage(size, budget, mode) {
    const head = "This game is " + formatBytes(size) + ", too big to load into memory on this device (limit " + formatBytes(budget.bytes) + ").";
    return head + (mode === "whole" ? " Set Streaming mode to Auto in the settings to stream it." : " The game server needs Range support to stream it.");
}

// ---- settings: host config + player choices ----
export const STREAM_MODES = ["auto", "stream", "whole"];
export const CACHE_CHOICES = ["auto", "32", "64", "128", "256"];
export const BADGE_MODES = ["auto", "on", "off"];
export const SETTING_KEYS = ["mode", "cacheSize", "preload", "autoDiscSwap", "badge", "indexWait"];
// Player setting ids (saved per game with the other settings)
export const SETTING_IDS = { mode: "ejs_stream_mode", cacheSize: "ejs_stream_cache", preload: "ejs_stream_preload", autoDiscSwap: "ejs_auto_disc_swap", badge: "ejs_stream_badge", indexWait: "ejs_stream_index_wait" };

// EJS_streamLock: true = every setting, or a list (array or comma string) of SETTING_KEYS
export function lockedSettings(lock) {
    if (lock === true) return new Set(SETTING_KEYS);
    if (typeof lock === "string") lock = lock.split(",").map((s) => s.trim());
    if (Array.isArray(lock)) return new Set(lock.filter((k) => SETTING_KEYS.includes(k)));
    return new Set();
}

const onOff = (v) => (v === "enabled" ? true : v === "disabled" ? false : undefined);

/**
 * Effective streaming settings: the player's saved choice wins unless the host locked that setting, then the
 * host's value, then the default. host = emulator config, player = { mode, cacheSize, preload, autoDiscSwap }
 * as saved by the settings menu (strings). Returns { mode, cacheMB (null = auto), preload, autoDiscSwap, badge, indexWait,
 * locked, source }.
 */
export function streamSettings(host = {}, player = {}) {
    const locked = lockedSettings(host.streamLock);
    const source = {};
    const pick = (key, playerVal, hostVal, def) => {
        if (!locked.has(key) && playerVal !== undefined) {
            source[key] = "player";
            return playerVal;
        }
        if (hostVal !== undefined) {
            source[key] = "host";
            return hostVal;
        }
        source[key] = "default";
        return def;
    };
    const hostCache = Number(host.streamCacheSize);
    const playerCache = player.cacheSize === "auto" ? null : CACHE_CHOICES.includes(String(player.cacheSize)) ? Number(player.cacheSize) : undefined;
    return {
        mode: pick("mode", STREAM_MODES.includes(player.mode) ? player.mode : undefined, STREAM_MODES.includes(host.streamMode) ? host.streamMode : undefined, "auto"),
        cacheMB: pick("cacheSize", playerCache, Number.isFinite(hostCache) && hostCache >= 4 ? hostCache : undefined, null),
        preload: pick("preload", onOff(player.preload), typeof host.streamPreload === "boolean" ? host.streamPreload : undefined, false),
        autoDiscSwap: pick("autoDiscSwap", onOff(player.autoDiscSwap), typeof host.autoDiscSwap === "boolean" ? host.autoDiscSwap : undefined, true),
        badge: pick("badge", BADGE_MODES.includes(player.badge) ? player.badge : undefined, BADGE_MODES.includes(host.streamBadge) ? host.streamBadge : undefined, "auto"),
        indexWait: pick("indexWait", onOff(player.indexWait), typeof host.streamIndexWait === "boolean" ? host.streamIndexWait : undefined, false),
        locked: SETTING_KEYS.filter((k) => locked.has(k)),
        source
    };
}

// Config the load rules read: the host config with the effective settings applied
export function modeConfig(config, s) {
    const c = Object.assign({}, config, { streamMode: s.mode, streamCacheSize: s.cacheMB, autoDiscSwap: s.autoDiscSwap });
    if (s.mode === "stream") Object.assign(c, { streamGameUrl: true, zipMembers: true, lazyDiscs: true });
    if (s.mode === "whole") Object.assign(c, { zipMembers: false, lazyDiscs: false });
    return c;
}

/**
 * Background preload: which files fit the RAM left after the whole loads. files = [{ path, bytes }] in priority
 * order (bytes = RAM the full copy takes, 0 when already in RAM). Returns { take, skip, bytes, room }.
 */
export function preloadPlan(files, budget, usedBytes) {
    const room = Math.max(0, budget.bytes - (usedBytes || 0));
    const take = [], skip = [];
    let bytes = 0;
    for (const f of files) {
        if (!(f.bytes > 0)) continue;
        if (bytes + f.bytes <= room) {
            take.push(f.path);
            bytes += f.bytes;
        } else {
            skip.push(f.path);
        }
    }
    return { take, skip, bytes, room };
}

// ---- link speed ----
// Drive speed (multiples of 1x CD) of the systems each streaming core plays
const DRIVE_SPEED = {
    genesis_plus_gx: 1, picodrive: 1, mednafen_pce: 1, neocd: 1, same_cdi: 1,
    pcsx_rearmed: 2, mednafen_psx_hw: 2, mednafen_pcfx: 2, opera: 2, yabause: 2, yabasanshiro: 2, puae: 2,
    ppsspp: 4, dosbox_pure: 4
};
const CD_1X_MBIT = 1.41;
// Read-ahead headroom: the link should carry 4x the drive's rate
export function linkNeedMbit(core) {
    return +((DRIVE_SPEED[core] || 2) * CD_1X_MBIT * 4).toFixed(1);
}
export function slowLink(mbit, core) {
    return mbit > 0 && mbit < linkNeedMbit(core);
}

export function isArchive(path) {
    return ARCHIVE_RE.test(path || "");
}

export function isZip(path) {
    return ZIP_RE.test(path || "");
}

// Archives whose member directory can be read by Range (zip, 7z, RAR5; split 7z by its first part)
export function isMemberArchive(path) {
    return ARCHIVE_RE.test(path || "") || SPLIT_7Z_RE.test(path || "");
}

const SPLIT_7Z_RE = /^(.*\.7z)\.(0*1)$/i;
const SPLIT_RAR_RE = /^(.*\.part)(0*1)(\.rar)$/i;

/**
 * First part of a split archive (name.7z.001, name.part1.rar): { logical, part(n) } where logical is the name the
 * joined archive goes by and part(n) the file name of part n (1-based); null for any other name.
 */
export function splitArchiveParts(name) {
    let m = SPLIT_7Z_RE.exec(name || "");
    if (m) return { logical: m[1], part: (n) => m[1] + "." + String(n).padStart(m[2].length, "0") };
    m = SPLIT_RAR_RE.exec(name || "");
    if (m) return { logical: name, part: (n) => m[1] + String(n).padStart(m[2].length, "0") + m[3] };
    return null;
}

// Manifest files without a `stream` flag
export function defaultStreamFlag(size) {
    return size >= WHOLE_FILE_LIMIT;
}

// Plain game URL after the size probe: only a big file from a server that answered Range is streamed
export function urlWorthStreaming(status, size) {
    return status === 206 && size >= WHOLE_FILE_LIMIT;
}

export function coreMountsZip(core) {
    return CONSTS.zipStreamCores.includes(core);
}

// The core gets archives unextracted (arcade sets, DOSBox Pure, CD-i)
export function dontExtract(core, dontExtractIfCore, config = {}) {
    return !!(dontExtractIfCore && dontExtractIfCore.includes(core)) || config.dontExtractRom === true;
}

// A cartridge-style zip (one image the core reads whole) gains nothing from members mode
export function zipWorthMembers(zip) {
    if (!zip || !Array.isArray(zip.entries)) return false;
    const files = zip.entries.filter((e) => !e.name.endsWith("/"));
    return files.length > 1 || files.some((e) => DISC_IMAGE_RE.test(e.name));
}

// 7z coder chains the player decodes itself: big folders through a seek index (lzma, lzma2), small ones whole
const SEVENZ_INDEXED = new Set(["lzma", "lzma2"]);
const SEVENZ_WHOLE = new Set(["lzma", "lzma2", "bcj+lzma", "bcj+lzma2"]);

function sevenZipMemberUsable(zip, e) {
    if (!Array.isArray(zip.folders) || !Number.isInteger(e.folder) || !Number.isInteger(e.folderOffset) || !Number.isInteger(e.size)) return false;
    const f = zip.folders[e.folder];
    return !!(f && SEVENZ_WHOLE.has(e.method) && (SEVENZ_INDEXED.has(e.method) || f.unpackSize < BIG_MEMBER));
}

// RAR5 groups (one file, or a solid run of files) the player decodes, by member: Map entry → group
const rarGroupCache = new WeakMap();
export function rarGroupsOf(zip) {
    if (!zip || zip.kind !== "rar5" || !Array.isArray(zip.entries)) return [];
    let g = rarGroupCache.get(zip);
    if (!g) {
        g = rarGroups(zip.entries).map((x) => ({ ...x, size: x.entries.reduce((n, e) => n + e.size, 0) }));
        rarGroupCache.set(zip, g);
    }
    return g;
}

function rarMemberUsable(zip, e) {
    return e.method === "rar5" && Number.isInteger(e.dataOffset) && Number.isInteger(e.csize) && Number.isInteger(e.size) &&
        rarGroupsOf(zip).some((g) => g.entries.includes(e));
}

// Every member of the zip index is stored or Deflate with known offsets (7z/RAR5: or in a folder/group the player decodes)
export function zipIndexUsable(zip) {
    return !!(zip && Array.isArray(zip.entries) && zip.entries.length &&
        zip.entries.every((e) => typeof e.name === "string" && (e.name.endsWith("/") ||
            ((e.method === 0 || e.method === 8) && Number.isInteger(e.dataOffset) && Number.isInteger(e.csize) && Number.isInteger(e.size)) ||
            (zip.kind === "7z" && sevenZipMemberUsable(zip, e)) ||
            (zip.kind === "rar5" && rarMemberUsable(zip, e)))));
}

// Big RAR5 groups that need seek index checkpoints to stream (first member numbers)
export function rarBigGroups(zip) {
    return rarGroupsOf(zip).filter((g) => g.size >= BIG_MEMBER).map((g) => g.first);
}

// Big compressed 7z folders or RAR5 groups: they stream only through a seek index
export function archiveBigStreams(zip) {
    return sevenZipBigFolders(zip).length + rarBigGroups(zip).length;
}

// Big 7z folders that need seek index checkpoints to stream (folder numbers)
export function sevenZipBigFolders(zip) {
    if (!zip || zip.kind !== "7z" || !Array.isArray(zip.folders)) return [];
    const used = new Set(zip.entries.filter((e) => typeof e.method === "string" && Number.isInteger(e.folder)).map((e) => e.folder));
    return [...used].filter((i) => zip.folders[i].unpackSize >= BIG_MEMBER).sort((a, b) => a - b);
}

// Boot zip whose members are mounted one by one (streaming-protocol.md §2.5.3)
export function zipMembersMode(f, bootArchive, config = {}) {
    return !!(bootArchive && config.zipMembers !== false && f.stream && f.size > 0 && isMemberArchive(f.path) && zipIndexUsable(f.zip));
}

// Members mode only looks up a seek index when a big Deflate member (or big 7z folder) would need one
export function needsSeekIndex(zip) {
    return !!(zip && Array.isArray(zip.entries) && (zip.entries.some((e) => e.method === 8 && e.size >= BIG_MEMBER) || archiveBigStreams(zip)));
}

/**
 * Mode of one member of a zip in members mode.
 * hasPoints = the seek index has restart points for it.
 */
export function memberMode(e, hasPoints) {
    if (e.method === 0) return { mode: "stream", reason: "stored member, read by Range inside the zip" };
    if (e.method === "rar5") {
        if (hasPoints) return { mode: "stream", reason: "RAR5 member, decoded from seek index checkpoints" };
        return { mode: "ondemand", reason: "RAR5 member in a small file group, unpacked before start" };
    }
    if (typeof e.method === "string") {
        if (hasPoints) return { mode: "stream", reason: "7z " + e.method + " member, decoded from seek index checkpoints" };
        return { mode: "ondemand", reason: "7z " + e.method + " member in a small folder, unpacked before start" };
    }
    if (e.size >= BIG_MEMBER && hasPoints) return { mode: "stream", reason: "big Deflate member, inflated from seek index restart points" };
    if (e.size >= BIG_MEMBER) return { mode: "ondemand", big: true, reason: "big Deflate member with no seek index, fetched whole" };
    return { mode: "ondemand", reason: "small Deflate member, fetched on first read" };
}

/**
 * No manifest: should the game URL be probed for streaming?
 * ctx = { core, dontExtract, url, streamGameUrl, zipMembers }
 * Returns { probe, zipIndex, reason }.
 */
export function urlPlan(ctx) {
    const v = ctx.streamGameUrl;
    if (typeof ctx.url !== "string") return { probe: false, zipIndex: false, reason: "game is not a URL" };
    if (/^(blob|data):/i.test(ctx.url)) return { probe: false, zipIndex: false, reason: "game is a local blob/data URL" };
    // Whole mode still probes once for the size, so a game too big for RAM stops before the download
    if (ctx.mode === "whole") return { probe: true, zipIndex: false, sizeOnly: true, reason: "streaming mode is Whole (loaded into memory)" };
    if (v === false) return { probe: false, zipIndex: false, reason: "host turned streaming off (EJS_streamGameUrl=false)" };
    const zipUrl = !!ctx.zipUrl;
    const zipCore = coreMountsZip(ctx.core);
    const members = !zipCore && !ctx.dontExtract && ctx.zipMembers !== false && zipUrl;
    if (v === true) return { probe: true, zipIndex: members, reason: "host asked to stream (EJS_streamGameUrl=true)" };
    if (zipCore) return { probe: true, zipIndex: false, reason: ctx.core + " mounts the zip itself" };
    if (members) return { probe: true, zipIndex: true, reason: "zip URL, members may be mounted" };
    if (ctx.discUrl) return { probe: true, zipIndex: false, reason: "disc image URL, streamed when the server answers Range" };
    return { probe: false, zipIndex: false, reason: "not a zip or disc image and the host didn't ask to stream" };
}

// Path of a plain game URL is a single-file disc image (chd/iso/cso/pbp)
export function isDiscUrlPath(path) {
    return DISC_URL_RE.test(path || "");
}

/**
 * Plain game URL that won't be streamed: can it be loaded whole within the RAM budget?
 * r = size probe result { status, size, length } (null when not probed). Returns null when fine, else the error.
 */
export function urlWholeCheck(r, extract, budget, mode) {
    if (!r) return null;
    const size = r.status === 206 ? r.size : r.length;
    if (!(size > 0) || wholeLoadBytes(size, extract) <= budget.bytes) return null;
    return tooBigMessage(size, budget, mode);
}

/**
 * Manifest mode: one decision per file.
 * stream = { files, boot, discs }, ctx = { dontExtract, config: { zipMembers, lazyDiscs } }
 * Returns [{ path, mode, reason, bootArchive, extract, firstDisc }] in file order.
 */
export function planFiles(stream, ctx) {
    const config = ctx.config || {};
    const boot = stream.boot;
    const bootArchive = (f) => f.path === boot && isArchive(f.path) && !ctx.dontExtract;
    const discs = stream.discs || [];
    const setPaths = discs.length > 1 ? new Set(discs.map((d) => d && d.path)) : new Set();
    const firstDisc = discs[0]?.path;
    const bootFile = stream.files.find((f) => f.path === boot);
    const hasSheet = stream.files.some((f) => SHEET_RE.test(f.path));
    const skip = new Set();
    if (bootFile && zipMembersMode(bootFile, bootArchive(bootFile), config)) skip.add(bootFile.path + ".esidx");
    return stream.files.map((f) => {
        const ba = bootArchive(f);
        const d = { path: f.path, size: f.size, mode: "whole", reason: "", bootArchive: ba, extract: false, firstDisc: f.path === firstDisc };
        if (config.streamMode === "whole") {
            if (/\.esidx$/i.test(f.path)) {
                d.mode = "skip";
                d.reason = "seek index, not needed when loading whole";
            } else if (setPaths.has(f.path) && f.size > 0 && f.role === "rom" && !ba) {
                // Disks of a set keep the on-demand file (zipped disks are unpacked for the core), all fetched before start
                d.mode = "ondemand";
                d.beforeStart = true;
                d.reason = "streaming mode is Whole: disk of a set, fetched before start";
            } else {
                d.extract = ba;
                d.reason = "streaming mode is Whole (loaded into memory before start)";
            }
        } else if (skip.has(f.path)) {
            d.mode = "skip";
            d.reason = "seek index, opened with its zip";
        } else if (zipMembersMode(f, ba, config)) {
            d.mode = "members";
            d.reason = "boot zip with a zip index, members mounted one by one";
        } else if (config.lazyDiscs !== false && setPaths.has(f.path) && !f.stream && f.size > 0 && f.role === "rom" && !ba) {
            d.mode = "ondemand";
            d.reason = d.firstDisc ? "first disk of a set, fetched before start" : "disk of a set, fetched when the core first reads it";
        } else if (f.stream && f.size > 0 && !ba) {
            d.mode = "stream";
            d.reason = "streamed by Range";
        } else if (hasSheet && !f.streamSet && f.role === "rom" && f.size > 0 && !ba && TRACK_RE.test(f.path)) {
            d.mode = "stream";
            d.reason = "CD track, read by Range when the game plays it";
        } else {
            d.extract = ba;
            if (ba) d.reason = "boot archive, loaded whole and unpacked";
            else if (f.size === 0) d.reason = "empty file";
            else if (f.stream === false && f.size >= WHOLE_FILE_LIMIT) d.reason = "manifest says stream: false";
            else d.reason = "small file (< " + (WHOLE_FILE_LIMIT / MiB) + " MiB), loaded whole";
        }
        return d;
    });
}

// RAM taken before start by files loaded whole (streamed files and later disks of a set cost nothing up front)
export function startWholeBytes(plan) {
    return plan.reduce((n, d) => n + (d.mode === "whole" ? wholeLoadBytes(d.size, d.extract) : d.mode === "ondemand" && (d.firstDisc || d.beforeStart) ? d.size : 0), 0);
}

// Manifest plan that won't fit the RAM budget: the error to show before any download, else null
export function planCheck(plan, budget, mode) {
    const n = startWholeBytes(plan);
    return n > budget.bytes ? tooBigMessage(n, budget, mode) : null;
}

/**
 * A set's disk zipped on its own (one stored/Deflate image) is unpacked in RAM and given to the core as
 * "<zip name>.<image extension>". Returns { entry, path } or null.
 */
export function singleImageMember(f, files, dontExtractArchives) {
    if (dontExtractArchives || !isZip(f.path) || !f.zip || !Array.isArray(f.zip.entries)) return null;
    const entries = f.zip.entries.filter((e) => !e.name.endsWith("/"));
    const e = entries.length === 1 ? entries[0] : null;
    const ext = e && /\.([A-Za-z0-9]{1,8})$/.exec(e.name);
    if (!ext || (e.method !== 0 && e.method !== 8)) return null;
    const path = f.path.slice(0, -4) + "." + ext[1];
    if (files.some((o) => o.path === path)) return null;
    return { entry: e, path };
}

// Floppy sets: watch disk reads for "insert disk N" prompts
export function diskPromptDetector(core, config = {}, discCount = 0) {
    if (config.autoDiscSwap === false) return { on: false, reason: "auto disc swap is off (setting or EJS_autoDiscSwap=false)" };
    if (discCount < 2) return { on: false, reason: "not a disk set" };
    if (CONSTS.wholeDiskCores.includes(core)) return { on: false, reason: core + " reads each disk whole on insert" };
    return { on: true, reason: "disk reads watched for prompts" };
}
