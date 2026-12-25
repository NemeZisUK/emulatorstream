// Disk writes kept between visits: the pages of a floppy/hard disk image that differ from the server's copy,
// stored as one overlay file per disk in the save store (kind "disk") and put back on top of the disk the next time
// it loads. The server's file is never written.
// Overlay file (little-endian): "ESOV", u16 version, u16 0, u32 pageSize, u64 baseSize, u32 baseCrc, u64 size,
// u32 count, count × u32 page number, then each page's bytes (min(pageSize, size - page × pageSize) each).
import { crc32 } from "./inflate.js";
import { cleanPath } from "./savestore.js";

export const OVERLAY_PAGE = 32768;
export const OVERLAY_EXT = ".esov";
const MAGIC = [0x45, 0x53, 0x4f, 0x56];
const VERSION = 1;
const HEADER = 36;

export class EJS_OverlayError extends Error {
    constructor(message) {
        super(message);
        this.name = "EJS_OverlayError";
    }
}

const pageLen = (size, page, pageSize) => Math.max(0, Math.min(pageSize, size - page * pageSize));
const pageCount = (size, pageSize) => Math.ceil(size / pageSize);
const setU64 = (v, o, n) => {
    v.setUint32(o, n % 4294967296, true);
    v.setUint32(o + 4, Math.floor(n / 4294967296), true);
};
const getU64 = (v, o) => v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;

// CRC-32 of each page
export function pageCrcs(bytes, pageSize = OVERLAY_PAGE) {
    const n = pageCount(bytes.length, pageSize);
    const out = new Uint32Array(n);
    for (let p = 0; p < n; p++) out[p] = crc32(bytes.subarray(p * pageSize, p * pageSize + pageLen(bytes.length, p, pageSize)));
    return out;
}

// What the disk looked like when it came from the server
export function diskBase(bytes, pageSize = OVERLAY_PAGE) {
    return { size: bytes.length, crc: crc32(bytes), pageSize, pages: pageCrcs(bytes, pageSize) };
}

// Pages of `bytes` that differ from `base` → overlay { pageSize, baseSize, baseCrc, size, pages: Map }, or null if unchanged
export function diffOverlay(base, bytes) {
    const ps = base.pageSize;
    const pages = new Map();
    const n = pageCount(bytes.length, ps);
    for (let p = 0; p < n; p++) {
        const len = pageLen(bytes.length, p, ps);
        const data = bytes.subarray(p * ps, p * ps + len);
        if (p >= base.pages.length || len !== pageLen(base.size, p, ps) || crc32(data) !== base.pages[p]) pages.set(p, data);
    }
    if (!pages.size && bytes.length === base.size) return null;
    return { pageSize: ps, baseSize: base.size, baseCrc: base.crc, size: bytes.length, pages };
}

export function encodeOverlay(ov) {
    const order = [...ov.pages.keys()].sort((a, b) => a - b);
    let dataBytes = 0;
    for (const p of order) {
        const len = pageLen(ov.size, p, ov.pageSize);
        if (p >= pageCount(ov.size, ov.pageSize) || ov.pages.get(p).length !== len) throw new EJS_OverlayError("Overlay page " + p + " has the wrong size");
        dataBytes += len;
    }
    const out = new Uint8Array(HEADER + order.length * 4 + dataBytes);
    const v = new DataView(out.buffer);
    out.set(MAGIC, 0);
    v.setUint16(4, VERSION, true);
    v.setUint32(8, ov.pageSize, true);
    setU64(v, 12, ov.baseSize);
    v.setUint32(20, ov.baseCrc >>> 0, true);
    setU64(v, 24, ov.size);
    v.setUint32(32, order.length, true);
    let o = HEADER;
    for (const p of order) {
        v.setUint32(o, p, true);
        o += 4;
    }
    for (const p of order) {
        out.set(ov.pages.get(p), o);
        o += ov.pages.get(p).length;
    }
    return out;
}

export function decodeOverlay(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < HEADER || MAGIC.some((b, i) => bytes[i] !== b)) throw new EJS_OverlayError("Not a disk overlay");
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (v.getUint16(4, true) !== VERSION) throw new EJS_OverlayError("Unknown disk overlay version");
    const pageSize = v.getUint32(8, true);
    const ov = { pageSize, baseSize: getU64(v, 12), baseCrc: v.getUint32(20, true), size: getU64(v, 24), pages: new Map() };
    const count = v.getUint32(32, true);
    if (!pageSize || pageSize % 512 || HEADER + count * 4 > bytes.length) throw new EJS_OverlayError("Broken disk overlay");
    let o = HEADER + count * 4;
    let last = -1;
    for (let i = 0; i < count; i++) {
        const p = v.getUint32(HEADER + i * 4, true);
        const len = pageLen(ov.size, p, pageSize);
        if (p <= last || p >= pageCount(ov.size, pageSize) || o + len > bytes.length) throw new EJS_OverlayError("Broken disk overlay");
        ov.pages.set(p, bytes.subarray(o, o + len));
        o += len;
        last = p;
    }
    if (o !== bytes.length) throw new EJS_OverlayError("Broken disk overlay");
    return ov;
}

// The disk with the overlay on top (same array when the size is unchanged)
export function applyOverlay(bytes, ov) {
    const out = ov.size === bytes.length ? bytes : new Uint8Array(ov.size);
    if (out !== bytes) out.set(bytes.subarray(0, Math.min(bytes.length, ov.size)));
    for (const [p, data] of ov.pages) out.set(data, p * ov.pageSize);
    return out;
}

// Store path of a disk's overlay ("games/Disk 1.adf" → "games/Disk 1.adf.esov"), or null for a bad path
export function overlayName(path) {
    const p = cleanPath(String(path || "").replace(/^\/+/, ""));
    return p ? p + OVERLAY_EXT : null;
}

/**
 * The writable disks of one game, seen as a folder of overlay files for EJS_SaveSync.
 * disk = { bytes() → Uint8Array | null (null until loaded), version() → changes on every write, setBytes(bytes) }
 * Call loaded(path) as soon as a disk's bytes arrive, before the core reads them.
 */
export class EJS_DiskOverlays {
    constructor(opts = {}) {
        this.pageSize = opts.pageSize || OVERLAY_PAGE;
        this.onMismatch = opts.onMismatch || null;
        this.onApplied = opts.onApplied || null;
        this.now = opts.now || (() => Date.now());
        this.disks = new Map();   // overlay name → { path, disk, base, version, data, mtime, applied }
        this.stored = new Map();  // overlay name → bytes from the store not put on a disk (not loaded yet, or mismatched)
    }
    add(path, disk) {
        const name = overlayName(path);
        if (!name) return null;
        const e = { name, path, disk, base: null, version: undefined, data: null, mtime: 0, applied: false };
        this.disks.set(name, e);
        this.loadedEntry(e);
        return e;
    }
    loaded(path) {
        const e = this.disks.get(overlayName(path));
        if (e) this.loadedEntry(e);
    }
    loadedEntry(e) {
        if (e.base) return;
        const bytes = e.disk.bytes();
        if (!bytes) return;
        e.base = diskBase(bytes, this.pageSize);
        if (this.stored.has(e.name)) this.applyStored(e);
    }
    applyStored(e) {
        let ov;
        try {
            ov = decodeOverlay(this.stored.get(e.name));
            if (ov.baseSize !== e.base.size || ov.baseCrc !== e.base.crc) throw new EJS_OverlayError("saved for a different version of this disk");
        } catch (err) {
            if (this.onMismatch) this.onMismatch(e.path, err.message);
            return;
        }
        e.disk.setBytes(applyOverlay(e.disk.bytes(), ov));
        this.stored.delete(e.name);
        e.applied = true;
        e.version = undefined;
        if (this.onApplied) this.onApplied(e.path, ov.pages.size);
    }
    // Current overlay of a loaded disk (recomputed only after it was written)
    current(e) {
        if (!e.base) this.loadedEntry(e);
        if (!e.base) return null;
        const v = e.disk.version();
        if (v !== e.version) {
            e.version = v;
            const ov = diffOverlay(e.base, e.disk.bytes());
            e.data = ov ? encodeOverlay(ov) : null;
            e.mtime = this.now();
            // Once this disk has its own changes, an unusable stored overlay is replaced
            if (e.data) this.stored.delete(e.name);
        }
        return e.data;
    }
    // Recompute every loaded disk's overlay on the next scan (a write can share a version with the last scan)
    invalidate() {
        for (const e of this.disks.values()) e.version = undefined;
    }
    fs() {
        return {
            list: () => {
                const out = [];
                for (const e of this.disks.values()) {
                    const data = this.current(e);
                    if (data) out.push({ path: e.name, size: data.length, mtime: e.mtime });
                }
                for (const [name, data] of this.stored) {
                    if (!out.some((f) => f.path === name)) out.push({ path: name, size: data.length, mtime: 0 });
                }
                return out;
            },
            read: (name) => {
                const e = this.disks.get(name);
                const data = e ? this.current(e) : null;
                return data || this.stored.get(name) || new Uint8Array(0);
            },
            write: (name, data) => {
                this.stored.set(name, data.slice());
                const e = this.disks.get(name);
                if (e && e.base) this.applyStored(e);
                else if (e) this.loadedEntry(e);
            },
            remove: (name) => {
                this.stored.delete(name);
            }
        };
    }
    status() {
        return [...this.disks.values()].map((e) => ({ path: e.path, loaded: !!e.base, applied: e.applied, changed: !!this.current(e), overlayBytes: e.data ? e.data.length : 0 }));
    }
}
