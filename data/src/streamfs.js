// EmulatorStream.js streaming file layer: game files are read block by block over HTTP Range and kept only
// in a RAM LRU block cache (never IndexedDB). Cores read synchronously, so a cache miss uses a synchronous
// Range XHR; sequential reads trigger async read-ahead with fetch so most reads hit the cache.
import { EJS_StreamError, parseContentRange, ifRangeValue } from "./stream.js";

const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024;
const SYNC_RETRIES = 3;
const SYNC_RUN = 4;
const SYNC_MAX = 64;
const AHEAD_MIN = 8;
const AHEAD_MAX = 32;
const AHEAD_PARALLEL = 2;
const AHEAD_REQUEST = 8;
const SLOW_MS = 50;
const SYNC_TARGET_MS = 250;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// Emscripten (WASI) errno values
const EACCES = 2;
const EIO = 29;
const ENODEV = 43;

const CHANGED = "The game file changed on the server while playing. Reload to start again.";
const AUTH = "Not allowed to read the game files (signed in? link expired?).";
const NETWORK = "Lost the connection to the game server.";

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
     * opts: { syncGet, debug }
     */
    static async open(stream, file, cache, opts = {}) {
        const p = await stream.probe(file);
        if (!p.rangeOk) {
            p.response.body?.cancel();
            return null;
        }
        const sf = new EJS_StreamFile(stream, file, cache, opts);
        sf.validator = ifRangeValue(p.etag, p.lastModified);
        const first = new Uint8Array(sf.blockLength(0));
        await stream.readInto(p.response, first, 0, first.length, null);
        sf.cache.put(sf.key(0), first);
        sf.stats.aheadBytes += first.length;
        return sf;
    }

    constructor(stream, file, cache, opts = {}) {
        this.stream = stream;
        this.file = file;
        this.cache = cache;
        this.id = nextFileId++;
        this.size = file.size;
        this.blockSize = stream.blockSize;
        this.blocks = Math.ceil(file.size / this.blockSize);
        this.validator = null;
        this.syncGet = opts.syncGet || xhrSyncGet;
        this.debug = !!opts.debug;
        this.nextPos = -1;
        this.ahead = AHEAD_MIN;
        this.inflight = new Set();
        this.prefetches = new Set();
        this.aheadRunning = 0;
        this.error = null;
        this.bytesPerMs = 0;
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
        let done = 0;
        while (done < n) {
            const p = pos + done;
            const i = Math.floor(p / this.blockSize);
            const off = p - i * this.blockSize;
            const want = Math.floor((pos + n - 1) / this.blockSize) - i + 1;
            let b = this.cache.get(this.key(i));
            if (!b) {
                this.cancelAhead(i);
                b = this.fetchSync(i, Math.min(SYNC_MAX, Math.max(want, sequential ? this.syncRun() : 1)));
            }
            const take = Math.min(b.length - off, n - done);
            out.set(b.subarray(off, off + take), done);
            done += take;
        }
        this.nextPos = pos + n;
        if (sequential) {
            this.readAhead(Math.floor((pos + n - 1) / this.blockSize) + 1);
        } else {
            this.ahead = AHEAD_MIN;
        }
        return n;
    }

    // Blocks a sequential miss fetches: about SYNC_TARGET_MS of transfer at the measured speed, 1 to SYNC_RUN
    syncRun() {
        if (!this.bytesPerMs) return SYNC_RUN;
        return Math.max(1, Math.min(SYNC_RUN, Math.floor((this.bytesPerMs * SYNC_TARGET_MS) / this.blockSize)));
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
        const rate = res.bytes.length / Math.max(1, now() - t0);
        this.bytesPerMs = this.bytesPerMs ? this.bytesPerMs * 0.5 + rate * 0.5 : rate;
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
        this.ahead = Math.min(this.ahead * 2, AHEAD_MAX);
        let runStart = -1;
        for (let i = from; i <= last; i++) {
            const busy = i === last || this.cache.has(this.key(i)) || this.inflight.has(i);
            if (!busy && runStart < 0) runStart = i;
            if (!busy && runStart >= 0 && i - runStart === AHEAD_REQUEST) {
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
            if (p.a > i && p.a <= i + AHEAD_MAX) continue;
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
            const res = await this.stream.request(this.file, "bytes=" + start + "-" + last, this.validator, p.ctrl.signal);
            const cr = parseContentRange(res.headers.get("Content-Range"));
            if (res.status !== 206 || !cr || cr.start !== start || cr.end !== last) {
                res.body?.cancel();
                return;
            }
            const buf = new Uint8Array(last - start + 1);
            let got = 0;
            this.stats.aheadRequests++;
            await this.stream.readInto(res, buf, 0, buf.length, (n) => {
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
 * Create a read-only file at `path` in the Emscripten FS whose reads go to `sfile`.
 * onError(err) is called once with the first stream error (the core just sees EIO).
 */
function mountStreamFile(FS, path, sfile, onError) {
    const slash = path.lastIndexOf("/");
    const dir = slash > 0 ? path.slice(0, slash) : "/";
    const node = FS.createFile(dir, path.slice(slash + 1), {}, true, false);
    node.contents = null;
    Object.defineProperty(node, "usedBytes", { get: () => sfile.size, configurable: true });
    let reported = false;
    const base = node.stream_ops;
    node.stream_ops = {
        llseek: base.llseek,
        read(stream, buffer, offset, length, position) {
            try {
                return sfile.read(position, new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length), length);
            } catch (e) {
                if (!reported && onError) {
                    reported = true;
                    onError(e);
                }
                throw new FS.ErrnoError(EIO);
            }
        },
        write() {
            throw new FS.ErrnoError(EACCES);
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

export { EJS_BlockCache, EJS_StreamFile, mountStreamFile, xhrSyncGet, DEFAULT_CACHE_BYTES };
