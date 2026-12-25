// Where a game's saves are kept between visits. A store keeps files per { kind, game, account }; EJS_SaveSync copies
// the game's save folder in from the store before the core starts and pushes changed files back while it runs.
// Store interface (host objects implement the same four methods, all async):
//   list(scope) → [{ path, size, mtime }]   get(scope, path) → Uint8Array | null
//   put(scope, path, data, { mtime })        remove(scope, path)
// scope = { kind: "save" | "state" | "disk", game: "<save key>", account: "<account folder>" | null }
import { crc32 } from "./inflate.js";

export const KINDS = ["save", "state", "disk"];
export const LOCAL_DB = "EmulatorStream-saves";
const LOCAL_STORE = "files";

export class EJS_SaveStoreError extends Error {
    constructor(message, status) {
        super(message);
        this.name = "EJS_SaveStoreError";
        this.status = status || 0;
    }
}

// Relative "/"-separated path with no empty, "." or ".." parts, or null
export function cleanPath(p) {
    if (typeof p !== "string") return null;
    const parts = p.replace(/\\/g, "/").split("/");
    if (!parts.length || parts.some((x) => x === "" || x === "." || x === "..")) return null;
    return parts.join("/");
}

function checkScope(scope) {
    if (!scope || !KINDS.includes(scope.kind) || typeof scope.game !== "string" || !scope.game) {
        throw new EJS_SaveStoreError("Bad save scope");
    }
}

function toBytes(data) {
    if (data == null) return null;
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new EJS_SaveStoreError("Save data must be bytes");
}

function localPrefix(scope) {
    return scope.kind + "/" + (scope.account || "guest") + "/" + scope.game + "/";
}

// Browser IndexedDB, one record per file: key "<kind>/<account|guest>/<game>/<path>" → { data, size, mtime }
export class EJS_LocalSaveStore {
    constructor(idb = (typeof indexedDB !== "undefined" ? indexedDB : null), dbName = LOCAL_DB) {
        this.idb = idb;
        this.dbName = dbName;
        this.db = null;
    }
    open() {
        if (this.db) return this.db;
        this.db = new Promise((resolve, reject) => {
            if (!this.idb) return reject(new EJS_SaveStoreError("This browser can't store saves (no IndexedDB)"));
            const req = this.idb.open(this.dbName, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(LOCAL_STORE)) req.result.createObjectStore(LOCAL_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(new EJS_SaveStoreError("Could not open the save database"));
            req.onblocked = () => reject(new EJS_SaveStoreError("Save database is blocked by another tab"));
        });
        this.db.catch(() => { this.db = null; });
        return this.db;
    }
    async tx(mode, fn) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const t = db.transaction(LOCAL_STORE, mode);
            const out = fn(t.objectStore(LOCAL_STORE));
            t.oncomplete = () => resolve(out.value);
            t.onerror = t.onabort = () => reject(new EJS_SaveStoreError("Save database error: " + (t.error && t.error.message)));
        });
    }
    async list(scope) {
        checkScope(scope);
        const prefix = localPrefix(scope);
        const range = IDBKeyRange.bound(prefix, prefix + "￿");
        return this.tx("readonly", (store) => {
            const out = { value: [] };
            store.openCursor(range).onsuccess = (e) => {
                const c = e.target.result;
                if (!c) return;
                out.value.push({ path: String(c.key).slice(prefix.length), size: c.value.size, mtime: c.value.mtime });
                c.continue();
            };
            return out;
        });
    }
    async get(scope, path) {
        checkScope(scope);
        const key = localPrefix(scope) + cleanPath(path);
        return this.tx("readonly", (store) => {
            const out = { value: null };
            store.get(key).onsuccess = (e) => { out.value = e.target.result ? toBytes(e.target.result.data) : null; };
            return out;
        });
    }
    async put(scope, path, data, meta = {}) {
        checkScope(scope);
        const p = cleanPath(path);
        if (!p) throw new EJS_SaveStoreError("Bad save path: " + path);
        const bytes = toBytes(data);
        const copy = bytes.slice();
        await this.tx("readwrite", (store) => {
            store.put({ data: copy, size: copy.length, mtime: meta.mtime || Date.now() }, localPrefix(scope) + p);
            return {};
        });
    }
    async remove(scope, path) {
        checkScope(scope);
        await this.tx("readwrite", (store) => {
            store.delete(localPrefix(scope) + cleanPath(path));
            return {};
        });
    }
}

// Kept for this visit only (EJS_saveStorage = "none"): nothing survives a reload, export/import still work
export class EJS_MemorySaveStore {
    constructor() {
        this.files = new Map();
    }
    async list(scope) {
        checkScope(scope);
        const prefix = localPrefix(scope);
        const out = [];
        for (const [k, v] of this.files) if (k.startsWith(prefix)) out.push({ path: k.slice(prefix.length), size: v.size, mtime: v.mtime });
        return out;
    }
    async get(scope, path) {
        checkScope(scope);
        const v = this.files.get(localPrefix(scope) + cleanPath(path));
        return v ? v.data : null;
    }
    async put(scope, path, data, meta = {}) {
        checkScope(scope);
        const p = cleanPath(path);
        if (!p) throw new EJS_SaveStoreError("Bad save path: " + path);
        const copy = toBytes(data).slice();
        this.files.set(localPrefix(scope) + p, { data: copy, size: copy.length, mtime: meta.mtime || Date.now() });
    }
    async remove(scope, path) {
        checkScope(scope);
        this.files.delete(localPrefix(scope) + cleanPath(path));
    }
}

// Host-supplied object with the four store methods; results are normalised and checked
export class EJS_HostSaveStore {
    constructor(host) {
        for (const m of ["list", "get", "put", "remove"]) {
            if (!host || typeof host[m] !== "function") throw new EJS_SaveStoreError("EJS_storage needs list, get, put and remove functions");
        }
        this.host = host;
    }
    async list(scope) {
        checkScope(scope);
        const r = await this.host.list(Object.assign({}, scope));
        if (!Array.isArray(r)) throw new EJS_SaveStoreError("EJS_storage.list must return an array");
        return r.filter((f) => f && cleanPath(f.path)).map((f) => ({ path: cleanPath(f.path), size: Number(f.size) || 0, mtime: Number(f.mtime) || 0 }));
    }
    async get(scope, path) {
        checkScope(scope);
        let r = await this.host.get(Object.assign({}, scope), cleanPath(path));
        if (r && typeof Blob !== "undefined" && r instanceof Blob) r = await r.arrayBuffer();
        return toBytes(r);
    }
    async put(scope, path, data, meta = {}) {
        checkScope(scope);
        const p = cleanPath(path);
        if (!p) throw new EJS_SaveStoreError("Bad save path: " + path);
        await this.host.put(Object.assign({}, scope), p, toBytes(data).slice(), { mtime: meta.mtime || Date.now() });
    }
    async remove(scope, path) {
        checkScope(scope);
        await this.host.remove(Object.assign({}, scope), cleanPath(path));
    }
}

// Plain REST server (docs/storage-api.md): <base>/<kind>/<game>/ lists, <base>/<kind>/<game>/<path> = GET/PUT/DELETE.
// The server knows the account from the request (cookie or bearer token), so it isn't in the URL.
export class EJS_RestSaveStore {
    constructor(opts = {}) {
        if (typeof opts.url !== "string" || !opts.url) throw new EJS_SaveStoreError("EJS_storageUrl is empty");
        this.base = opts.url.replace(/\/+$/, "");
        this.token = typeof opts.token === "string" ? opts.token : null;
        this.getToken = typeof opts.getToken === "function" ? opts.getToken : null;
        this.credentials = opts.credentials === true ? "include" : (typeof opts.credentials === "string" ? opts.credentials : "same-origin");
        this.fetch = opts.fetch || ((...a) => fetch(...a));
    }
    url(scope, path) {
        const enc = encodeURIComponent;
        return this.base + "/" + enc(scope.kind) + "/" + enc(scope.game) + "/" + (path ? path.split("/").map(enc).join("/") : "");
    }
    async auth(refresh) {
        if (this.getToken && (refresh || !this.token)) this.token = await this.getToken(!!refresh);
        return this.token ? { Authorization: "Bearer " + this.token } : {};
    }
    async request(method, url, body, extra = {}) {
        for (let attempt = 0; ; attempt++) {
            const headers = Object.assign({}, await this.auth(attempt > 0), extra);
            let res;
            try {
                res = await this.fetch(url, { method, headers, body, credentials: this.credentials, cache: "no-store" });
            } catch (e) {
                throw new EJS_SaveStoreError("Save server unreachable", 0);
            }
            if (res.status === 401 && attempt === 0 && this.getToken) continue;
            return res;
        }
    }
    fail(res, what) {
        return new EJS_SaveStoreError(what + " failed: HTTP " + res.status + (res.status === 401 || res.status === 403 ? " (not signed in?)" : ""), res.status);
    }
    async list(scope) {
        checkScope(scope);
        const res = await this.request("GET", this.url(scope, ""), undefined, { Accept: "application/json" });
        if (res.status === 404) return [];
        if (!res.ok) throw this.fail(res, "Listing saves");
        let body;
        try {
            body = await res.json();
        } catch (e) {
            throw new EJS_SaveStoreError("Save server sent a bad file list");
        }
        const files = Array.isArray(body) ? body : body && body.files;
        if (!Array.isArray(files)) throw new EJS_SaveStoreError("Save server sent a bad file list");
        return files.filter((f) => f && cleanPath(f.path)).map((f) => ({ path: cleanPath(f.path), size: Number(f.size) || 0, mtime: Number(f.mtime) || 0 }));
    }
    async get(scope, path) {
        checkScope(scope);
        const res = await this.request("GET", this.url(scope, cleanPath(path)));
        if (res.status === 404) return null;
        if (!res.ok) throw this.fail(res, "Loading a save");
        return new Uint8Array(await res.arrayBuffer());
    }
    async put(scope, path, data, meta = {}) {
        checkScope(scope);
        const p = cleanPath(path);
        if (!p) throw new EJS_SaveStoreError("Bad save path: " + path);
        const res = await this.request("PUT", this.url(scope, p), toBytes(data).slice(), {
            "Content-Type": "application/octet-stream",
            "X-EJS-Mtime": String(meta.mtime || Date.now())
        });
        if (!res.ok) throw this.fail(res, "Storing a save");
    }
    async remove(scope, path) {
        checkScope(scope);
        const res = await this.request("DELETE", this.url(scope, cleanPath(path)));
        if (!res.ok && res.status !== 404) throw this.fail(res, "Deleting a save");
    }
}

/**
 * Picks the store from the page config, first match wins:
 * EJS_storage (host object) → EJS_storageUrl (REST) → EJS_saveStorage "none" → local browser (default).
 * → { mode: "host" | "rest" | "none" | "local", store, signedIn, notice }
 * notice = text to show at start, or null (guest on local storage: saves stay on this device)
 */
export function createSaveStore(config = {}, env = {}) {
    const signedIn = (typeof config.saveAccount === "string" && config.saveAccount.trim() !== "") ||
        (typeof config.saveAccount === "number" && Number.isFinite(config.saveAccount));
    let mode, store;
    if (config.storage && typeof config.storage === "object") {
        mode = "host";
        store = new EJS_HostSaveStore(config.storage);
    } else if (typeof config.storageUrl === "string" && config.storageUrl) {
        mode = "rest";
        store = new EJS_RestSaveStore({ url: config.storageUrl, token: config.storageToken, getToken: config.storageGetToken, credentials: config.storageCredentials, fetch: env.fetch });
    } else if (config.saveStorage === "none" || config.saveStorage === false) {
        mode = "none";
        store = new EJS_MemorySaveStore();
    } else {
        mode = "local";
        store = new EJS_LocalSaveStore(env.indexedDB !== undefined ? env.indexedDB : (typeof indexedDB !== "undefined" ? indexedDB : null));
    }
    const notice = mode === "local" && !signedIn && config.saveNotice !== false ? "Not signed in: saves stay on this device" : null;
    return { mode, store, signedIn, notice };
}

const sigOf = (f) => f.size + ":" + f.mtime;

/**
 * Keeps one game folder and one store in step.
 * fs = { list() → [{ path, size, mtime }], read(path) → Uint8Array, write(path, data), remove(path) } (sync, MEMFS)
 * pull() before the core starts; check() after saves (and every intervalMs) pushes new/changed/deleted files.
 */
export class EJS_SaveSync {
    constructor(opts) {
        this.store = opts.store;
        this.scope = opts.scope;
        this.fs = opts.fs;
        this.intervalMs = opts.intervalMs === undefined ? 2000 : opts.intervalMs;
        this.retryMs = opts.retryMs === undefined ? 5000 : opts.retryMs;
        this.maxRetryMs = opts.maxRetryMs === undefined ? 60000 : opts.maxRetryMs;
        this.onError = opts.onError || null;
        this.onStored = opts.onStored || null;
        this.now = opts.now || (() => Date.now());
        this.known = new Map();   // path → { sig, crc } as last pulled/pushed
        this.queue = new Map();   // path → { data, mtime } | null (delete), newest wins
        this.chain = Promise.resolve();
        this.running = false;
        this.failures = 0;
        this.retryAt = 0;
        this.lastError = null;
        this.stats = { pulled: 0, pulledBytes: 0, pushed: 0, pushedBytes: 0, removed: 0, errors: 0 };
        this.timer = null;
    }
    async pull() {
        const files = await this.store.list(this.scope);
        for (const f of files) {
            const data = await this.store.get(this.scope, f.path);
            if (!data) continue;
            this.fs.write(f.path, data);
            this.known.set(f.path, { sig: null, crc: crc32(data) });
            this.stats.pulled++;
            this.stats.pulledBytes += data.length;
        }
        for (const f of this.fs.list()) {
            const k = this.known.get(f.path);
            if (k) k.sig = sigOf(f);
        }
        return { files: this.stats.pulled, bytes: this.stats.pulledBytes };
    }
    // Scan the folder now (sync) and queue what changed; the store writes run in the background
    check() {
        const seen = new Set();
        for (const f of this.fs.list()) {
            seen.add(f.path);
            const k = this.known.get(f.path);
            const sig = sigOf(f);
            if (k && k.sig === sig) continue;
            const data = this.fs.read(f.path);
            const crc = crc32(data);
            if (k && k.crc === crc) {
                k.sig = sig;
                continue;
            }
            this.known.set(f.path, { sig, crc });
            this.queue.set(f.path, { data: data.slice(), mtime: f.mtime || this.now() });
        }
        for (const path of [...this.known.keys()]) {
            if (!seen.has(path)) {
                this.known.delete(path);
                this.queue.set(path, null);
            }
        }
        return this.flush();
    }
    pending() {
        return this.queue.size + (this.running ? 1 : 0);
    }
    flush(force) {
        if (!this.queue.size || this.running) return this.chain;
        if (!force && this.retryAt && this.now() < this.retryAt) return this.chain;
        this.running = true;
        this.chain = this.chain.then(async () => {
            while (this.queue.size) {
                const [path, item] = this.queue.entries().next().value;
                this.queue.delete(path);
                try {
                    if (item) {
                        await this.store.put(this.scope, path, item.data, { mtime: item.mtime });
                        this.stats.pushed++;
                        this.stats.pushedBytes += item.data.length;
                    } else {
                        await this.store.remove(this.scope, path);
                        this.stats.removed++;
                    }
                    if (this.failures) this.failures = 0;
                    this.retryAt = 0;
                    this.lastError = null;
                    if (this.onStored) this.onStored(path, item ? item.data.length : -1);
                } catch (e) {
                    if (!this.queue.has(path)) this.queue.set(path, item);
                    this.failures++;
                    this.stats.errors++;
                    this.lastError = e;
                    this.retryAt = this.now() + Math.min(this.maxRetryMs, this.retryMs * 2 ** (this.failures - 1));
                    if (this.onError) this.onError(e, this.failures);
                    break;
                }
            }
        }).finally(() => { this.running = false; });
        return this.chain;
    }
    start() {
        if (this.timer || !this.intervalMs) return;
        this.timer = setInterval(() => {
            try {
                this.check();
            } catch (e) {
                if (this.onError) this.onError(e, ++this.failures);
            }
        }, this.intervalMs);
    }
    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }
    // Last scan + push on exit; resolves once the store has everything (or the push failed)
    finish() {
        this.stop();
        try {
            this.check();
        } catch (e) {}
        return this.flush(true);
    }
    status() {
        return Object.assign({ pending: this.pending(), failures: this.failures, lastError: this.lastError ? this.lastError.message : null }, this.stats);
    }
}

/**
 * Save files the old IDBFS save folder (IndexedDB database "/data/saves") kept, without creating that database:
 * → [{ path (absolute), data }] for paths accept(path) returns true for
 */
export function readLegacySaves(idb, accept, dbName = "/data/saves") {
    return new Promise((resolve) => {
        if (!idb) return resolve([]);
        let created = false;
        let req;
        try {
            req = idb.open(dbName);
        } catch (e) {
            return resolve([]);
        }
        req.onupgradeneeded = () => {
            created = true;
            req.transaction.abort();
        };
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
            const db = req.result;
            if (created || !db.objectStoreNames.contains("FILE_DATA")) {
                db.close();
                return resolve([]);
            }
            const out = [];
            const t = db.transaction("FILE_DATA", "readonly");
            t.objectStore("FILE_DATA").openCursor().onsuccess = (e) => {
                const c = e.target.result;
                if (!c) return;
                const v = c.value;
                if (v && v.contents && accept(String(c.key))) out.push({ path: String(c.key), data: toBytes(v.contents) });
                c.continue();
            };
            t.oncomplete = () => { db.close(); resolve(out); };
            t.onerror = t.onabort = () => { db.close(); resolve(out); };
        };
    });
}
