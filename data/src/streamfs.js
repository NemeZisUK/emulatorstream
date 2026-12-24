// EmulatorStream.js streaming file layer: game files are read block by block over HTTP Range and kept only
// in a RAM LRU block cache (never IndexedDB). Cores read synchronously, so a cache miss uses a synchronous
// Range XHR sized to the measured link speed; sequential reads trigger async read-ahead with fetch so most
// reads hit the cache. The cache holds small pages so a miss on a slow link can fetch less than a block.
import { EJS_StreamError, parseContentRange, ifRangeValue } from "./stream.js";
import { inflateRaw, crc32 } from "./inflate.js";

const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_PAGE = 32 * 1024;
const SYNC_RETRIES = 3;
// Limits below are in protocol blocks (stream.blockSize, 256 KiB by default)
const RANDOM_MAX = 1;
const SYNC_RUN = 4;
const SYNC_MAX = 64;
const AHEAD_MIN = 8;
const AHEAD_MAX = 32;
const AHEAD_REQUEST = 8;
const AHEAD_PARALLEL = 2;
const SLOW_MS = 50;
// A miss fetches about this much transfer time at the measured speed (random reads / sequential reads)
const RANDOM_TARGET_MS = 100;
const RANDOM_MIN_MS = 20;
const SYNC_TARGET_MS = 250;
const TRACE_MAX = 100000;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// Emscripten (WASI) errno values
const EACCES = 2;
const EIO = 29;
const ENODEV = 43;
const ENOSPC = 51;

const CHANGED = "The game file changed on the server while playing. Reload to start again.";
const AUTH = "Not allowed to read the game files (signed in? link expired?).";
const NETWORK = "Lost the connection to the game server.";
const CORRUPT = "A game file from the server is damaged (zip data or checksum wrong).";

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
    }

    key(i) {
        return this.id + ":" + i;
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
        const sequential = pos === this.nextPos;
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
            let b = this.cache.get(this.key(i));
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
        while (a < end && (this.cache.has(this.key(a)) || this.inflight.has(a))) a++;
        let b = a;
        while (b < end && !this.cache.has(this.key(b)) && !this.inflight.has(b)) b++;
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
        while (end < limit && !this.cache.has(this.key(end)) && !this.inflight.has(end)) end++;
        const start = i * this.blockSize;
        const last = Math.min(this.size, end * this.blockSize) - 1;
        const range = "bytes=" + start + "-" + last;
        let res = null;
        const t0 = now();
        try {
            res = this.syncFetch(range);
        } finally {
            const ms = now() - t0;
            this.stats.syncMs += ms;
            if (ms > this.stats.syncMaxMs) this.stats.syncMaxMs = ms;
            if (ms >= SLOW_MS) this.stats.syncSlow++;
        }
        const cr = parseContentRange(res.header("Content-Range"));
        if (!cr || cr.start !== start || cr.end !== last || (cr.total !== null && cr.total !== this.size) || res.bytes.length !== last - start + 1) {
            this.fail(CHANGED, "changed");
        }
        this.stats.syncBytes += res.bytes.length;
        // A sync XHR gives only the total time: what the transfer doesn't explain is latency
        if (this.bytesPerMs) this.noteRtt(now() - t0 - res.bytes.length / this.bytesPerMs);
        if (this.debug) console.log("[EJS STREAM] sync " + this.file.path + " " + range + " " + Math.round(now() - t0) + "ms, read-ahead in flight " + this.inflight.size);
        let first = null;
        for (let b = i; b < end; b++) {
            const o = (b - i) * this.blockSize;
            const block = res.bytes.slice(o, o + this.blockLength(b));
            this.cache.put(this.key(b), block);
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
        if (res.status === 200) this.fail(CHANGED, "changed");
        if (res.status !== 206) this.fail("The game server answered " + res.status + " for " + this.file.path, "http");
        return res;
    }

    // Async prefetch of the next `ahead` blocks from `from`, in contiguous runs; failures are left to fetchSync
    readAhead(from) {
        const last = Math.min(this.blocks, from + this.ahead);
        this.ahead = Math.min(this.ahead * 2, this.lim.aheadMax);
        let runStart = -1;
        for (let i = from; i <= last; i++) {
            const busy = i === last || this.cache.has(this.key(i)) || this.inflight.has(i);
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

    // Async fetch of blocks [a, b); each block goes into the cache as soon as its bytes have arrived
    async prefetch(a, b) {
        for (let i = a; i < b; i++) this.inflight.add(i);
        const p = { a, b, next: a, ctrl: new AbortController() };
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
                return;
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
                    if (this.cache.has(this.key(i))) continue;
                    const o = (i - a) * this.blockSize;
                    this.cache.put(this.key(i), buf.slice(o, o + this.blockLength(i)));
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
        this.bytes = this.member ? this.unpack(bytes) : bytes;
        return true;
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

    // Background fetch, e.g. when the disk goes into the drive, so the core's first read doesn't block
    fetch() {
        if (this.bytes || this.pending || this.error || this.size === 0) return this.pending;
        const t0 = now();
        this.pending = (async () => {
            try {
                const res = await this.stream.request(this.file, this.range(), ifRangeValue(this.file.etag, null));
                if (res.status === 200 || res.status === 206) {
                    const n = res.status === 206 ? this.length : this.file.size;
                    const buf = new Uint8Array(n);
                    await this.stream.readInto(res, buf, 0, n, null);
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
            this.bytes = new Uint8Array(0);
            return;
        }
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
        this.stats.syncMs += ms;
        this.stats.syncMaxMs = Math.max(this.stats.syncMaxMs, ms);
        if (ms >= SLOW_MS) this.stats.syncSlow++;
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
        this.load();
        out.set(this.bytes.subarray(pos, pos + n));
        return n;
    }

    // Writes stay inside the file's size (a disk image never grows); returns the byte count written
    write(pos, data) {
        if (this.error) throw this.error;
        if (pos >= this.size) return 0;
        this.load();
        const n = Math.min(data.length, this.size - pos);
        this.bytes.set(data.subarray(0, n), pos);
        this.writtenBytes += n;
        this.dirty = true;
        return n;
    }
}

/**
 * Create a file at `path` in the Emscripten FS whose reads go to `sfile`. It is writable when sfile has a
 * write(pos, data) method, read-only otherwise. Its size never changes.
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
            if (attr.size !== undefined && attr.size !== sfile.size) throw new FS.ErrnoError(EACCES);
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
            if (position >= sfile.size && length > 0) throw new FS.ErrnoError(ENOSPC);
            try {
                return sfile.write(position, new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length));
            } catch (e) {
                throw report(e);
            }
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

export { EJS_BlockCache, EJS_StreamFile, EJS_LazyFile, mountStreamFile, xhrSyncGet, DEFAULT_CACHE_BYTES };
