// How each game file is loaded: streamed by Range, loaded whole, fetched on demand, or mounted as zip members.
// Pure rules (no DOM, no network) so they can be unit tested and listed by emulator.streamDecisions().
import * as CONSTS from "./consts.js";

const MiB = 1024 * 1024;

// Files at least this big are streamed by default (manifest files with no `stream` flag, plain game URLs)
export const WHOLE_FILE_LIMIT = 8 * MiB;
// Deflate zip members at least this big use the seek index (or load before start when there is none)
export const BIG_MEMBER = 8 * MiB;
// On-demand files at least this big may serve small reads from a head fetch before the whole file arrives
export const HEAD_MIN_SIZE = 8 * MiB;

export const MODES = ["stream", "whole", "ondemand", "members", "skip"];

const ARCHIVE_RE = /\.(zip|7z|rar)$/i;
const ZIP_RE = /\.zip$/i;
const DISC_IMAGE_RE = /\.(iso|bin|img|chd|cue|cso|pbp|mdf|mds|ccd|toc|gdi|nrg|ecm|m3u|cdi)$/i;

export function isArchive(path) {
    return ARCHIVE_RE.test(path || "");
}

export function isZip(path) {
    return ZIP_RE.test(path || "");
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

// Every member of the zip index is stored or Deflate with known offsets
export function zipIndexUsable(zip) {
    return !!(zip && Array.isArray(zip.entries) && zip.entries.length &&
        zip.entries.every((e) => typeof e.name === "string" && (e.name.endsWith("/") || ((e.method === 0 || e.method === 8) && Number.isInteger(e.dataOffset) && Number.isInteger(e.csize) && Number.isInteger(e.size)))));
}

// Boot zip whose members are mounted one by one (streaming-protocol.md §2.5.3)
export function zipMembersMode(f, bootArchive, config = {}) {
    return !!(bootArchive && config.zipMembers !== false && f.stream && f.size > 0 && isZip(f.path) && zipIndexUsable(f.zip));
}

// Members mode only looks up a seek index when a big Deflate member would need one
export function needsSeekIndex(zip) {
    return !!(zip && Array.isArray(zip.entries) && zip.entries.some((e) => e.method === 8 && e.size >= BIG_MEMBER));
}

/**
 * Mode of one member of a zip in members mode.
 * hasPoints = the seek index has restart points for it.
 */
export function memberMode(e, hasPoints) {
    if (e.method === 0) return { mode: "stream", reason: "stored member, read by Range inside the zip" };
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
    if (v === false) return { probe: false, zipIndex: false, reason: "host turned streaming off (EJS_streamGameUrl=false)" };
    if (typeof ctx.url !== "string") return { probe: false, zipIndex: false, reason: "game is not a URL" };
    if (/^(blob|data):/i.test(ctx.url)) return { probe: false, zipIndex: false, reason: "game is a local blob/data URL" };
    const zipUrl = !!ctx.zipUrl;
    const zipCore = coreMountsZip(ctx.core);
    const members = !zipCore && !ctx.dontExtract && ctx.zipMembers !== false && zipUrl;
    if (v === true) return { probe: true, zipIndex: members, reason: "host asked to stream (EJS_streamGameUrl=true)" };
    if (zipCore) return { probe: true, zipIndex: false, reason: ctx.core + " mounts the zip itself" };
    if (members) return { probe: true, zipIndex: true, reason: "zip URL, members may be mounted" };
    return { probe: false, zipIndex: false, reason: "not a zip and the host didn't ask to stream" };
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
    const skip = new Set();
    if (bootFile && zipMembersMode(bootFile, bootArchive(bootFile), config)) skip.add(bootFile.path + ".esidx");
    return stream.files.map((f) => {
        const ba = bootArchive(f);
        const d = { path: f.path, size: f.size, mode: "whole", reason: "", bootArchive: ba, extract: false, firstDisc: f.path === firstDisc };
        if (skip.has(f.path)) {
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
    if (config.autoDiscSwap === false) return { on: false, reason: "host turned auto disc swap off (EJS_autoDiscSwap=false)" };
    if (discCount < 2) return { on: false, reason: "not a disk set" };
    if (CONSTS.wholeDiskCores.includes(core)) return { on: false, reason: core + " reads each disk whole on insert" };
    return { on: true, reason: "disk reads watched for prompts" };
}
