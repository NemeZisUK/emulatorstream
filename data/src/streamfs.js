// EmulatorStream.js streaming file layer: game files are read block by block over HTTP Range and kept only
// in a RAM LRU block cache (never IndexedDB). Cores read synchronously, so a cache miss uses a synchronous
// Range XHR sized to the measured link speed; sequential reads trigger async read-ahead with fetch so most
// reads hit the cache. The cache holds small pages so a miss on a slow link can fetch less than a block.
import { EJS_StreamError, parseContentRange, ifRangeValue } from "./stream.js";
import { inflateRaw, crc32 } from "./inflate.js";
import { HEAD_MIN_SIZE } from "./streampolicy.js";
import { LzmaStream } from "./lzmastream.js";
import { Rar5Stream, applyFilters } from "./rar5stream.js";
import { rarSegments } from "./archiverar.js";
import { HEADER2, STREAM2, POINT2, BLOCK2, ARCHIVE_7Z, parseHeader2, parseStreams2, parsePoints2, parseBlocks2, parseBlockList, poolBlockToRing, streamProps } from "./seekindex2.js";

const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_PAGE = 32 * 1024;
const SYNC_RETRIES = 3;
// Limits below are in protocol blocks (stream.blockSize, 256 KiB by default)
const RANDOM_MAX = 1;
const SYNC_RUN = 4;
const SYNC_MAX = 64;
const AHEAD_MIN = 8;
const AHEAD_MAX = 32;
const AHEAD_MAX_SLOW = 64;
const AHEAD_REQUEST = 8;
const AHEAD_PARALLEL = 2;
const SLOW_MS = 50;
// A miss fetches about this much transfer time at the measured speed (random reads / sequential reads)
const RANDOM_TARGET_MS = 100;
const RANDOM_MIN_MS = 20;
const SYNC_TARGET_MS = 250;
const TRACE_MAX = 100000;
// Background preload: Range request size, retries (with a growing pause) before it gives up, and the pause after
// a blocking miss took its chunk's place, so the core's reads around it get the link first
const PRELOAD_CHUNK = 1024 * 1024;
const PRELOAD_RETRIES = 3;
const PRELOAD_WAIT_MS = 100;
const PRELOAD_YIELD_MS = 300;
// Head reads of big Deflate members: output bytes served from a compressed prefix, for members at least this big
const HEAD_OUT = 256 * 1024;
// An on-demand file the core writes may grow to this size (or its own size if bigger)
const MAX_GROW = 64 * 1024 * 1024;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// Time the core was blocked on one request; file.onStall(ms, file) is told after each one
function noteSync(file, ms) {
    const s = file.stats;
    s.syncMs += ms;
    if (ms > s.syncMaxMs) s.syncMaxMs = ms;
    if (ms >= SLOW_MS) s.syncSlow++;
    if (file.onStall) {
        try {
            file.onStall(ms, file);
        } catch (e) {
            console.warn("[EJS STREAM] onStall", e);
        }
    }
}

// Emscripten (WASI) errno values
const EACCES = 2;
const EIO = 29;
const ENODEV = 43;
const ENOSPC = 51;

const CHANGED = "The game file changed on the server while playing. Reload to start again.";
const AUTH = "Not allowed to read the game files (signed in? link expired?).";
const NETWORK = "Lost the connection to the game server.";
const CORRUPT = "A game file from the server is damaged (zip data or checksum wrong).";
const NO_RANGE = "The game server stopped answering Range requests, so the game can't be streamed.";

class EJS_BlockCache {
    constructor(limitBytes) {
        this.limit = limitBytes > 0 ? limitBytes : DEFAULT_CACHE_BYTES;
        this.map = new Map();
        this.bytes = 0;
        this.hits = 0;
        this.misses = 0;
        this.evicted = 0;
    }
    get(key) {
        const v = this.map.get(key);
        if (v === undefined) {
            this.misses++;
            return null;
        }
        this.hits++;
        this.map.delete(key);
        this.map.set(key, v);
        return v;
    }
    has(key) {
        return this.map.has(key);
    }
    // Lookup without counting a hit or touching the LRU order
    peek(key) {
        return this.map.get(key) || null;
    }
    // Drop every page of one file (keys "<id>:<page>")
    dropFile(id) {
        const prefix = id + ":";
        for (const [k, v] of this.map) {
            if (!k.startsWith(prefix)) continue;
            this.map.delete(k);
            this.bytes -= v.byteLength;
        }
    }
    put(key, data) {
        const old = this.map.get(key);
        if (old !== undefined) {
            this.bytes -= old.byteLength;
            this.map.delete(key);
        }
        this.map.set(key, data);
        this.bytes += data.byteLength;
        while (this.bytes > this.limit && this.map.size > 1) {
            const [k, v] = this.map.entries().next().value;
            this.map.delete(k);
            this.bytes -= v.byteLength;
            this.evicted++;
        }
    }
    clear() {
        this.map.clear();
        this.bytes = 0;
    }
}

// Synchronous GET for the browser main thread: binary body through the x-user-defined charset
function xhrSyncGet(url, headers, withCredentials) {
    const x = new XMLHttpRequest();
    x.open("GET", url, false);
    x.overrideMimeType("text/plain; charset=x-user-defined");
    if (withCredentials) x.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    try {
        x.send();
    } catch (e) {
        return { status: 0, header: () => null, bytes: null };
    }
    const text = x.responseText || "";
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 255;
    return { status: x.status, header: (n) => x.getResponseHeader(n), bytes };
}

let nextFileId = 1;

class EJS_StreamFile {
    /**
     * Probe the file and return a block reader, or null when the server ignores Range (caller loads it whole).
     * opts: { syncGet, debug, pageSize }
     */
    static async open(stream, file, cache, opts = {}) {
        const t0 = now();
        const p = await stream.probe(file);
        if (!p.rangeOk) {
            p.response.body?.cancel();
            return null;
        }
        const t1 = now();
        const sf = new EJS_StreamFile(stream, file, cache, opts);
        sf.validator = ifRangeValue(p.etag, p.lastModified);
        const first = new Uint8Array(Math.min(stream.blockSize, file.size));
        await stream.readInto(p.response, first, 0, first.length, null);
        sf.noteRtt(t1 - t0);
        sf.noteBandwidth(first.length, now() - t1);
        for (let i = 0; i * sf.blockSize < first.length; i++) sf.cache.put(sf.key(i), first.slice(i * sf.blockSize, (i + 1) * sf.blockSize));
        sf.stats.aheadBytes += first.length;
        return sf;
    }

    /**
     * Reader probed by its first read instead of at start, for further files of a server that already answered
     * Range. like = an opened reader whose speed and latency are taken as the starting estimate.
     */
    static deferred(stream, file, cache, opts = {}, like = null) {
        const sf = new EJS_StreamFile(stream, file, cache, opts);
        sf.deferred = true;
        sf.validator = ifRangeValue(file.etag, null);
        if (like) {
            sf.bytesPerMs = like.bytesPerMs;
            sf.rttMs = like.rttMs;
            sf.rttSamples = like.rttSamples ? 1 : 0;
        }
        return sf;
    }

    constructor(stream, file, cache, opts = {}) {
        this.stream = stream;
        this.file = file;
        this.cache = cache;
        this.id = nextFileId++;
        this.size = file.size;
        // blockSize = cache page; limits are converted from protocol blocks to pages
        this.blockSize = Math.min(opts.pageSize || DEFAULT_PAGE, stream.blockSize);
        this.blocks = Math.ceil(file.size / this.blockSize);
        const per = Math.max(1, Math.floor(stream.blockSize / this.blockSize));
        this.per = per;
        this.deferred = false;
        this.slowLink = false;
        this.lim = { random: RANDOM_MAX * per, run: SYNC_RUN * per, max: SYNC_MAX * per, aheadMin: AHEAD_MIN * per, aheadMax: AHEAD_MAX * per, aheadRequest: AHEAD_REQUEST * per };
        this.validator = null;
        this.syncGet = opts.syncGet || xhrSyncGet;
        this.debug = !!opts.debug;
        // Random-access files (seek indexes): fetch only the pages a read needs, no read-ahead
        this.randomAccess = !!opts.randomAccess;
        this.nextPos = -1;
        this.ahead = this.lim.aheadMin;
        this.inflight = new Set();
        this.prefetches = new Set();
        this.aheadRunning = 0;
        this.error = null;
        // Optional (pos, length) observer called on every read, e.g. auto disc switching
        this.onRead = null;
        // Array of [ms, pos, length] while a read trace is running, else null
        this.trace = null;
        this.bytesPerMs = 0;
        this.rttMs = 0;
        this.rttSamples = 0;
        // syncMs = time the core was blocked on cache misses; syncSlow = misses that blocked >= SLOW_MS
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0 };
        // Full RAM copy while preloading: `have` marks its filled pages, which are no longer kept in the block cache
        this.full = null;
        this.have = null;
        this.havePages = 0;
        this.preloading = null;
        this.preloadStopped = false;
        this.preloadDone = false;
    }

    key(i) {
        return this.id + ":" + i;
    }

    hasPage(i) {
        return (this.have !== null && this.have[i] === 1) || this.cache.has(this.key(i));
    }

    page(i) {
        if (this.have !== null && this.have[i] === 1) {
            const s = i * this.blockSize;
            return this.full.subarray(s, s + this.blockLength(i));
        }
        return this.cache.get(this.key(i));
    }

    // Keep an arrived page (block = its bytes, may be a view); returns the kept copy
    store(i, block) {
        if (this.full === null) {
            const copy = block.slice();
            this.cache.put(this.key(i), copy);
            return copy;
        }
        const s = i * this.blockSize;
        if (this.have[i] !== 1) {
            this.full.set(block, s);
            this.have[i] = 1;
            this.havePages++;
        }
        return this.full.subarray(s, s + this.blockLength(i));
    }

    // Bytes in RAM for this file's full copy so far (0 when not preloading)
    get preloadedBytes() {
        if (this.full === null) return 0;
        if (this.havePages >= this.blocks) return this.size;
        return Math.min(this.size, this.havePages * this.blockSize);
    }

    /**
     * Fetch the whole file into RAM in the background (never stored anywhere else). Reads use the RAM copy as it
     * fills; a blocking miss aborts the chunk in flight, so the core comes first. Progress: preloadedBytes.
     * Resolves true once the whole file is in RAM, false when stopped or the server keeps failing.
     */
    preload() {
        if (this.preloadDone) return Promise.resolve(true);
        if (this.preloading) return this.preloading;
        if (this.full === null) {
            this.full = new Uint8Array(this.size);
            this.have = new Uint8Array(this.blocks);
            for (let i = 0; i < this.blocks; i++) {
                const b = this.cache.peek(this.key(i));
                if (b) this.store(i, b);
            }
            this.cache.dropFile(this.id);
        }
        this.preloadStopped = false;
        const chunkPages = Math.max(1, Math.floor(PRELOAD_CHUNK / this.blockSize));
        this.preloading = (async () => {
            let failures = 0;
            try {
                while (!this.preloadStopped && !this.error && this.havePages < this.blocks) {
                    let a = 0;
                    while (a < this.blocks && (this.have[a] === 1 || this.inflight.has(a))) a++;
                    if (a >= this.blocks) {
                        // Only in-flight read-ahead is left
                        await new Promise((r) => setTimeout(r, PRELOAD_WAIT_MS));
                        continue;
                    }
                    let b = a;
                    while (b < this.blocks && b - a < chunkPages && this.have[b] !== 1 && !this.inflight.has(b)) b++;
                    const r = await this.prefetch(a, b, true);
                    if (r.aborted && !this.preloadStopped) await new Promise((res) => setTimeout(res, PRELOAD_YIELD_MS));
                    if (r.done || r.aborted) {
                        failures = 0;
                        continue;
                    }
                    if (++failures > PRELOAD_RETRIES) break;
                    await new Promise((res) => setTimeout(res, 1000 * failures));
                }
            } finally {
                this.preloading = null;
            }
            this.preloadDone = this.havePages >= this.blocks;
            if (this.debug) console.log("[EJS STREAM] preload " + this.file.path + (this.preloadDone ? " complete" : " stopped at " + this.havePages + "/" + this.blocks + " pages"));
            return this.preloadDone;
        })();
        return this.preloading;
    }

    // Stop the background preload; pages already in RAM stay there
    stopPreload() {
        this.preloadStopped = true;
        for (const p of this.prefetches) {
            if (!p.preload) continue;
            p.ctrl.abort();
        }
    }

    // Slow link: read further ahead while the core is busy, up to a quarter of the cache
    setSlowLink(on) {
        this.slowLink = !!on;
        const fit = Math.max(this.per, Math.floor(this.cache.limit / this.blockSize / 4));
        this.lim.aheadMax = on ? Math.max(AHEAD_MAX * this.per, Math.min(AHEAD_MAX_SLOW * this.per, fit)) : AHEAD_MAX * this.per;
    }
    blockLength(i) {
        return Math.min(this.blockSize, this.size - i * this.blockSize);
    }

    /**
     * Copy up to `length` bytes at `pos` into `out` (Uint8Array). Returns the byte count (0 at end of file).
     */
    read(pos, out, length) {
        if (this.error) throw this.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        // A read starting a few bytes back still continues (Deflate restarts share a byte with the previous range)
        const sequential = pos <= this.nextPos && this.nextPos - pos <= 16;
        this.stats.reads++;
        if (this.onRead) this.onRead(pos, n);
        if (this.trace && this.trace.length < TRACE_MAX) this.trace.push([Math.round(now()), pos, n]);
        let done = 0;
        let jumped = -1;
        while (done < n) {
            const p = pos + done;
            const i = Math.floor(p / this.blockSize);
            const off = p - i * this.blockSize;
            const want = Math.floor((pos + n - 1) / this.blockSize) - i + 1;
            let b = this.page(i);
            if (!b && this.randomAccess) {
                b = this.fetchSync(i, Math.min(this.lim.max, want));
            } else if (!b) {
                this.cancelAhead(i);
                const run = sequential ? this.syncRun(SYNC_TARGET_MS, this.lim.run) : this.syncRun(this.randomTargetMs(), this.lim.random);
                b = this.fetchSync(i, Math.min(this.lim.max, Math.max(want, run)));
                if (!sequential) jumped = i;
            }
            const take = Math.min(b.length - off, n - done);
            out.set(b.subarray(off, off + take), done);
            done += take;
        }
        this.nextPos = pos + n;
        if (this.randomAccess) return n;
        if (sequential) {
            this.readAhead(Math.floor((pos + n - 1) / this.blockSize) + 1);
        } else {
            this.ahead = this.lim.aheadMin;
            if (jumped >= 0) this.prefetchRest(jumped);
        }
        return n;
    }

    // After a miss at a new position: fetch the rest of that protocol block in the background
    prefetchRest(i) {
        const per = this.lim.random;
        const end = Math.min(this.blocks, (Math.floor(i / per) + 1) * per);
        let a = i + 1;
        while (a < end && (this.hasPage(a) || this.inflight.has(a))) a++;
        let b = a;
        while (b < end && !this.hasPage(b) && !this.inflight.has(b)) b++;
        if (b > a && this.aheadRunning < AHEAD_PARALLEL) this.prefetch(a, b);
    }

    // Pages a miss fetches: about targetMs of transfer at the measured bandwidth, 1 to max
    syncRun(targetMs, max) {
        if (!this.bytesPerMs) return max;
        return Math.max(1, Math.min(max, Math.floor((this.bytesPerMs * targetMs) / this.blockSize)));
    }

    // Random miss: spend about as long transferring as the round trip costs anyway
    randomTargetMs() {
        return Math.min(RANDOM_TARGET_MS, Math.max(RANDOM_MIN_MS, this.rttMs));
    }

    // Bandwidth from body transfer time only (time to headers excluded), from transfers big enough to time
    noteBandwidth(bytes, ms) {
        if (bytes < 65536 || ms <= 0) return;
        const bw = bytes / ms;
        this.bytesPerMs = this.bytesPerMs ? this.bytesPerMs * 0.6 + bw * 0.4 : bw;
    }

    noteRtt(ms) {
        if (!(ms >= 0)) ms = 0;
        this.rttMs = this.rttSamples++ ? this.rttMs * 0.7 + ms * 0.3 : ms;
    }

    syncHeaders(range) {
        const h = { Range: range };
        if (this.validator) h["If-Range"] = this.validator;
        if (this.stream.authType === "bearer" && this.stream.token) h.Authorization = "Bearer " + this.stream.token;
        return h;
    }

    url() {
        return this.stream.files.find((f) => f.path === this.file.path)?.url || this.file.url;
    }

    fail(message, kind) {
        this.error = new EJS_StreamError(message, kind);
        throw this.error;
    }

    // Blocking fetch of block i plus up to run-1 following uncached blocks; returns block i
    fetchSync(i, run) {
        let end = i + 1;
        const fit = Math.max(1, Math.floor(this.cache.limit / this.blockSize / 2));
        const limit = Math.min(this.blocks, i + Math.min(run, fit));
        while (end < limit && !this.hasPage(end) && !this.inflight.has(end)) end++;
        const start = i * this.blockSize;
        const last = Math.min(this.size, end * this.blockSize) - 1;
        const range = "bytes=" + start + "-" + last;
        let res = null;
        const t0 = now();
        try {
            res = this.syncFetch(range);
        } finally {
            noteSync(this, now() - t0);
        }
        const cr = parseContentRange(res.header("Content-Range"));
        if (!cr || cr.start !== start || cr.end !== last || (cr.total !== null && cr.total !== this.size) || res.bytes.length !== last - start + 1) {
            this.fail(CHANGED, "changed");
        }
        this.stats.syncBytes += res.bytes.length;
        if (this.deferred) {
            this.deferred = false;
            if (!this.validator) this.validator = ifRangeValue(res.header("ETag"), res.header("Last-Modified"));
        }
        // A sync XHR gives only the total time: what the transfer doesn't explain is latency
        if (this.bytesPerMs) this.noteRtt(now() - t0 - res.bytes.length / this.bytesPerMs);
        if (this.debug) console.log("[EJS STREAM] sync " + this.file.path + " " + range + " " + Math.round(now() - t0) + "ms, read-ahead in flight " + this.inflight.size);
        let first = null;
        for (let b = i; b < end; b++) {
            const o = (b - i) * this.blockSize;
            const block = this.store(b, res.bytes.subarray(o, o + this.blockLength(b)));
            if (b === i) first = block;
        }
        return first;
    }

    // One blocking Range request with retries; returns the 206 response or throws a sticky error
    syncFetch(range) {
        let res = null;
        for (let attempt = 0; attempt <= SYNC_RETRIES; attempt++) {
            res = this.syncGet(this.url(), this.syncHeaders(range), this.stream.authType === "cookie");
            this.stats.syncRequests++;
            if (res.status === 401 || res.status === 403) {
                // Token refresh is async: start it so the next read uses the new token
                this.stream.refreshAuth().catch(() => {});
                this.fail(AUTH, "auth");
            }
            if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) continue;
            break;
        }
        if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) this.fail(NETWORK, "network");
        if (res.status === 200) this.fail(this.deferred && !this.validator ? NO_RANGE : CHANGED, this.deferred && !this.validator ? "range" : "changed");
        if (res.status !== 206) this.fail("The game server answered " + res.status + " for " + this.file.path, "http");
        return res;
    }

    // Async prefetch of the next `ahead` blocks from `from`, in contiguous runs; failures are left to fetchSync
    readAhead(from) {
        const last = Math.min(this.blocks, from + this.ahead);
        this.ahead = Math.min(this.ahead * 2, this.lim.aheadMax);
        let runStart = -1;
        for (let i = from; i <= last; i++) {
            const busy = i === last || this.hasPage(i) || this.inflight.has(i);
            if (!busy && runStart < 0) runStart = i;
            if (!busy && runStart >= 0 && i - runStart === this.lim.aheadRequest) {
                if (this.aheadRunning >= AHEAD_PARALLEL) return;
                this.prefetch(runStart, i);
                runStart = i;
            }
            if (busy && runStart >= 0) {
                if (this.aheadRunning >= AHEAD_PARALLEL) return;
                this.prefetch(runStart, i);
                runStart = -1;
            }
        }
    }

    // Before a blocking miss on block i: drop read-ahead that would duplicate it or that's for another position,
    // so the sync request gets the bandwidth. Read-ahead just past i is kept.
    cancelAhead(i) {
        for (const p of this.prefetches) {
            if (p.a > i && p.a <= i + this.lim.aheadMax) continue;
            p.ctrl.abort();
            for (let b = p.next; b < p.b; b++) this.inflight.delete(b);
            this.prefetches.delete(p);
            this.aheadRunning--;
            this.stats.aheadCancelled++;
        }
    }

    // Async fetch of blocks [a, b); each block is kept as soon as its bytes have arrived. Returns { done, aborted }
    async prefetch(a, b, preload = false) {
        for (let i = a; i < b; i++) this.inflight.add(i);
        const p = { a, b, next: a, ctrl: new AbortController(), preload };
        this.prefetches.add(p);
        this.aheadRunning++;
        const start = a * this.blockSize;
        const last = Math.min(this.size, b * this.blockSize) - 1;
        try {
            const t0 = now();
            const res = await this.stream.request(this.file, "bytes=" + start + "-" + last, this.validator, p.ctrl.signal);
            this.noteRtt(now() - t0);
            const cr = parseContentRange(res.headers.get("Content-Range"));
            if (res.status !== 206 || !cr || cr.start !== start || cr.end !== last) {
                res.body?.cancel();
                return { done: false, aborted: false };
            }
            const buf = new Uint8Array(last - start + 1);
            let got = 0;
            let firstAt = 0;
            let firstBytes = 0;
            this.stats.aheadRequests++;
            await this.stream.readInto(res, buf, 0, buf.length, (n) => {
                if (!firstAt) {
                    firstAt = now();
                    firstBytes = n;
                }
                got += n;
                this.stats.aheadBytes += n;
                while (p.next < b && got >= Math.min(buf.length, (p.next - a + 1) * this.blockSize)) {
                    const i = p.next++;
                    this.inflight.delete(i);
                    if (this.hasPage(i)) continue;
                    const o = (i - a) * this.blockSize;
                    this.store(i, buf.subarray(o, o + this.blockLength(i)));
                }
            });
            this.noteBandwidth(got - firstBytes, now() - firstAt);
        } catch (e) {
            if (this.debug && !p.ctrl.signal.aborted) console.warn("[EJS STREAM] read-ahead failed for " + this.file.path, e);
        } finally {
            if (this.prefetches.delete(p)) {
                for (let i = p.next; i < b; i++) this.inflight.delete(i);
                this.aheadRunning--;
            }
        }
        return { done: p.next >= b, aborted: p.ctrl.signal.aborted };
    }
}

/**
 * A small file (e.g. one floppy of a multi-disk set) that is fetched whole, in one request, the first time it
 * is read or when fetch() is called (on insert). Until then it costs no network or memory. The bytes live in
 * RAM only; writes change that copy and are never sent to the server.
 * opts.member = an entry of the file's zip index: only that member's bytes are fetched, then unpacked in RAM, and
 * the file presents the unpacked member (its size, its contents).
 */
class EJS_LazyFile {
    constructor(stream, file, opts = {}) {
        this.stream = stream;
        this.file = file;
        this.member = opts.member || null;
        this.source = opts.source || null;
        // Name shown in stats (the member's path for a zip member)
        this.path = opts.path || file.path;
        this.size = this.member ? this.member.size : file.size;
        // Byte range fetched from the server file
        this.start = this.member ? this.member.dataOffset : 0;
        this.length = this.member ? this.member.csize : file.size;
        this.id = nextFileId++;
        this.syncGet = opts.syncGet || xhrSyncGet;
        this.debug = !!opts.debug;
        this.bytes = null;
        this.pending = null;
        this.error = null;
        this.onRead = null;
        this.trace = null;
        this.bytesPerMs = 0;
        this.rttMs = 0;
        // writtenBytes counts bytes the core wrote (disk saves); dirty = the RAM copy differs from the server file
        this.writtenBytes = 0;
        this.dirty = false;
        // version changes on every write/resize; onLoad(file) runs as soon as the bytes are in, before they're read
        this.version = 0;
        this.onLoad = null;
        this.maxSize = opts.maxSize || Math.max(MAX_GROW, this.size);
        this.buf = null;
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0 };
    }

    get loaded() {
        return this.bytes !== null;
    }

    url() {
        return this.stream.files.find((f) => f.path === this.file.path)?.url || this.file.url;
    }

    fail(message, kind) {
        this.error = new EJS_StreamError(message, kind);
        throw this.error;
    }

    range() {
        return "bytes=" + this.start + "-" + (this.start + this.length - 1);
    }

    // The fetched range: 206 for exactly that range, or 200 with the whole file from a server that ignores Range
    accept(status, contentRange, bytes) {
        if (status === 401 || status === 403) this.fail(AUTH, "auth");
        if (status === 206) {
            const cr = parseContentRange(contentRange);
            if (!cr || cr.start !== this.start || cr.end !== this.start + this.length - 1 || (cr.total !== null && cr.total !== this.file.size)) this.fail(CHANGED, "changed");
            if (bytes.length !== this.length) this.fail(CHANGED, "changed");
        } else if (status === 200) {
            if (bytes.length !== this.file.size) this.fail(CHANGED, "changed");
            if (this.member) bytes = bytes.subarray(this.start, this.start + this.length);
        } else {
            return false;
        }
        this.setLoaded(this.member ? this.unpack(bytes) : bytes);
        return true;
    }

    setLoaded(bytes) {
        this.bytes = bytes;
        this.buf = bytes;
        if (!this.onLoad) return;
        try {
            this.onLoad(this);
        } catch (e) {
            console.warn("[EJS STREAM] onLoad failed for " + this.path, e);
        }
    }

    // Replace the contents (e.g. saved disk changes put on top); the size follows
    replaceBytes(bytes) {
        this.bytes = bytes;
        this.buf = bytes;
        this.size = bytes.length;
        this.version++;
    }

    unpack(raw) {
        const m = this.member;
        let out = null;
        try {
            if (m.method === 0 && raw.length === m.size) out = raw.slice();
            else if (m.method === 8) out = inflateRaw(raw, m.size);
        } catch (e) {
            if (this.debug) console.warn("[EJS STREAM] " + this.file.path + ": " + e.message);
        }
        if (!out || (m.crc32 && crc32(out) !== parseInt(m.crc32, 16))) this.fail(CORRUPT, "corrupt");
        return out;
    }

    // Member of a zip whose stream file (opts.source) is fully preloaded: unpack from that RAM copy, no request
    fromSource() {
        const src = this.source;
        if (this.bytes || !src || !src.preloadDone) return false;
        this.accept(206, "bytes " + this.start + "-" + (this.start + this.length - 1) + "/" + this.file.size, src.full.subarray(this.start, this.start + this.length));
        return true;
    }

    // Background fetch, e.g. when the disk goes into the drive, so the core's first read doesn't block
    // onBytes(n) is called as the bytes arrive
    fetch(onBytes = null) {
        if (this.bytes || this.pending || this.error || this.size === 0) return this.pending;
        if (this.fromSource()) return null;
        const t0 = now();
        // pendingBytes = bytes of the background fetch received so far (progress in the Disks menu)
        this.pendingBytes = 0;
        this.pending = (async () => {
            try {
                const res = await this.stream.request(this.file, this.range(), ifRangeValue(this.file.etag, null));
                if (res.status === 200 || res.status === 206) {
                    const n = res.status === 206 ? this.length : this.file.size;
                    const buf = new Uint8Array(n);
                    await this.stream.readInto(res, buf, 0, n, (k) => {
                        this.pendingBytes += k;
                        if (onBytes) onBytes(k);
                    });
                    this.stats.aheadRequests++;
                    this.stats.aheadBytes += n;
                    if (!this.bytes) this.accept(res.status, res.headers.get("Content-Range"), buf);
                    if (this.debug) console.log("[EJS STREAM] fetched " + this.file.path + " in the background, " + Math.round(now() - t0) + "ms");
                } else {
                    res.body?.cancel();
                }
            } catch (e) {
                // A failed background fetch leaves the blocking fetch on first read to retry and report
                this.error = null;
                if (this.debug) console.warn("[EJS STREAM] background fetch failed for " + this.file.path, e);
            } finally {
                this.pending = null;
            }
        })();
        return this.pending;
    }

    load() {
        if (this.error) throw this.error;
        if (this.bytes) return;
        if (this.size === 0) {
            this.setLoaded(new Uint8Array(0));
            return;
        }
        if (this.fromSource()) return;
        const h = { Range: this.range() };
        const v = ifRangeValue(this.file.etag, null);
        if (v) h["If-Range"] = v;
        if (this.stream.authType === "bearer" && this.stream.token) h.Authorization = "Bearer " + this.stream.token;
        const t0 = now();
        let res = null;
        for (let attempt = 0; attempt <= SYNC_RETRIES; attempt++) {
            res = this.syncGet(this.url(), h, this.stream.authType === "cookie");
            this.stats.syncRequests++;
            if (res.status === 401 || res.status === 403) {
                this.stream.refreshAuth().catch(() => {});
                this.fail(AUTH, "auth");
            }
            if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) continue;
            break;
        }
        const ms = now() - t0;
        noteSync(this, ms);
        if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) this.fail(NETWORK, "network");
        if (!this.accept(res.status, res.header("Content-Range"), res.bytes)) this.fail("The game server answered " + res.status + " for " + this.file.path, "http");
        this.stats.syncBytes += res.bytes.length;
        if (this.debug) console.log("[EJS STREAM] sync whole " + this.file.path + " " + Math.round(ms) + "ms");
    }

    read(pos, out, length) {
        if (this.error) throw this.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        this.stats.reads++;
        if (this.onRead) this.onRead(pos, n);
        if (this.trace && this.trace.length < TRACE_MAX) this.trace.push([Math.round(now()), pos, n]);
        const head = !this.bytes && !this.source?.preloadDone && this.headBytes(pos + n);
        if (head) {
            out.set(head.subarray(pos, pos + n));
            return n;
        }
        this.load();
        out.set(this.bytes.subarray(pos, pos + n));
        return n;
    }

    // Start of a big Deflate member (e.g. a CD audio track's header) without fetching all of it: the first HEAD_OUT
    // bytes, inflated from a compressed prefix. Returns null when `end` is past that or the prefix can't be used.
    headBytes(end) {
        const m = this.member;
        if (!m || m.method !== 8 || this.size < HEAD_MIN_SIZE || end > HEAD_OUT) return null;
        if (this.head) return this.head;
        if (this.headFailed) return null;
        const want = Math.min(this.size, HEAD_OUT);
        for (let clen = Math.min(this.length, HEAD_OUT / 2); ; clen = Math.min(this.length, clen * 4)) {
            const raw = this.fetchRange(this.start, clen);
            try {
                this.head = inflateRaw(raw, want, { partial: true });
                return this.head;
            } catch (e) {
                if (clen >= this.length || clen >= HEAD_OUT * 4) break;
            }
        }
        this.headFailed = true;
        return null;
    }

    // Blocking Range request for `length` bytes at `start` of the server file (with retries)
    fetchRange(start, length) {
        const h = { Range: "bytes=" + start + "-" + (start + length - 1) };
        const v = ifRangeValue(this.file.etag, null);
        if (v) h["If-Range"] = v;
        if (this.stream.authType === "bearer" && this.stream.token) h.Authorization = "Bearer " + this.stream.token;
        const t0 = now();
        let res = null;
        for (let attempt = 0; attempt <= SYNC_RETRIES; attempt++) {
            res = this.syncGet(this.url(), h, this.stream.authType === "cookie");
            this.stats.syncRequests++;
            if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) continue;
            break;
        }
        noteSync(this, now() - t0);
        if (res.status === 401 || res.status === 403) {
            this.stream.refreshAuth().catch(() => {});
            this.fail(AUTH, "auth");
        }
        if (res.status === 0 || res.status >= 500 || res.status === 408 || res.status === 429) this.fail(NETWORK, "network");
        if (res.status !== 206) this.fail(CHANGED, "changed");
        const cr = parseContentRange(res.header("Content-Range"));
        if (!cr || cr.start !== start || res.bytes.length !== length) this.fail(CHANGED, "changed");
        this.stats.syncBytes += length;
        return res.bytes;
    }

    // Writes past the end grow the file up to maxSize; returns the byte count written
    write(pos, data) {
        if (this.error) throw this.error;
        this.load();
        const end = Math.min(pos + data.length, this.maxSize);
        if (end <= pos) return 0;
        if (end > this.size) this.resize(end);
        const n = end - pos;
        this.bytes.set(data.subarray(0, n), pos);
        this.writtenBytes += n;
        this.dirty = true;
        this.version++;
        return n;
    }

    // Shrink or grow (zero filled), e.g. a core rewriting the disk with fopen("wb")
    truncate(size) {
        if (this.error) throw this.error;
        if (size > this.maxSize) return false;
        this.load();
        if (size !== this.size) {
            this.resize(size);
            this.dirty = true;
            this.version++;
        }
        return true;
    }

    resize(size) {
        if (size > this.buf.length) {
            const grown = new Uint8Array(Math.min(this.maxSize, Math.max(size, this.buf.length * 2)));
            grown.set(this.bytes);
            this.buf = grown;
        } else if (size > this.size) {
            this.buf.fill(0, this.size, size);
        }
        this.bytes = this.buf.subarray(0, size);
        this.size = size;
    }
}

// Exactly `len` bytes at `pos` of a stream file (sync)
function readFully(sf, pos, len) {
    const out = new Uint8Array(len);
    let done = 0;
    while (done < len) {
        const n = sf.read(pos + done, out.subarray(done), len - done);
        if (!n) throw new EJS_StreamError(CHANGED, "changed");
        done += n;
    }
    return out;
}

const u64 = (v, o) => v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;
const IDX_MAGIC = [0x45, 0x53, 0x49, 0x44, 0x58, 0, 1, 0];
const IDX_HEADER = 24, IDX_MEMBER = 32, IDX_POINT = 32;
const WINDOW_SIZE = 32768;

/**
 * Seek index (docs/seek-index.md) read through a random-access stream file: header, member table and restart
 * points at load, window blobs when a restart point is used.
 */
class EJS_SeekIndex {
    // Returns null when the file isn't a seek index or was built for a different zip
    static load(sf, zipSize) {
        if (sf.size < IDX_HEADER) return null;
        const head = readFully(sf, 0, IDX_HEADER);
        if (IDX_MAGIC.some((b, i) => head[i] !== b)) return null;
        const hv = new DataView(head.buffer);
        if (u64(hv, 8) !== zipSize) return null;
        const count = hv.getUint32(16, true);
        if (IDX_HEADER + count * IDX_MEMBER > sf.size) return null;
        const table = new DataView(readFully(sf, IDX_HEADER, count * IDX_MEMBER).buffer);
        const members = [];
        for (let i = 0; i < count; i++) {
            const o = i * IDX_MEMBER;
            const m = {
                dataOffset: u64(table, o), csize: table.getUint32(o + 8, true), size: table.getUint32(o + 12, true),
                crc32: table.getUint32(o + 16, true), count: table.getUint32(o + 20, true), pointsAt: u64(table, o + 24), points: null
            };
            if (m.pointsAt + m.count * IDX_POINT > sf.size) return null;
            members.push(m);
        }
        return new EJS_SeekIndex(sf, members);
    }

    constructor(sf, members) {
        this.sf = sf;
        this.members = members;
        this.windowFetches = 0;
    }

    // Restart points of a zip entry, or null when the index has none for it (or they're for other data)
    points(entry) {
        const m = this.members.find((x) => x.dataOffset === entry.dataOffset);
        if (!m || m.csize !== entry.csize || m.size !== entry.size || (entry.crc32 && m.crc32 !== parseInt(entry.crc32, 16) >>> 0)) return null;
        if (!m.points) {
            const v = new DataView(readFully(this.sf, m.pointsAt, m.count * IDX_POINT).buffer);
            m.points = [];
            for (let k = 0; k < m.count; k++) {
                const o = k * IDX_POINT;
                m.points.push({
                    out: v.getUint32(o, true), clen: v.getUint32(o + 4, true), inBit: u64(v, o + 8),
                    blobAt: u64(v, o + 16), checkCrc: v.getUint32(o + 24, true), checkLen: v.getUint32(o + 28, true)
                });
            }
        }
        return m.points;
    }

    // The 32 KiB of output before a restart point, oldest first
    window(p) {
        this.windowFetches++;
        const blob = readFully(this.sf, p.blobAt, p.clen || WINDOW_SIZE);
        const ring = p.clen ? inflateRaw(blob, WINDOW_SIZE) : blob;
        const s = p.out & (WINDOW_SIZE - 1);
        const lin = new Uint8Array(WINDOW_SIZE);
        lin.set(ring.subarray(s), 0);
        lin.set(ring.subarray(0, s), WINDOW_SIZE - s);
        return lin;
    }
}

/**
 * A Deflate member of a streamed zip, read through its seek index restart points. The output between two restart
 * points is inflated once when first read and kept in the shared block cache; its compressed bytes come from the
 * zip's stream file (Range requests, with read-ahead when reading on).
 */
class EJS_InflateFile {
    constructor(zipFile, path, entry, index, points, cache, opts = {}) {
        this.zip = zipFile;
        this.file = { path };
        this.entry = entry;
        this.index = index;
        this.cache = cache;
        this.id = nextFileId++;
        this.size = entry.size;
        this.points = [{ out: 0, inBit: 0, clen: 0, blobAt: 0, checkCrc: 0, checkLen: 0 }].concat(points);
        this.debug = !!opts.debug;
        this.error = null;
        this.onRead = null;
        this.trace = null;
        this.bytesPerMs = 0;
        this.rttMs = 0;
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0, inflated: 0, inflateMs: 0, windowFetches: 0 };
    }

    key(k) {
        return this.id + ":" + k;
    }

    // Restart point index whose output range holds pos
    interval(pos) {
        let lo = 0, hi = this.points.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.points[mid].out <= pos) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    fail(message, kind) {
        this.error = new EJS_StreamError(message, kind);
        throw this.error;
    }

    // Output of interval k (restart point k up to point k+1, or the member's end)
    chunk(k) {
        const hit = this.cache.get(this.key(k));
        if (hit) return hit;
        const a = this.points[k], b = this.points[k + 1] || null;
        const e = this.entry;
        const from = Math.floor(a.inBit / 8);
        const to = b ? Math.min(e.csize, Math.ceil(b.inBit / 8)) : e.csize;
        const src = readFully(this.zip, e.dataOffset + from, to - from);
        let window = null;
        if (k > 0) {
            const prev = this.cache.get(this.key(k - 1));
            if (prev && prev.length >= WINDOW_SIZE) {
                window = prev.subarray(prev.length - WINDOW_SIZE);
            } else {
                window = this.index.window(a);
                this.stats.windowFetches++;
            }
        }
        const t0 = now();
        let out = null;
        try {
            out = inflateRaw(src, (b ? b.out : this.size) - a.out, { startBit: a.inBit - from * 8, window, partial: !!b });
        } catch (err) {
            if (this.debug) console.warn("[EJS STREAM] " + this.file.path + " @" + a.out + ": " + err.message);
            this.fail(CORRUPT, "corrupt");
        }
        this.stats.inflateMs += now() - t0;
        this.stats.inflated += out.length;
        if (a.checkLen && crc32(out.subarray(0, a.checkLen)) !== a.checkCrc) this.fail(CORRUPT, "corrupt");
        if (k === 0 && !b && e.crc32 && crc32(out) !== parseInt(e.crc32, 16) >>> 0) this.fail(CORRUPT, "corrupt");
        this.cache.put(this.key(k), out);
        return out;
    }

    read(pos, out, length) {
        if (this.error) throw this.error;
        if (this.zip.error) throw this.zip.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        this.stats.reads++;
        if (this.onRead) this.onRead(pos, n);
        if (this.trace && this.trace.length < TRACE_MAX) this.trace.push([Math.round(now()), pos, n]);
        let done = 0;
        while (done < n) {
            const p = pos + done;
            const k = this.interval(p);
            const c = this.chunk(k);
            const off = p - this.points[k].out;
            const take = Math.min(c.length - off, n - done);
            out.set(c.subarray(off, off + take), done);
            done += take;
        }
        return n;
    }
}

// Pool blocks closer together than this in the index file are fetched in one request
const POOL_SPAN_GAP = 512 * 1024;

/**
 * Seek index v2 for a 7z (docs/seek-index-v2.md) read through a random-access stream file: header and stream table
 * at load, a stream's checkpoints on first use, state blobs and pool blocks when a checkpoint is used.
 */
class EJS_SeekIndex2 {
    // Returns null when the file isn't a v2 index for this archive (kind, size and header CRC must match)
    static load(sf, archiveSize, headerCrc, kind = ARCHIVE_7Z) {
        if (sf.size < HEADER2) return null;
        const h = parseHeader2(readFully(sf, 0, HEADER2));
        if (!h || h.kind !== kind || h.archiveSize !== archiveSize) return null;
        if (headerCrc !== undefined && h.headerCrc !== headerCrc >>> 0) return null;
        if (h.streamTableOfs + h.streamCount * STREAM2 > sf.size || h.blockTableOfs + h.blockCount * BLOCK2 > sf.size) return null;
        const streams = parseStreams2(readFully(sf, h.streamTableOfs, h.streamCount * STREAM2), h.streamCount);
        return new EJS_SeekIndex2(sf, h, streams);
    }

    constructor(sf, h, streams) {
        this.sf = sf;
        this.h = h;
        this.streams = streams;
        this.blockTable = null;
        this.id = nextFileId++;
        this.blockFetches = 0;
        this.poolRequests = 0;
    }

    // Stream entry of a 7z folder with its checkpoints, or null when the index has none for it
    stream(folder) {
        const s = this.streams.find((x) => x.folder === folder);
        if (!s) return null;
        if (!s.points) {
            if (s.pointsOfs + s.count * POINT2 > this.sf.size) return null;
            s.points = parsePoints2(readFully(this.sf, s.pointsOfs, s.count * POINT2), s.count);
        }
        return s;
    }

    state(p) {
        return inflateRaw(readFully(this.sf, p.stateOfs, p.stateLen), p.stateRaw);
    }

    // Writes the history for checkpoint p into decoder d's ring: the pool blocks it lists (kept in the block cache)
    restore(p, d, cache) {
        if (!this.blockTable) this.blockTable = parseBlocks2(readFully(this.sf, this.h.blockTableOfs, this.h.blockCount * BLOCK2), this.h.blockCount);
        const list = parseBlockList(readFully(this.sf, p.blocksOfs, p.blocksLen));
        const key = (k) => "pool:" + this.id + ":" + k;
        const raws = new Map();
        const missing = [];
        for (const k of list) {
            if (k >= this.blockTable.length) throw new EJS_StreamError(CORRUPT, "corrupt");
            const hit = cache.get(key(k));
            if (hit) raws.set(k, hit);
            else missing.push(k);
        }
        // Missing blocks in as few requests as possible: neighbours in the file share one
        for (let i = 0; i < missing.length;) {
            let j = i;
            const first = this.blockTable[missing[i]];
            while (j + 1 < missing.length) {
                const a = this.blockTable[missing[j]], b = this.blockTable[missing[j + 1]];
                if (b.ofs - (a.ofs + a.packed) > POOL_SPAN_GAP) break;
                j++;
            }
            const last = this.blockTable[missing[j]];
            const span = readFully(this.sf, first.ofs, last.ofs + last.packed - first.ofs);
            this.poolRequests++;
            for (let m = i; m <= j; m++) {
                const b = this.blockTable[missing[m]];
                const blob = span.subarray(b.ofs - first.ofs, b.ofs - first.ofs + b.packed);
                const raw = b.packed === b.size ? blob.slice() : inflateRaw(blob, b.size);
                cache.put(key(missing[m]), raw);
                raws.set(missing[m], raw);
                this.blockFetches++;
            }
            i = j + 1;
        }
        for (const k of list) {
            const raw = raws.get(k);
            poolBlockToRing(raw, d.ring, d.rs, d.total - d.rs, d.total);
        }
    }
}

/**
 * Output of one 7z LZMA/LZMA2 folder, read through seek index v2 checkpoints. The output between two checkpoints is
 * decoded once when first read and kept in the shared block cache; reading on continues with the same decoder, a
 * jump restarts it from the checkpoint's state and dictionary history. Members are EJS_FolderMemberFile views.
 */
class EJS_LzmaFolder {
    constructor(archiveFile, index, stream, cache, opts = {}) {
        this.zip = archiveFile;
        this.index = index;
        this.s = stream;
        this.cache = cache;
        this.id = nextFileId++;
        this.size = stream.unpackSize;
        this.points = [{ out: 0, in: 0, checkLen: 0 }].concat(stream.points);
        this.props = streamProps(stream);
        this.dec = null;
        this.decAt = -1;
        // Output offset of the decoder's last restart (0 = decoded from the start, so its ring is complete)
        this.restartAt = 0;
        this.debug = !!opts.debug;
        this.error = null;
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0, inflated: 0, inflateMs: 0, windowFetches: 0, restarts: 0 };
    }

    key(k) {
        return this.id + ":" + k;
    }

    interval(pos) {
        let lo = 0, hi = this.points.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.points[mid].out <= pos) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    fail(message, kind) {
        this.error = new EJS_StreamError(message, kind);
        throw this.error;
    }

    chunk(k) {
        const hit = this.cache.get(this.key(k));
        if (hit) return hit;
        const a = this.points[k], b = this.points[k + 1] || null;
        const end = b ? b.out : this.size;
        const s = this.s;
        const t0 = now();
        let out = null;
        try {
            let d = this.dec;
            const before = this.index.blockFetches;
            if (!d || this.decAt !== k) {
                if (k === 0 || !d) d = new LzmaStream(s.kind, this.props, this.size, { extra: s.maxSegment });
                if (k > 0) {
                    d.importState(this.index.state(a), a.out, a.in);
                    this.index.restore(a, d, this.cache);
                }
                this.restartAt = a.out;
                this.stats.restarts++;
            } else if (a.out - d.dictSize < this.restartAt) {
                // Reading on soon after a restart: the ring only has the history the previous stretch needed
                this.index.restore(a, d, this.cache);
            }
            this.stats.windowFetches += this.index.blockFetches - before;
            const inEnd = b ? b.in : s.packSize;
            d.setInput(readFully(this.zip, s.packOffset + a.in, inEnd - a.in), a.in);
            d.decodeTo(end);
            if (d.total !== end || (b && d.ip !== b.in)) throw new Error("decoder stopped at " + d.total + "/" + d.ip + ", expected " + end + "/" + (b ? b.in : "end"));
            out = d.copyOut(a.out, end);
            this.dec = d;
            this.decAt = k + 1;
        } catch (err) {
            if (err instanceof EJS_StreamError) throw err;
            this.dec = null;
            this.decAt = -1;
            if (this.debug) console.warn("[EJS STREAM] 7z folder " + s.folder + " @" + a.out + ": " + err.message);
            this.fail(CORRUPT, "corrupt");
        }
        this.stats.inflateMs += now() - t0;
        this.stats.inflated += out.length;
        if (a.checkLen && crc32(out.subarray(0, a.checkLen)) !== a.checkCrc) {
            if (this.debug) console.warn("[EJS STREAM] 7z folder " + s.folder + " checkpoint " + k + " @" + a.out + ": check CRC mismatch");
            this.dec = null;
            this.decAt = -1;
            this.fail(CORRUPT, "corrupt");
        }
        this.cache.put(this.key(k), out);
        return out;
    }

    read(pos, out, length) {
        if (this.error) throw this.error;
        if (this.zip.error) throw this.zip.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        let done = 0;
        while (done < n) {
            const p = pos + done;
            const k = this.interval(p);
            const c = this.chunk(k);
            const off = p - this.points[k].out;
            const take = Math.min(c.length - off, n - done);
            out.set(c.subarray(off, off + take), done);
            done += take;
        }
        return n;
    }
}

// Packed bytes a RAR5 restart reads past the next checkpoint (block header + tables look-ahead)
const RAR_IN_PAD = 2048;

/**
 * Output of one RAR5 file or solid group, read through seek index v2 checkpoints like EJS_LzmaFolder. The members'
 * data areas form one packed input; checkpoints sit outside filter blocks, so each stretch is filtered on its own.
 */
class EJS_RarGroup {
    constructor(archiveFile, index, stream, entries, cache, opts = {}) {
        this.zip = archiveFile;
        this.index = index;
        this.s = stream;
        this.entries = entries;
        this.cache = cache;
        this.id = nextFileId++;
        this.size = stream.unpackSize;
        this.points = [{ out: 0, in: 0, checkLen: 0 }].concat(stream.points);
        this.files = entries.map((e) => ({ csize: e.csize, size: e.size }));
        this.segs = [];
        let p = 0;
        for (const e of entries) for (const [ofs, len] of rarSegments(e)) { this.segs.push([p, ofs, len]); p += len; }
        this.packSize = p;
        this.dec = null;
        this.decAt = -1;
        this.restartAt = 0;
        this.debug = !!opts.debug;
        this.error = null;
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0, inflated: 0, inflateMs: 0, windowFetches: 0, restarts: 0 };
    }

    key(k) {
        return this.id + ":" + k;
    }

    // Packed group bytes [from, to)
    packed(from, to) {
        const out = new Uint8Array(to - from);
        for (const [gp, ao, cs] of this.segs) {
            const a = Math.max(from, gp), b = Math.min(to, gp + cs);
            if (b > a) out.set(readFully(this.zip, ao + (a - gp), b - a), a - from);
        }
        return out;
    }

    interval(pos) {
        let lo = 0, hi = this.points.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.points[mid].out <= pos) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    fail(message, kind) {
        this.error = new EJS_StreamError(message, kind);
        throw this.error;
    }

    chunk(k) {
        const hit = this.cache.get(this.key(k));
        if (hit) return hit;
        const a = this.points[k], b = this.points[k + 1] || null;
        const end = b ? b.out : this.size;
        const s = this.s;
        const t0 = now();
        let out = null;
        try {
            let d = this.dec;
            const before = this.index.blockFetches;
            if (!d || this.decAt !== k) {
                d = new Rar5Stream(this.files, s.dictSize, { version: s.propsByte, extra: s.maxSegment });
                if (k > 0) {
                    d.importState(this.index.state(a), a.out, a.in);
                    this.index.restore(a, d, this.cache);
                }
                this.restartAt = a.out;
                this.stats.restarts++;
            } else if (a.out - d.dictSize < this.restartAt) {
                // Reading on soon after a restart: the ring only has the history the previous stretch needed
                this.index.restore(a, d, this.cache);
            }
            this.stats.windowFetches += this.index.blockFetches - before;
            const inEnd = b ? Math.min(this.packSize, b.in + RAR_IN_PAD) : this.packSize;
            d.setInput(this.packed(a.in, inEnd), a.in);
            for (;;) {
                d.decodeTo(end);
                if (!d.starved) break;
                const more = Math.min(this.packSize, d.ip + 1048576);
                if (more <= d.ip) break;
                d.setInput(this.packed(d.ip, more), d.ip);
            }
            if (d.total !== end || (b && d.ip !== b.in)) throw new Error("decoder stopped at " + d.total + "/" + d.ip + ", expected " + end + "/" + (b ? b.in : "end"));
            out = d.copyOut(a.out, end);
            applyFilters(out, a.out, d.filters);
            d.dropFilters(end);
            this.dec = d;
            this.decAt = k + 1;
        } catch (err) {
            if (err instanceof EJS_StreamError) throw err;
            this.dec = null;
            this.decAt = -1;
            if (this.debug) console.warn("[EJS STREAM] RAR group at member " + s.folder + " @" + a.out + ": " + err.message);
            this.fail(CORRUPT, "corrupt");
        }
        this.stats.inflateMs += now() - t0;
        this.stats.inflated += out.length;
        if (a.checkLen && crc32(out.subarray(0, a.checkLen)) !== a.checkCrc) {
            if (this.debug) console.warn("[EJS STREAM] RAR group at member " + s.folder + " checkpoint " + k + " @" + a.out + ": check CRC mismatch");
            this.dec = null;
            this.decAt = -1;
            this.fail(CORRUPT, "corrupt");
        }
        this.cache.put(this.key(k), out);
        return out;
    }

    read(pos, out, length) {
        if (this.error) throw this.error;
        if (this.zip.error) throw this.zip.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        let done = 0;
        while (done < n) {
            const p = pos + done;
            const k = this.interval(p);
            const c = this.chunk(k);
            const off = p - this.points[k].out;
            const take = Math.min(c.length - off, n - done);
            out.set(c.subarray(off, off + take), done);
            done += take;
        }
        return n;
    }
}

// One member of a 7z folder (EJS_LzmaFolder) or RAR5 group (EJS_RarGroup); entry.folderOffset = its offset in there
class EJS_FolderMemberFile {
    constructor(folder, path, entry, shareStats) {
        this.folder = folder;
        this.zip = folder.zip;
        this.file = { path };
        this.offset = entry.folderOffset;
        this.size = entry.size;
        this.error = null;
        this.onRead = null;
        this.trace = null;
        this.bytesPerMs = 0;
        this.rttMs = 0;
        // Folder counters are reported once, through the folder's first member
        this.stats = shareStats ? folder.stats : { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0 };
    }

    read(pos, out, length) {
        if (this.folder.error) throw this.folder.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        this.stats.reads++;
        if (this.onRead) this.onRead(pos, n);
        if (this.trace && this.trace.length < TRACE_MAX) this.trace.push([Math.round(now()), pos, n]);
        return this.folder.read(this.offset + pos, out, n);
    }
}

/**
 * A split archive's parts (file.parts) read as one file: each part is its own stream file (block cache, read-ahead),
 * the first probed at open, the rest on their first read.
 */
class EJS_ConcatFile {
    static async open(stream, file, cache, opts = {}) {
        const first = await EJS_StreamFile.open(stream, stream.partFile(file, 0), cache, opts);
        if (!first) return null;
        const parts = [first];
        for (let k = 1; k < file.parts.length; k++) parts.push(EJS_StreamFile.deferred(stream, stream.partFile(file, k), cache, opts, first));
        return new EJS_ConcatFile(file, parts);
    }

    constructor(file, parts) {
        this.file = file;
        this.parts = parts;
        this.starts = [];
        let at = 0;
        for (const p of parts) { this.starts.push(at); at += p.size; }
        this.size = at;
        this.id = nextFileId++;
    }

    get error() {
        for (const p of this.parts) if (p.error) return p.error;
        return null;
    }

    read(pos, out, length) {
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        let done = 0;
        for (let k = 0; k < this.parts.length && done < n; k++) {
            const s = this.starts[k], e = s + this.parts[k].size;
            const a = Math.max(pos + done, s), b = Math.min(pos + n, e);
            if (b <= a) continue;
            const got = readFully(this.parts[k], a - s, b - a);
            out.set(got, a - pos);
            done += b - a;
        }
        return done;
    }
}

// A stored (uncompressed) member of a streamed zip: reads go straight to its bytes inside the zip
class EJS_SliceFile {
    constructor(zipFile, path, entry) {
        this.zip = zipFile;
        this.file = { path };
        this.offset = entry.dataOffset;
        // Pieces [offset, length] when the member is split across volumes
        this.segments = entry.segments || null;
        this.size = entry.size;
        this.error = null;
        this.onRead = null;
        this.trace = null;
        this.bytesPerMs = 0;
        this.rttMs = 0;
        this.stats = { reads: 0, syncRequests: 0, syncBytes: 0, syncMs: 0, syncMaxMs: 0, syncSlow: 0, aheadRequests: 0, aheadBytes: 0, aheadCancelled: 0 };
    }

    read(pos, out, length) {
        if (this.zip.error) throw this.zip.error;
        if (pos >= this.size || length <= 0) return 0;
        const n = Math.min(length, this.size - pos);
        this.stats.reads++;
        if (this.onRead) this.onRead(pos, n);
        if (this.trace && this.trace.length < TRACE_MAX) this.trace.push([Math.round(now()), pos, n]);
        if (!this.segments) return this.zip.read(this.offset + pos, out, n);
        let at = 0, done = 0;
        for (const [ofs, len] of this.segments) {
            const a = Math.max(pos + done, at), b = Math.min(pos + n, at + len);
            if (b > a) {
                const got = readFully(this.zip, ofs + (a - at), b - a);
                out.set(got, a - pos);
                done += b - a;
            }
            at += len;
            if (at >= pos + n) break;
        }
        return n;
    }
}

/**
 * Create a file at `path` in the Emscripten FS whose reads go to `sfile`. It is writable when sfile has a
 * write(pos, data) method, read-only otherwise. Its size changes only through sfile.truncate(size), if it has one.
 * onError(err) is called once with the first stream error (the core just sees EIO).
 */
function mountStreamFile(FS, path, sfile, onError) {
    const slash = path.lastIndexOf("/");
    const dir = slash > 0 ? path.slice(0, slash) : "/";
    const writable = typeof sfile.write === "function";
    const node = FS.createFile(dir, path.slice(slash + 1), {}, true, writable);
    node.contents = null;
    Object.defineProperty(node, "usedBytes", { get: () => sfile.size, configurable: true });
    let reported = false;
    const report = (e) => {
        if (!reported && onError) {
            reported = true;
            onError(e);
        }
        return new FS.ErrnoError(EIO);
    };
    const baseNode = node.node_ops;
    node.node_ops = Object.assign({}, baseNode, {
        setattr(n, attr) {
            if (attr.size !== undefined && attr.size !== sfile.size) {
                if (!writable || typeof sfile.truncate !== "function") throw new FS.ErrnoError(EACCES);
                let ok;
                try {
                    ok = sfile.truncate(attr.size);
                } catch (e) {
                    throw report(e);
                }
                if (!ok) throw new FS.ErrnoError(ENOSPC);
            }
            const rest = Object.assign({}, attr);
            delete rest.size;
            return baseNode.setattr(n, rest);
        }
    });
    const base = node.stream_ops;
    node.stream_ops = {
        llseek: base.llseek,
        read(stream, buffer, offset, length, position) {
            try {
                return sfile.read(position, new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length), length);
            } catch (e) {
                throw report(e);
            }
        },
        write(stream, buffer, offset, length, position) {
            if (!writable) throw new FS.ErrnoError(EACCES);
            if (position >= sfile.size && length > 0 && typeof sfile.truncate !== "function") throw new FS.ErrnoError(ENOSPC);
            let n;
            try {
                n = sfile.write(position, new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length));
            } catch (e) {
                throw report(e);
            }
            if (!n && length > 0) throw new FS.ErrnoError(ENOSPC);
            return n;
        },
        allocate() {
            throw new FS.ErrnoError(EACCES);
        },
        mmap() {
            throw new FS.ErrnoError(ENODEV);
        }
    };
    return node;
}

export { EJS_BlockCache, EJS_StreamFile, EJS_ConcatFile, EJS_LazyFile, EJS_SeekIndex, EJS_SeekIndex2, EJS_InflateFile, EJS_LzmaFolder, EJS_RarGroup, EJS_FolderMemberFile, EJS_SliceFile, mountStreamFile, xhrSyncGet, DEFAULT_CACHE_BYTES };
