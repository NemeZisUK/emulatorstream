// EmulatorStream.js streaming client: manifest loading, probe and auth (docs/streaming-protocol.md).
// Whole-file loads live here; block-by-block reads are in streamfs.js.
import { defaultStreamFlag, urlWorthStreaming, isMemberArchive, zipIndexUsable, splitArchiveParts } from "./streampolicy.js";
import { read7zIndex } from "./archive7z.js";
import { readRar5Index } from "./archiverar.js";

const PROTOCOL_VERSION = 1;
const DEFAULT_BLOCK = 256 * 1024;
const RETRY_DELAYS = [250, 1000, 3000];
const ZIP_TAIL = 65557;
const ZIP_MAX_DIRECTORY = 64 * 1024 * 1024;
const ZIP_HEADER_GROUP = 256 * 1024;
const ZIP_HEADER_PARALLEL = 6;
// Most parts a split archive may have
const MAX_PARTS = 999;

const MESSAGES = {
    cors: "The game server doesn't allow this site to read its files (CORS). Host: see docs/streaming-protocol.md 1.5.",
    corsHeaders: "The game server hides the Content-Range header (CORS). Host: add Access-Control-Expose-Headers, see docs/streaming-protocol.md 1.5.",
    notFound: (path) => "Game file not found: " + path,
    changed: "The game file changed on the server while playing. Reload to start again.",
    auth: "Not allowed to read the game files (signed in? link expired?).",
    version: (n) => "This game list needs a newer EmulatorStream.js (manifest version " + n + ").",
    empty: (path) => "Game file is empty: " + path,
    badManifest: (why) => "The game list is not valid: " + why,
    http: (status, path) => "The game server answered " + status + " for " + path
};

class EJS_StreamError extends Error {
    constructor(message, kind) {
        super(message);
        this.name = "EJS_StreamError";
        this.kind = kind;
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkPath(p) {
    if (typeof p !== "string" || p === "") return "empty path";
    if (p.startsWith("/") || p.includes("\\")) return "path must be relative with / separators: " + p;
    if (p.split("/").includes("..")) return "path must not contain ..: " + p;
    return null;
}

function encodePath(p) {
    return p.split("/").map(encodeURIComponent).join("/");
}

// "bytes 0-262143/118243680" → { start, end, total }
function parseContentRange(value) {
    const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec((value || "").trim());
    if (!m) return null;
    return { start: Number(m[1]), end: Number(m[2]), total: m[3] === "*" ? null : Number(m[3]) };
}

// If-Range needs a strong validator: a strong ETag, else Last-Modified
function ifRangeValue(etag, lastModified) {
    if (etag && !etag.startsWith("W/")) return etag;
    return lastModified || null;
}

class EJS_Stream {
    /**
     * @param {object} manifest Parsed manifest
     * @param {string} manifestUrl URL the manifest came from (null for an object)
     * @param {object} auth EJS_streamAuth from the host (bearer token / getToken), optional
     */
    constructor(manifest, manifestUrl, auth, debug) {
        this.manifestUrl = manifestUrl;
        this.hostAuth = auth || null;
        this.debug = !!debug;
        this.token = (auth && typeof auth.token === "string") ? auth.token : null;
        this.setManifest(manifest);
    }

    /**
     * Load and check a manifest given as a URL or an object
     */
    static async open(source, auth, debug) {
        let manifest, manifestUrl = null;
        if (typeof source === "string") {
            manifestUrl = new URL(source, document.baseURI).href;
            manifest = await EJS_Stream.fetchManifest(manifestUrl, auth);
        } else if (source && typeof source === "object") {
            manifest = source;
        } else {
            throw new EJS_StreamError(MESSAGES.badManifest("EJS_gameManifest must be a URL or an object"), "manifest");
        }
        return new EJS_Stream(manifest, manifestUrl, auth, debug);
    }

    /**
     * No manifest: stream a single game file from its URL when the server answers Range and the file is big enough
     * to be worth it. Returns null when it isn't (the caller loads the file whole as usual).
     */
    static async fromUrl(url, auth, debug, opts = {}) {
        const abs = new URL(url, document.baseURI);
        let name;
        try { name = decodeURIComponent(abs.pathname.split("/").pop() || ""); } catch (e) { return null; }
        if (checkPath(name)) return null;
        const s = new EJS_Stream({ emulatorstream: PROTOCOL_VERSION, files: [{ path: name, size: 0, url: abs.href }] }, null, auth, debug);
        const r = await s.sizeOf(abs.href);
        if (opts.result) opts.result.probe = r;
        if (!r || !urlWorthStreaming(r.status, r.size)) {
            if (debug) console.log("[EJS STREAM] Not streaming " + name + " (" + (r ? "status " + r.status + ", size " + r.size : "no answer") + ")");
            return null;
        }
        const file = { path: name, size: r.size, url: abs.href, stream: true };
        if (r.etag && !r.etag.startsWith("W/")) file.etag = r.etag;
        // First part of a split archive: the parts next to it are probed and read as one file
        const split = opts.zipIndex ? splitArchiveParts(name) : null;
        if (split) {
            const parts = [{ url: abs.href, size: r.size, etag: file.etag }];
            for (let n = 2; n <= MAX_PARTS; n++) {
                const u = new URL(encodeURIComponent(split.part(n)), abs).href;
                const pr = await s.sizeOf(u);
                if (!pr || pr.status !== 206 || !(pr.size > 0)) break;
                parts.push({ url: u, size: pr.size, etag: pr.etag && !pr.etag.startsWith("W/") ? pr.etag : undefined });
            }
            if (parts.length > 1) {
                file.path = split.logical;
                file.size = parts.reduce((n, p) => n + p.size, 0);
                file.parts = parts;
                delete file.etag;
                if (debug) console.log("[EJS STREAM] " + name + " is part 1 of " + parts.length + " (" + file.size + " bytes in all)");
            }
        }
        s.setManifest({ emulatorstream: PROTOCOL_VERSION, files: [file], boot: file.path });
        if (opts.zipIndex && isMemberArchive(file.path)) {
            const t0 = Date.now();
            const zip = await s.readArchiveIndex(s.files[0]);
            if (!zip) {
                if (debug) console.log("[EJS STREAM] " + name + " has no usable member directory");
                return null;
            }
            // 7z/RAR members that need a decoder load the archive whole for now (step 25 workers)
            if (zip.kind !== "zip" && !zipIndexUsable(zip)) {
                if (debug) console.log("[EJS STREAM] " + name + " has compressed members (" + [...new Set(zip.entries.map((e) => e.method))].join(", ") + "), loading it whole");
                if (opts.result) opts.result.archive = zip;
                return null;
            }
            file.zip = zip;
            s.setManifest({ emulatorstream: PROTOCOL_VERSION, files: [file], boot: file.path });
            if (debug) console.log("[EJS STREAM] " + zip.kind + " directory of " + name + " read by Range: " + zip.entries.length + " members, " + zip.requests + " requests, " + (Date.now() - t0) + " ms");
        }
        return s;
    }

    /**
     * Member index of a zip, 7z or RAR5 archive read by Range: { kind, entries, requests, … } or null.
     * Entries share the zip shape (name, method, dataOffset, csize, size, crc32); method 0 = stored, read by Range.
     */
    async readArchiveIndex(file) {
        if (/\.zip$/i.test(file.path)) {
            const zip = await this.readZipIndex(file);
            return zip ? Object.assign({ kind: "zip" }, zip) : null;
        }
        const read = (start, length) => this.readRange(file, start, length);
        if (/\.7z$/i.test(file.path)) return read7zIndex(read, file.size);
        if (/\.rar$/i.test(file.path)) return readRar5Index(read, file.size, file.parts ? { volumes: file.parts.map((p) => p.size) } : {});
        return null;
    }

    // Part k of a split file as a file of its own (its own URL, size and ETag)
    partFile(file, k) {
        const p = file.parts[k];
        return { path: file.path + "#part" + (k + 1), size: p.size, url: p.url, etag: p.etag, stream: true };
    }

    /**
     * Zip index (§2.5) read from the zip itself: end record + central directory (usually one request), then each
     * member's local header for its data offset, headers close together sharing a request. Returns
     * { entries, requests } or null when it isn't a zip that can be read member by member.
     */
    async readZipIndex(file) {
        const size = file.size;
        const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
        let requests = 0;
        const read = (start, length) => { requests++; return this.readRange(file, start, length); };
        const tailLen = Math.min(size, ZIP_TAIL);
        const tailStart = size - tailLen;
        const tail = await read(tailStart, tailLen);
        const t = view(tail);
        let eocd = -1;
        for (let i = tail.length - 22; i >= 0; i--) if (t.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        if (eocd < 0) return null;
        let count = t.getUint16(eocd + 10, true), cdSize = t.getUint32(eocd + 12, true), cdOffset = t.getUint32(eocd + 16, true);
        if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            const loc = eocd - 20;
            if (loc < 0 || t.getUint32(loc, true) !== 0x07064b50) return null;
            const z64At = Number(t.getBigUint64(loc + 8, true));
            if (z64At + 56 > size) return null;
            const z = view(z64At >= tailStart && z64At + 56 <= size ? tail.subarray(z64At - tailStart, z64At - tailStart + 56) : await read(z64At, 56));
            if (z.getUint32(0, true) !== 0x06064b50) return null;
            count = Number(z.getBigUint64(32, true)); cdSize = Number(z.getBigUint64(40, true)); cdOffset = Number(z.getBigUint64(48, true));
        }
        if (count === 0 || cdOffset + cdSize > size || cdSize > ZIP_MAX_DIRECTORY) return null;
        const cdBytes = cdOffset >= tailStart ? tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize) : await read(cdOffset, cdSize);
        const cd = view(cdBytes);
        const utf8 = new TextDecoder("utf-8"), latin1 = new TextDecoder("latin1");
        const entries = [];
        let p = 0;
        for (let i = 0; i < count; i++) {
            if (p + 46 > cdBytes.length || cd.getUint32(p, true) !== 0x02014b50) return null;
            const flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true), crc = cd.getUint32(p + 16, true);
            let csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true), local = cd.getUint32(p + 42, true);
            const nLen = cd.getUint16(p + 28, true), xLen = cd.getUint16(p + 30, true), cLen = cd.getUint16(p + 32, true);
            if (p + 46 + nLen + xLen > cdBytes.length) return null;
            const name = (flags & 0x800 ? utf8 : latin1).decode(cdBytes.subarray(p + 46, p + 46 + nLen));
            for (let x = p + 46 + nLen, end = x + xLen; x + 4 <= end;) {
                const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
                if (id === 0x0001) {
                    let q = x + 4;
                    if (usize === 0xffffffff) { usize = Number(cd.getBigUint64(q, true)); q += 8; }
                    if (csize === 0xffffffff) { csize = Number(cd.getBigUint64(q, true)); q += 8; }
                    if (local === 0xffffffff) { local = Number(cd.getBigUint64(q, true)); q += 8; }
                }
                x += 4 + len;
            }
            p += 46 + nLen + xLen + cLen;
            if (name.endsWith("/")) continue;
            if (flags & 1) return null;
            entries.push({ name, method, local, csize, size: usize, crc32: (crc >>> 0).toString(16).padStart(8, "0") });
        }
        if (!entries.length) return null;
        // Local headers, grouped when they sit close together
        const byOffset = entries.slice().sort((a, b) => a.local - b.local);
        const groups = [];
        for (const e of byOffset) {
            if (e.local + 30 > size) return null;
            const g = groups[groups.length - 1];
            if (g && e.local + 30 - g.start <= ZIP_HEADER_GROUP) g.list.push(e);
            else groups.push({ start: e.local, list: [e] });
        }
        let next = 0;
        const worker = async () => {
            while (next < groups.length) {
                const g = groups[next++];
                const last = g.list[g.list.length - 1];
                const bytes = await read(g.start, last.local + 30 - g.start);
                const v = view(bytes);
                for (const e of g.list) {
                    const o = e.local - g.start;
                    if (v.getUint32(o, true) !== 0x04034b50) throw new Error("zip local header missing for " + e.name);
                    e.dataOffset = e.local + 30 + v.getUint16(o + 26, true) + v.getUint16(o + 28, true);
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(ZIP_HEADER_PARALLEL, groups.length) }, worker));
        } catch (e) {
            if (e instanceof EJS_StreamError) throw e;
            if (this.debug) console.log("[EJS STREAM]", e.message);
            return null;
        }
        if (entries.some((e) => e.dataOffset + e.csize > size)) return null;
        return { entries: entries.map(({ name, method, dataOffset, csize, size, crc32 }) => ({ name, method, dataOffset, csize, size, crc32 })), requests };
    }

    // Bytes start … start+length-1 by Range, If-Range guarded; anything but the exact 206 means the file changed
    async readRange(file, start, length) {
        if (file.parts) {
            const out = new Uint8Array(length);
            let at = 0;
            for (let k = 0; k < file.parts.length; k++) {
                const sz = file.parts[k].size;
                const a = Math.max(start, at), b = Math.min(start + length, at + sz);
                if (b > a) out.set(await this.readRange(this.partFile(file, k), a - at, b - a), a - start);
                at += sz;
            }
            return out;
        }
        const res = await this.request(file, "bytes=" + start + "-" + (start + length - 1), ifRangeValue(file.etag, null));
        if (res.status !== 206) {
            res.body?.cancel();
            if (res.status === 200) throw new EJS_StreamError(MESSAGES.changed, "changed");
            throw new EJS_StreamError(MESSAGES.http(res.status, file.path), "http");
        }
        const cr = parseContentRange(res.headers.get("Content-Range"));
        if (!cr || cr.start !== start || cr.end !== start + length - 1 || (cr.total !== null && cr.total !== file.size)) {
            res.body?.cancel();
            throw new EJS_StreamError(cr ? MESSAGES.changed : MESSAGES.corsHeaders, cr ? "changed" : "corsHeaders");
        }
        const out = new Uint8Array(length);
        await this.readInto(res, out, 0, length);
        return out;
    }

    // 1-byte Range request: { status, size (total from Content-Range, or null), length (Content-Length), etag, body (parsed JSON for a 202) }, or null
    async sizeOf(url) {
        let res;
        try {
            res = await fetch(url, { headers: await this.requestHeaders({ Range: "bytes=0-0" }), credentials: this.authType === "cookie" ? "include" : "same-origin", cache: "no-store" });
        } catch (e) {
            return null;
        }
        let body = null;
        if (res.status === 202) {
            try { body = await res.json(); } catch (e) { body = null; }
        } else {
            res.body?.cancel();
        }
        const cr = res.status === 206 ? parseContentRange(res.headers.get("Content-Range")) : null;
        const len = parseInt(res.headers.get("Content-Length"), 10);
        return { status: res.status, size: cr ? cr.total : null, length: Number.isFinite(len) ? len : null, etag: res.headers.get("ETag"), body };
    }

    /**
     * Seek index for a streamed zip (docs/streaming-protocol.md §2.5.1-2.5.2): adds "<zip>.esidx" when the server has
     * one. While the server is still building it (202), onProgress(info) is called and the request repeated, unless
     * opts.wait is false (one request; the server keeps building). opts.url asks there instead of <zip URL>.esidx.
     * Returns true when an index was added.
     */
    async addSeekIndex(zipPath, onProgress, opts = {}) {
        const zip = this.files.find((f) => f.path === zipPath);
        const idxPath = zipPath + ".esidx";
        if (!zip || !zip.stream || this.files.some((f) => f.path === idxPath)) return false;
        const u = new URL(opts.url || zip.url);
        if (!opts.url) u.pathname += ".esidx";
        for (;;) {
            const r = await this.sizeOf(u.href);
            if (r && r.status === 206 && r.size > 0) {
                const m = Object.assign({}, this.manifest, { files: this.manifest.files.concat([{ path: idxPath, size: r.size, url: u.href, role: "support", stream: true }]) });
                if (!m.boot) m.boot = this.boot;
                this.setManifest(m);
                if (this.debug) console.log("[EJS STREAM] Seek index " + idxPath + " (" + r.size + " bytes)");
                return true;
            }
            if (!r || r.status !== 202 || !r.body || r.body.emulatorstream !== "indexing") return false;
            if (opts.wait === false) return false;
            if (onProgress) onProgress(r.body);
            await sleep(Math.min(Math.max(Number(r.body.retryMs) || 1000, 250), 5000));
        }
    }

    static async fetchManifest(url, auth) {
        const authType = auth?.type || null;
        const canRefresh = authType === "bearer" && typeof auth.getToken === "function";
        const get = async (token) => {
            const headers = token ? { Authorization: "Bearer " + token } : {};
            try {
                return await fetch(url, { headers, credentials: authType === "cookie" ? "include" : "same-origin", cache: "no-cache" });
            } catch (e) {
                throw new EJS_StreamError(MESSAGES.cors, "cors");
            }
        };
        let token = null;
        if (authType === "bearer") token = typeof auth.token === "string" ? auth.token : (canRefresh ? await auth.getToken() : null);
        let res = await get(token);
        if ((res.status === 401 || res.status === 403) && canRefresh && typeof auth.token === "string") {
            token = await auth.getToken();
            auth.token = token;
            res = await get(token);
        }
        if (res.status === 401 || res.status === 403) throw new EJS_StreamError(MESSAGES.auth, "auth");
        if (res.status === 404) throw new EJS_StreamError(MESSAGES.notFound(url), "notFound");
        if (!res.ok) throw new EJS_StreamError(MESSAGES.http(res.status, url), "http");
        try {
            return await res.json();
        } catch (e) {
            throw new EJS_StreamError(MESSAGES.badManifest("not JSON"), "manifest");
        }
    }

    setManifest(m) {
        if (!m || typeof m !== "object") throw new EJS_StreamError(MESSAGES.badManifest("not an object"), "manifest");
        if (m.emulatorstream !== PROTOCOL_VERSION) {
            if (Number.isInteger(m.emulatorstream) && m.emulatorstream > PROTOCOL_VERSION) {
                throw new EJS_StreamError(MESSAGES.version(m.emulatorstream), "version");
            }
            throw new EJS_StreamError(MESSAGES.badManifest("emulatorstream must be " + PROTOCOL_VERSION), "manifest");
        }
        if (!Array.isArray(m.files) || m.files.length === 0) throw new EJS_StreamError(MESSAGES.badManifest("no files"), "manifest");

        const fallbackBase = this.manifestUrl || document.baseURI;
        const base = new URL(typeof m.base === "string" ? m.base : "./", fallbackBase).href;
        const generated = (m.generated && typeof m.generated === "object") ? m.generated : {};

        const files = [];
        const seen = new Set();
        for (const f of m.files) {
            const bad = checkPath(f?.path);
            if (bad) throw new EJS_StreamError(MESSAGES.badManifest(bad), "manifest");
            if (seen.has(f.path)) throw new EJS_StreamError(MESSAGES.badManifest("duplicate path " + f.path), "manifest");
            seen.add(f.path);
            if (!Number.isInteger(f.size) || f.size < 0) throw new EJS_StreamError(MESSAGES.badManifest("missing size for " + f.path), "manifest");
            // Split archive: its parts in order, read as one file of f.size bytes
            let parts = null;
            if (f.parts !== undefined && f.parts !== null) {
                if (!Array.isArray(f.parts) || !f.parts.length || f.parts.length > MAX_PARTS ||
                    f.parts.some((p) => !p || typeof p.url !== "string" || !Number.isInteger(p.size) || p.size <= 0) ||
                    f.parts.reduce((n, p) => n + p.size, 0) !== f.size) {
                    throw new EJS_StreamError(MESSAGES.badManifest("bad parts for " + f.path), "manifest");
                }
                parts = f.parts.map((p) => ({ url: new URL(p.url, base).href, size: p.size, etag: typeof p.etag === "string" ? p.etag : null }));
            }
            files.push({
                parts,
                path: f.path,
                url: new URL(typeof f.url === "string" ? f.url : encodePath(f.path), base).href,
                size: f.size,
                role: typeof f.role === "string" ? f.role : "rom",
                etag: typeof f.etag === "string" ? f.etag : null,
                stream: typeof f.stream === "boolean" ? f.stream : defaultStreamFlag(f.size),
                streamSet: typeof f.stream === "boolean",
                sha1: f.sha1 || null,
                crc32: f.crc32 || null,
                zip: f.zip || null
            });
        }
        for (const p of Object.keys(generated)) {
            const bad = checkPath(p);
            if (bad) throw new EJS_StreamError(MESSAGES.badManifest(bad), "manifest");
            if (typeof generated[p] !== "string") throw new EJS_StreamError(MESSAGES.badManifest("generated file must be text: " + p), "manifest");
        }

        let boot = m.boot;
        const bootable = files.filter((f) => f.role === "rom" || f.role === "support");
        if (typeof boot !== "string") {
            if (bootable.length === 1 && Object.keys(generated).length === 0) boot = bootable[0].path;
            else throw new EJS_StreamError(MESSAGES.badManifest("boot is required when there is more than one file"), "manifest");
        }
        if (!seen.has(boot) && !(boot in generated)) throw new EJS_StreamError(MESSAGES.badManifest("boot file not listed: " + boot), "manifest");

        let blockSize = DEFAULT_BLOCK;
        if (Number.isInteger(m.blockSize) && m.blockSize >= 65536 && m.blockSize <= 4194304 && (m.blockSize & (m.blockSize - 1)) === 0) {
            blockSize = m.blockSize;
        }

        this.manifest = m;
        this.files = files;
        this.generated = generated;
        this.boot = boot;
        this.blockSize = blockSize;
        this.authType = m.auth?.type || this.hostAuth?.type || null;
        this.refreshUrl = (m.auth && typeof m.auth.refresh === "string") ? new URL(m.auth.refresh, fallbackBase).href : null;
        this.title = typeof m.title === "string" ? m.title : null;
        this.system = typeof m.system === "string" ? m.system : null;
        this.core = typeof m.core === "string" ? m.core : null;
        this.id = typeof m.id === "string" ? m.id : null;
        this.discs = Array.isArray(m.discs) ? m.discs : [];
    }

    bootUrl() {
        const f = this.files.find((x) => x.path === this.boot);
        return f ? f.url : this.boot;
    }

    async requestHeaders(extra) {
        const headers = Object.assign({}, extra);
        if (this.authType === "bearer") {
            if (!this.token && typeof this.hostAuth?.getToken === "function") this.token = await this.hostAuth.getToken();
            if (this.token) headers.Authorization = "Bearer " + this.token;
        }
        return headers;
    }

    // New token (bearer) or new signed URLs (signed); false when there is nothing to refresh with
    async refreshAuth() {
        if (this.authType === "bearer" && typeof this.hostAuth?.getToken === "function") {
            this.token = await this.hostAuth.getToken();
            return true;
        }
        if (this.authType === "signed" && this.refreshUrl) {
            const fresh = await EJS_Stream.fetchManifest(this.refreshUrl, this.hostAuth);
            const old = new Map(this.files.map((f) => [f.path, f]));
            this.setManifest(fresh);
            for (const f of this.files) {
                const o = old.get(f.path);
                if (o && (o.size !== f.size || (o.etag && f.etag && o.etag !== f.etag))) {
                    throw new EJS_StreamError(MESSAGES.changed, "changed");
                }
            }
            return true;
        }
        return false;
    }

    /**
     * One GET with auth, no-store, retries on network errors / 5xx and one auth refresh on 401/403.
     * Returns the Response; the caller reads the body. An aborted `signal` throws its AbortError without retrying.
     */
    async request(file, range, ifRange, signal) {
        let refreshed = false;
        let lastError = null;
        for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
            const extra = {};
            if (range) extra.Range = range;
            if (ifRange) extra["If-Range"] = ifRange;
            const url = this.files.find((f) => f.path === file.path)?.url || file.url;
            let res;
            try {
                res = await fetch(url, {
                    headers: await this.requestHeaders(extra),
                    credentials: this.authType === "cookie" ? "include" : "same-origin",
                    cache: "no-store",
                    signal
                });
            } catch (e) {
                if (signal && signal.aborted) throw e;
                lastError = new EJS_StreamError(MESSAGES.cors, "cors");
                if (attempt < RETRY_DELAYS.length) { await sleep(RETRY_DELAYS[attempt]); continue; }
                throw lastError;
            }
            if ((res.status === 401 || res.status === 403) && !refreshed) {
                refreshed = true;
                if (await this.refreshAuth()) { attempt--; continue; }
            }
            if (res.status === 401 || res.status === 403) throw new EJS_StreamError(MESSAGES.auth, "auth");
            if (res.status === 404) throw new EJS_StreamError(MESSAGES.notFound(file.path), "notFound");
            if (res.status >= 500 || res.status === 408 || res.status === 429) {
                lastError = new EJS_StreamError(MESSAGES.http(res.status, file.path), "http");
                if (attempt < RETRY_DELAYS.length) {
                    const after = Number(res.headers.get("Retry-After"));
                    await sleep(after > 0 ? Math.min(after * 1000, 30000) : RETRY_DELAYS[attempt]);
                    continue;
                }
                throw lastError;
            }
            return res;
        }
        throw lastError;
    }

    /**
     * Probe a file: first block by Range. Result says whether the server streams (206) or ignores Range (200).
     * { file, rangeOk, size, etag, lastModified, response }: the response body is not read yet.
     */
    async probe(file) {
        const res = await this.request(file, "bytes=0-" + (this.blockSize - 1), null);
        const etag = res.headers.get("ETag");
        const lastModified = res.headers.get("Last-Modified");
        if (file.etag && etag && file.etag !== etag) {
            res.body?.cancel();
            throw new EJS_StreamError(MESSAGES.changed, "changed");
        }
        if (res.status === 416) {
            throw new EJS_StreamError(MESSAGES.empty(file.path), "empty");
        }
        if (res.status === 206) {
            const cr = parseContentRange(res.headers.get("Content-Range"));
            if (!cr || cr.total === null) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.corsHeaders, "corsHeaders");
            }
            if (cr.total !== file.size) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.changed, "changed");
            }
            return { file, rangeOk: true, size: cr.total, etag, lastModified, response: res };
        }
        if (res.status === 200) {
            const len = Number(res.headers.get("Content-Length"));
            const size = Number.isFinite(len) && res.headers.get("Content-Length") !== null ? len : file.size;
            if (size !== file.size) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.changed, "changed");
            }
            return { file, rangeOk: false, size, etag, lastModified, response: res };
        }
        res.body?.cancel();
        throw new EJS_StreamError(MESSAGES.http(res.status, file.path), "http");
    }

    // Read a response body into out[offset…], expecting exactly `length` bytes
    async readInto(res, out, offset, length, onBytes) {
        const reader = res.body.getReader();
        let got = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (got + value.byteLength > length) {
                reader.cancel();
                throw new EJS_StreamError(MESSAGES.changed, "changed");
            }
            out.set(value, offset + got);
            got += value.byteLength;
            if (onBytes) onBytes(value.byteLength);
        }
        if (got !== length) throw new EJS_StreamError(MESSAGES.changed, "changed");
    }

    /**
     * Load a whole file into memory: probe block first, then the rest in one range request (If-Range guarded).
     * A server without Range support sends the whole file in reply to the probe.
     */
    async loadWhole(file, onBytes) {
        const out = new Uint8Array(file.size);
        if (file.size === 0) return { bytes: out, rangeOk: null };
        const p = await this.probe(file);
        if (!p.rangeOk) {
            if (this.debug) console.log("[EJS STREAM] Server ignores Range, loading whole file: " + file.path);
            await this.readInto(p.response, out, 0, file.size, onBytes);
            return { bytes: out, rangeOk: false };
        }
        const first = Math.min(this.blockSize, file.size);
        await this.readInto(p.response, out, 0, first, onBytes);
        if (first < file.size) {
            const res = await this.request(file, "bytes=" + first + "-" + (file.size - 1), ifRangeValue(p.etag, p.lastModified));
            if (res.status === 200) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.changed, "changed");
            }
            if (res.status !== 206) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.http(res.status, file.path), "http");
            }
            const cr = parseContentRange(res.headers.get("Content-Range"));
            if (!cr || cr.start !== first || cr.end !== file.size - 1) {
                res.body?.cancel();
                throw new EJS_StreamError(MESSAGES.changed, "changed");
            }
            await this.readInto(res, out, first, file.size - first, onBytes);
        }
        return { bytes: out, rangeOk: true };
    }
}

export { EJS_Stream, EJS_StreamError, parseContentRange, ifRangeValue };
