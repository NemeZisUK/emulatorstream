// RAR5 member index read by Range: file headers from the quick open record when there is one, else (and for any
// header it lacks) by walking the block headers and skipping each file's data area.

const RAR5_SIG = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00];
const RAR4_SIG = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00];
const CHUNK = 64 * 1024;
const MAX_CHUNK = 2 * 1024 * 1024;
const MAX_HEADER = 2 * 1024 * 1024;
const MAX_QUICK_OPEN = 64 * 1024 * 1024;
const MAX_BLOCKS = 1 << 20;

const TYPE = { MAIN: 1, FILE: 2, SERVICE: 3, ENCRYPTION: 4, END: 5 };

class BadRar extends Error {}

let crcTable = null;
function crc32(bytes) {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            crcTable[i] = c >>> 0;
        }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

class Fields {
    constructor(b, p, end) {
        this.b = b;
        this.p = p;
        this.end = end;
    }
    vint() {
        let v = 0;
        for (let i = 0; i < 10; i++) {
            if (this.p >= this.end) throw new BadRar("RAR header ended early");
            const x = this.b[this.p++];
            v += (x & 0x7F) * 2 ** (7 * i);
            if (!(x & 0x80)) return v;
        }
        throw new BadRar("bad RAR number");
    }
    u32() {
        if (this.p + 4 > this.end) throw new BadRar("RAR header ended early");
        const b = this.b, p = this.p;
        this.p += 4;
        return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
    }
    bytes(n) {
        if (this.p + n > this.end) throw new BadRar("RAR header ended early");
        const out = this.b.subarray(this.p, this.p + n);
        this.p += n;
        return out;
    }
}

// Header size field of a block: { headerSize, total } (total = CRC + size field + header)
function blockSize(b, o, end) {
    const f = new Fields(b, o + 4, end);
    const headerSize = f.vint();
    if (headerSize < 2 || headerSize > MAX_HEADER) throw new BadRar("bad RAR header size");
    return { headerSize, total: f.p - o + headerSize };
}

// One whole block header h (CRC checked): common fields, then `f` positioned at the type-specific fields
function parseBlock(h) {
    const { headerSize, total } = blockSize(h, 0, h.length);
    if (total !== h.length) throw new BadRar("RAR header length mismatch");
    if (crc32(h.subarray(4)) !== new Fields(h, 0, 4).u32()) throw new BadRar("RAR header CRC mismatch");
    const f = new Fields(h, total - headerSize, total);
    const type = f.vint(), flags = f.vint();
    const extraSize = flags & 1 ? f.vint() : 0;
    const dataSize = flags & 2 ? f.vint() : 0;
    if (extraSize > headerSize) throw new BadRar("bad RAR extra area");
    return { type, flags, dataSize, f, extra: new Fields(h, total - extraSize, total), total };
}

// File and service headers share a layout
function parseFileFields(f, extra) {
    const fileFlags = f.vint(), unpSize = f.vint();
    f.vint();
    if (fileFlags & 2) f.u32();
    const crc = fileFlags & 4 ? f.u32() : null;
    const comp = f.vint();
    f.vint();
    const name = new TextDecoder("utf-8").decode(f.bytes(f.vint()));
    let encrypted = false;
    while (extra.p < extra.end) {
        const recSize = extra.vint();
        const recEnd = extra.p + recSize;
        if (extra.vint() === 1) encrypted = true;
        extra.p = recEnd;
    }
    return { fileFlags, unpSize, crc, comp, name, encrypted };
}

/**
 * Member index of a RAR5 archive. read(start, length) → Uint8Array. Returns { kind: "rar5", entries, solid, requests,
 * quickOpen } or null when it can't be indexed (RAR4, encrypted headers, multi-volume, damaged). Entries: { name,
 * method, dataOffset, csize, size, crc32, solid, dictSize, version, rarMethod }; stored members that aren't encrypted
 * are method 0 (read by Range), others "rar5", "rar5-encrypted" or "rar5-split".
 */
async function readRar5Index(read, size, opts = {}) {
    // Volumes (opts.volumes = part sizes): whole RAR archives back to back in one address space
    const vols = opts.volumes || [size];
    let requests = 0;
    let winStart = 0, win = new Uint8Array(0), chunk = CHUNK;
    // Bytes at [start, start+length) from the read window. Read-ahead doubles while headers keep falling just past
    // the window (many small members) and drops back after a jump over a big member.
    const need = async (start, length) => {
        if (start < 0 || start + length > size) throw new BadRar("RAR block runs past the end of the file");
        if (start < winStart || start + length > winStart + win.length) {
            const gap = start - (winStart + win.length);
            chunk = gap >= 0 && gap < chunk * 4 ? Math.min(chunk * 2, MAX_CHUNK) : CHUNK;
            const n = Math.min(size - start, Math.max(length, chunk));
            requests++;
            win = await read(start, n);
            winStart = start;
        }
        return start - winStart;
    };
    // Header copies from the quick open record, by archive position
    const cache = new Map();
    let cacheHits = 0;
    const headerAt = async (pos) => {
        const c = cache.get(pos);
        if (c) {
            cacheHits++;
            return c;
        }
        let o = await need(pos, Math.min(7, size - pos));
        const { total } = blockSize(win, o, o + Math.min(7, size - pos));
        o = await need(pos, total);
        return win.slice(o, o + total);
    };
    // Quick open data: records of { CRC32, size, flags, offset back from the QO header, header copy }
    const loadQuickOpen = async (qoPos) => {
        const b = parseBlock(await headerAt(qoPos));
        if (b.type !== TYPE.SERVICE || !b.dataSize || b.dataSize > MAX_QUICK_OPEN) return;
        const s = parseFileFields(b.f, b.extra);
        if (s.name !== "QO" || s.encrypted || ((s.comp >>> 7) & 7) !== 0) return;
        const o = await need(qoPos + b.total, b.dataSize);
        const data = win.slice(o, o + b.dataSize);
        for (const r = new Fields(data, 0, data.length); r.p < r.end;) {
            const crc = r.u32();
            const start = r.p;
            const recSize = r.vint();
            const body = r.p;
            if (body + recSize > r.end || crc32(data.subarray(start, body + recSize)) !== crc) return;
            const x = new Fields(data, body, body + recSize);
            x.vint();
            const offset = x.vint(), len = x.vint();
            const h = x.bytes(len);
            try {
                parseBlock(h);
                cache.set(qoPos - offset, h);
            } catch (e) {
                if (!(e instanceof BadRar)) throw e;
            }
            r.p = body + recSize;
        }
    };
    const finish = (e, h) => {
        e.crc32 = h.crc === null || h.encrypted ? null : h.crc.toString(16).padStart(8, "0");
        if (h.encrypted) e.method = "rar5-encrypted";
        else if (e.rarMethod === 0 && e.csize === e.size && !(h.fileFlags & 8)) e.method = 0;
        else e.method = "rar5";
    };
    try {
        const entries = [];
        let solid = false, blocks = 0, quickOpen = false, split = null, volStart = 0;
        for (const volSize of vols) {
            const volEnd = volStart + volSize;
            let o = await need(volStart, Math.min(volSize, 8));
            if (volSize >= 7 && RAR4_SIG.every((x, i) => win[o + i] === x)) return null;
            if (volSize < 8 || !RAR5_SIG.every((x, i) => win[o + i] === x)) return null;
            let pos = volStart + 8, qoPos = -1;
            quickOpen = false;
            while (pos < volEnd) {
                if (++blocks > MAX_BLOCKS) throw new BadRar("too many RAR blocks");
                const b = parseBlock(await headerAt(pos));
                const dataStart = pos + b.total;
                if (b.type === TYPE.ENCRYPTION) return null;
                if (b.type === TYPE.MAIN) {
                    const archFlags = b.f.vint();
                    if ((archFlags & 1) && !opts.volumes) return null;
                    solid = !!(archFlags & 4);
                    let qo = 0;
                    for (const x = b.extra; x.p < x.end;) {
                        const recEnd = x.vint() + x.p;
                        if (x.vint() === 1 && (x.vint() & 1)) qo = x.vint();
                        x.p = recEnd;
                    }
                    if (qo) {
                        try {
                            await loadQuickOpen(pos + qo);
                            quickOpen = cache.size > 0;
                            if (quickOpen) qoPos = pos + qo;
                        } catch (e) {
                            if (!(e instanceof BadRar)) throw e;
                        }
                    }
                } else if (b.type === TYPE.FILE) {
                    const h = parseFileFields(b.f, b.extra);
                    const before = !!(b.flags & 0x08), after = !!(b.flags & 0x10);
                    if (before) {
                        // Next part of a file split across volumes: its data continues here
                        if (!opts.volumes || !split || split.name !== h.name) return null;
                        split.segments.push([dataStart, b.dataSize]);
                        split.csize += b.dataSize;
                        if (!after) { finish(split, h); split = null; }
                    } else if (!(h.fileFlags & 1)) {
                        if (split) return null;
                        const version = h.comp & 0x3F, method = (h.comp >>> 7) & 7;
                        const dictBase = 131072 * 2 ** ((h.comp >>> 10) & (version ? 0x1F : 0x0F));
                        const e = {
                            name: h.name, method: "rar5", dataOffset: dataStart, csize: b.dataSize, size: h.unpSize, crc32: null,
                            solid: !!(h.comp & 0x40), dictSize: version ? dictBase + dictBase / 32 * ((h.comp >>> 15) & 0x1F) : dictBase,
                            version, rarMethod: method
                        };
                        entries.push(e);
                        if (after && !opts.volumes) e.method = "rar5-split";
                        else if (after) { e.segments = [[dataStart, b.dataSize]]; split = e; }
                        else finish(e, h);
                    }
                } else if (b.type === TYPE.END) {
                    break;
                }
                pos = dataStart + b.dataSize;
                // Only the recovery record and end header follow the quick open record
                if (quickOpen && pos === qoPos) break;
            }
            volStart = volEnd;
        }
        if (split) return null;
        return { kind: "rar5", entries, solid, requests, quickOpen, cacheHits, volumes: vols.length };
    } catch (e) {
        if (e instanceof BadRar) return null;
        throw e;
    }
}

// Fingerprint of a RAR5 member list (a seek index only fits the archive it was built for)
function rarListCrc(entries) {
    const s = entries.map((e) => [e.name, e.size, e.csize, e.dataOffset, e.crc32, e.solid ? 1 : 0].concat(e.segments ? [e.segments.join(";")] : []).join("\u0001")).join("\u0002");
    return crc32(new TextEncoder().encode(s));
}

// Where a member's packed data is: [[offset, length], …] (several pieces when it's split across volumes)
function rarSegments(e) {
    return e.segments || [[e.dataOffset, e.csize]];
}

// Solid groups (or single files) of compressed RAR5 members that the own decoder reads: [{ first, entries }]
function rarGroups(entries) {
    const groups = [];
    entries.forEach((e, i) => {
        if (e.method !== "rar5") {
            if (e.method !== 0 && groups.length && e.solid) groups[groups.length - 1].broken = true;
            return;
        }
        if (!e.solid || !groups.length) groups.push({ first: i, entries: [] });
        groups[groups.length - 1].entries.push(e);
    });
    return groups.filter((g) => !g.broken);
}

export { readRar5Index, crc32, rarListCrc, rarGroups, rarSegments };
