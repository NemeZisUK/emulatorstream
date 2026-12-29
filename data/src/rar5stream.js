// Restartable RAR5 decoder over a ring dictionary: RAR5 files and solid groups read through a seek index v2
// (docs/seek-index-v2.md). Filters are applied on output (applyFilters); the ring keeps the unfiltered bytes.

export class Rar5Error extends Error {}

export const KIND_RAR5 = 3;
export const FILTER_DELTA = 0, FILTER_E8 = 1, FILTER_E8E9 = 2, FILTER_ARM = 3;

const NC = 306, DCB = 64, DCX = 80, LDC = 16, RC = 44, BC = 20;
const MAX_FILTER_BLOCK = 0x400000;
const QUICK = 10;
const STATE_HEADER = 64;
const FILTER_REC = 22;
// Most input one symbol or filter record can use, in bytes
const SYMBOL_BYTES = 12;
// Input a block header plus its tables can use
const HEADER_BYTES = 1024;
const NO_DIST = 2 ** 53;

// Canonical Huffman table (lengths 0-15) with left-aligned code limits and a quick lookup for short codes
class HuffTable {
    constructor(size) {
        this.size = size;
        this.decodeLen = new Uint32Array(16);
        this.decodePos = new Uint32Array(16);
        this.decodeNum = new Uint16Array(size);
        this.quickLen = new Uint8Array(1 << QUICK);
        this.quickNum = new Uint16Array(1 << QUICK);
    }

    build(lengths, off) {
        const size = this.size, decodeLen = this.decodeLen, decodePos = this.decodePos, decodeNum = this.decodeNum;
        const count = new Uint32Array(16);
        for (let i = 0; i < size; i++) count[lengths[off + i] & 15]++;
        count[0] = 0;
        decodeNum.fill(0);
        decodePos[0] = 0;
        decodeLen[0] = 0;
        let upper = 0;
        for (let i = 1; i < 16; i++) {
            upper = (upper + count[i]) >>> 0;
            decodeLen[i] = upper << (16 - i);
            upper = (upper * 2) >>> 0;
            decodePos[i] = decodePos[i - 1] + count[i - 1];
        }
        const next = decodePos.slice();
        for (let i = 0; i < size; i++) {
            const l = lengths[off + i] & 15;
            if (l) decodeNum[next[l]++] = i;
        }
        let cur = 1;
        for (let code = 0; code < 1 << QUICK; code++) {
            const bf = code << (16 - QUICK);
            while (cur < 16 && bf >= decodeLen[cur]) cur++;
            this.quickLen[code] = cur;
            const dist = ((bf - decodeLen[cur - 1]) >>> 0) >>> (16 - cur);
            const pos = cur < 16 ? decodePos[cur] + dist : size;
            this.quickNum[code] = pos < size ? decodeNum[pos] : 0;
        }
    }
}

// Symbol for a 16-bit look-ahead bf: (symbol | length << 16)
function huff(t, bf) {
    bf &= 0xFFFE;
    const dl = t.decodeLen;
    if (bf < dl[QUICK]) {
        const c = bf >>> (16 - QUICK);
        return t.quickNum[c] | (t.quickLen[c] << 16);
    }
    let bits = 15;
    for (let i = QUICK + 1; i < 15; i++) {
        if (bf < dl[i]) { bits = i; break; }
    }
    let pos = t.decodePos[bits] + (((bf - dl[bits - 1]) >>> 0) >>> (16 - bits));
    if (pos >= t.size) pos = 0;
    return t.decodeNum[pos] | (bits << 16);
}

/**
 * Decodes one RAR5 file, or a solid group of files, into a ring buffer. files = [{ csize, size }] in archive order:
 * their packed data areas are concatenated into one input space (offsets in setInput / ip) and their outputs into
 * one output space (total). The first file starts fresh, the rest continue its dictionary and tables.
 * opts.version = 1 for RAR 7 extended distances, opts.extra = ring bytes beyond the dictionary,
 * opts.collectFilters = false when the caller already knows the filters (seek index).
 */
class Rar5Stream {
    constructor(files, dictSize, opts = {}) {
        let packStart = 0, outStart = 0;
        this.files = files.map((f) => {
            const x = { csize: f.csize, size: f.size, packStart, outStart };
            packStart += f.csize;
            outStart += f.size;
            return x;
        });
        this.size = outStart;
        this.packSize = packStart;
        this.version = opts.version || 0;
        this.dc = this.version ? DCX : DCB;
        this.dictSize = Math.max(131072, dictSize);
        this.rs = Math.max(1, Math.min(this.size, this.dictSize + (opts.extra || 0)));
        this.ring = new Uint8Array(this.rs);
        this.dp = 0;
        this.total = 0;
        this.lengths = new Uint8Array(NC + DCX + LDC + RC);
        this.bd = new HuffTable(BC);
        this.ld = new HuffTable(NC);
        this.dd = new HuffTable(this.dc);
        this.ldd = new HuffTable(LDC);
        this.rd = new HuffTable(RC);
        this.tablesRead = false;
        this.fi = 0;
        this.fileReady = false;
        this.inBlock = false;
        this.blockEnd = 0;
        this.blockBits = 8;
        this.lastBlock = false;
        this.od0 = this.od1 = this.od2 = this.od3 = NO_DIST;
        this.lastLength = 0;
        this.input = null; this.inBase = 0; this.inEnd = 0;
        this.ip = 0; this.bit = 0;
        this.starved = false;
        this.collectFilters = opts.collectFilters !== false;
        this.filters = [];
        // Builder only: reads of output positions below trackBelow are pushed to track as (start, length) pairs
        this.trackBelow = -1;
        this.track = null;
    }

    // Packed bytes from absolute input offset `base`
    setInput(bytes, base) {
        this.input = bytes;
        this.inBase = base;
        this.inEnd = base + bytes.length;
    }

    // Input needed to go on: [ip, ip + n), or the rest of the current file's packed data
    haveInput(n) {
        if (this.ip < this.inBase) return false;
        const f = this.files[this.fi];
        return this.inEnd - this.ip >= n || (f && this.inEnd >= f.packStart + f.csize);
    }

    byteAt(i) {
        if (i < this.inBase || i >= this.inEnd) {
            const f = this.files[this.fi];
            if (f && i >= f.packStart + f.csize && i >= this.inBase) return 0;
            throw new Rar5Error("RAR input ended early");
        }
        return this.input[i - this.inBase];
    }

    peek16() {
        const i = this.ip;
        return (((this.byteAt(i) << 16) | (this.byteAt(i + 1) << 8) | this.byteAt(i + 2)) >>> (8 - this.bit)) & 0xFFFF;
    }

    bits(n) {
        const v = this.peek16() >>> (16 - n);
        this.skip(n);
        return v;
    }

    skip(n) {
        const b = this.bit + n;
        this.ip += b >>> 3;
        this.bit = b & 7;
    }

    noteRead(start, len) {
        const end = Math.min(start + len, this.trackBelow);
        if (end > start) this.track.push(start, end - start);
    }

    resetFile(first) {
        if (first) {
            this.od0 = this.od1 = this.od2 = this.od3 = NO_DIST;
            this.lastLength = 0;
            this.tablesRead = false;
        }
        const f = this.files[this.fi];
        this.ip = f.packStart;
        this.bit = 0;
        this.inBlock = false;
        this.lastBlock = false;
        this.fileReady = true;
        if (f.csize > 0) {
            this.readBlockHeader();
            if (!this.tablesRead) throw new Rar5Error("RAR file starts without tables");
        } else if (f.size > 0) {
            throw new Rar5Error("RAR file has no packed data");
        }
    }

    readBlockHeader() {
        if (this.bit) { this.ip++; this.bit = 0; }
        const p = this.ip;
        const flags = this.byteAt(p), check = this.byteAt(p + 1);
        const n = ((flags >>> 3) & 3) + 1;
        if (n === 4) throw new Rar5Error("bad RAR block header");
        let size = 0;
        for (let i = 0; i < n; i++) size += this.byteAt(p + 2 + i) << (8 * i);
        if (((0x5A ^ flags ^ size ^ (size >>> 8) ^ (size >>> 16)) & 0xFF) !== check) throw new Rar5Error("bad RAR block header checksum");
        this.ip = p + 2 + n;
        this.blockEnd = this.ip + size;
        this.blockBits = (flags & 7) + 1;
        this.lastBlock = !!(flags & 0x40);
        this.inBlock = true;
        if (flags & 0x80) this.readTables();
        else if (!this.tablesRead) throw new Rar5Error("RAR block without tables");
    }

    readTables() {
        const bl = new Uint8Array(BC);
        for (let i = 0; i < BC; i++) {
            const len = this.bits(4);
            if (len === 15) {
                let zeros = this.bits(4);
                if (zeros === 0) bl[i] = 15;
                else {
                    zeros += 2;
                    while (zeros-- > 0 && i < BC) bl[i++] = 0;
                    i--;
                }
            } else bl[i] = len;
        }
        this.bd.build(bl, 0);
        const lengths = this.lengths, size = NC + this.dc + LDC + RC;
        for (let i = 0; i < size;) {
            const r = huff(this.bd, this.peek16());
            this.skip(r >>> 16);
            const num = r & 0xFFFF;
            if (num < 16) {
                lengths[i++] = num;
            } else if (num < 18) {
                const n = num === 16 ? this.bits(3) + 3 : this.bits(7) + 11;
                if (i === 0) throw new Rar5Error("bad RAR table");
                for (let k = 0; k < n && i < size; k++, i++) lengths[i] = lengths[i - 1];
            } else {
                const n = num === 18 ? this.bits(3) + 3 : this.bits(7) + 11;
                for (let k = 0; k < n && i < size; k++) lengths[i++] = 0;
            }
        }
        this.buildTables();
        this.tablesRead = true;
    }

    buildTables() {
        const l = this.lengths;
        this.ld.build(l, 0);
        this.dd.build(l, NC);
        this.ldd.build(l, NC + this.dc);
        this.rd.build(l, NC + this.dc + LDC);
    }

    filterData() {
        const n = this.bits(2) + 1;
        let v = 0;
        for (let i = 0; i < n; i++) v += this.bits(8) * 2 ** (8 * i);
        return v;
    }

    readFilter(fileEnd, fileStart) {
        const start = this.filterData();
        let len = this.filterData();
        if (len > MAX_FILTER_BLOCK) len = 0;
        const type = this.bits(3);
        const channels = type === FILTER_DELTA ? this.bits(5) + 1 : 0;
        const at = this.total + start;
        len = Math.max(0, Math.min(len, fileEnd - at));
        if (this.collectFilters && len > 0 && type <= FILTER_ARM) this.filters.push({ start: at, len, type, channels, fileOfs: at - fileStart });
    }

    atBlockEnd() {
        const last = this.blockEnd - 1;
        return this.ip >= last && (this.ip > last || this.bit >= this.blockBits);
    }

    /**
     * Decode until total >= limit (a match may run a little past it). Returns early with starved = true when the
     * input window runs out before the current file's packed data does: setInput from ip and call again.
     */
    decodeTo(limit) {
        limit = Math.min(limit, this.size);
        this.starved = false;
        while (this.total < limit) {
            const f = this.files[this.fi];
            if (!f) throw new Rar5Error("RAR data ended early");
            if (!this.fileReady) {
                this.ip = Math.max(this.ip, f.packStart);
                if (!this.haveInputAt(f.packStart, HEADER_BYTES)) { this.starved = true; return; }
                this.resetFile(this.fi === 0);
                continue;
            }
            const fileEnd = f.outStart + f.size;
            if (this.total >= fileEnd) {
                if (this.total > fileEnd) throw new Rar5Error("RAR match runs past the end of a file");
                this.fi++;
                this.fileReady = false;
                continue;
            }
            if (this.atBlockEnd()) {
                if (this.lastBlock) throw new Rar5Error("RAR file data ended early");
                if (!this.haveInput(HEADER_BYTES)) { this.starved = true; return; }
                this.readBlockHeader();
                continue;
            }
            this.symbols(Math.min(limit, fileEnd), fileEnd, f);
            if (this.starved) return;
        }
    }

    haveInputAt(at, n) {
        if (at < this.inBase) return false;
        const f = this.files[this.fi];
        return this.inEnd - at >= n || this.inEnd >= f.packStart + f.csize;
    }

    symbols(limit, fileEnd, f) {
        const ring = this.ring, rs = this.rs, input = this.input, inBase = this.inBase;
        const tb = this.trackBelow;
        const ld = this.ld, dd = this.dd, ldd = this.ldd, rd = this.rd;
        const ldLim = ld.decodeLen[QUICK], ldQN = ld.quickNum, ldQL = ld.quickLen;
        const fileInEnd = f.packStart + f.csize - inBase;
        const covers = this.inEnd >= f.packStart + f.csize;
        const starveAt = covers ? Infinity : this.inEnd - inBase - SYMBOL_BYTES;
        const bLast = this.blockEnd - 1 - inBase, bBits = this.blockBits;
        let ib = this.ip - inBase, bit = this.bit;
        let total = this.total, dp = this.dp;
        let od0 = this.od0, od1 = this.od1, od2 = this.od2, od3 = this.od3, lastLength = this.lastLength;
        let bf = 0, r = 0, length = 0, dist = 0;
        while (total < limit) {
            if (ib >= bLast && (ib > bLast || bit >= bBits)) break;
            if (ib > starveAt) { this.starved = true; break; }
            if (ib > fileInEnd) throw new Rar5Error("RAR block runs past the file's packed data");
            bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFE;
            let sym;
            if (bf < ldLim) {
                const c = bf >>> (16 - QUICK);
                sym = ldQN[c];
                bit += ldQL[c];
            } else {
                r = huff(ld, bf);
                sym = r & 0xFFFF;
                bit += r >>> 16;
            }
            ib += bit >>> 3; bit &= 7;
            if (sym < 256) {
                ring[dp] = sym;
                if (++dp === rs) dp = 0;
                total++;
                continue;
            }
            if (sym >= 262) {
                const s = sym - 262;
                if (s < 8) length = s + 2;
                else {
                    const lb = (s >>> 2) - 1;
                    length = 2 + ((4 | (s & 3)) << lb);
                    bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                    length += bf >>> (16 - lb);
                    bit += lb; ib += bit >>> 3; bit &= 7;
                }
                bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                r = huff(dd, bf);
                bit += r >>> 16; ib += bit >>> 3; bit &= 7;
                const ds = r & 0xFFFF;
                let dbits = 0;
                if (ds < 4) dist = 1 + ds;
                else {
                    dbits = (ds >>> 1) - 1;
                    dist = 1 + (2 | (ds & 1)) * 2 ** dbits;
                }
                if (dbits > 0) {
                    if (dbits >= 4) {
                        if (dbits > 4) {
                            let n = dbits - 4, v = 0;
                            if (n > 16) {
                                bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                                bit += 16; ib += bit >>> 3; bit &= 7;
                                n -= 16;
                                v = bf * 2 ** n;
                                if (n > 16) {
                                    bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                                    bit += 16; ib += bit >>> 3; bit &= 7;
                                    n -= 16;
                                    v += bf * 2 ** n;
                                }
                            }
                            bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                            v += bf >>> (16 - n);
                            bit += n; ib += bit >>> 3; bit &= 7;
                            dist += v * 16;
                        }
                        bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                        r = huff(ldd, bf);
                        bit += r >>> 16; ib += bit >>> 3; bit &= 7;
                        dist += r & 0xFFFF;
                    } else {
                        bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                        dist += bf >>> (16 - dbits);
                        bit += dbits; ib += bit >>> 3; bit &= 7;
                    }
                }
                if (dist > 0x100) {
                    length++;
                    if (dist > 0x2000) {
                        length++;
                        if (dist > 0x40000) length++;
                    }
                }
                od3 = od2; od2 = od1; od1 = od0; od0 = dist;
                lastLength = length;
            } else if (sym === 256) {
                this.ip = ib + inBase; this.bit = bit; this.total = total;
                this.readFilter(fileEnd, f.outStart);
                ib = this.ip - inBase; bit = this.bit;
                continue;
            } else if (sym === 257) {
                if (lastLength === 0) continue;
                length = lastLength;
                dist = od0;
            } else {
                const k = sym - 258;
                if (k === 0) dist = od0;
                else if (k === 1) { dist = od1; od1 = od0; }
                else if (k === 2) { dist = od2; od2 = od1; od1 = od0; }
                else { dist = od3; od3 = od2; od2 = od1; od1 = od0; }
                od0 = dist;
                bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                r = huff(rd, bf);
                bit += r >>> 16; ib += bit >>> 3; bit &= 7;
                const s = r & 0xFFFF;
                if (s < 8) length = s + 2;
                else {
                    const lb = (s >>> 2) - 1;
                    length = 2 + ((4 | (s & 3)) << lb);
                    bf = (((input[ib] << 16) | (input[ib + 1] << 8) | input[ib + 2]) >>> (8 - bit)) & 0xFFFF;
                    length += bf >>> (16 - lb);
                    bit += lb; ib += bit >>> 3; bit &= 7;
                }
                lastLength = length;
            }
            // Copy `length` bytes from `dist` back
            if (dist > total || dist > rs) throw new Rar5Error("RAR distance before the dictionary start");
            if (total + length > fileEnd) throw new Rar5Error("RAR match runs past the end of a file");
            const srcAbs = total - dist;
            if (srcAbs < tb) this.noteRead(srcAbs, length);
            let si = dp - dist;
            if (si < 0) si += rs;
            if (si + length <= rs && dp + length <= rs) {
                if (dist >= length) ring.copyWithin(dp, si, si + length);
                else for (let i = 0; i < length; i++) ring[dp + i] = ring[si + i];
                dp += length;
                if (dp === rs) dp = 0;
            } else {
                for (let i = 0; i < length; i++) {
                    ring[dp] = ring[si];
                    if (++dp === rs) dp = 0;
                    if (++si === rs) si = 0;
                }
            }
            total += length;
        }
        this.ip = ib + inBase; this.bit = bit;
        this.total = total; this.dp = dp;
        this.od0 = od0; this.od1 = od1; this.od2 = od2; this.od3 = od3; this.lastLength = lastLength;
    }

    // End of a known filter block that the current position is strictly inside, else 0
    insideFilter() {
        const fl = this.filters, t = this.total;
        for (let k = 0; k < fl.length; k++) {
            const f = fl[k];
            if (f.start < t && f.start + f.len > t) return f.start + f.len;
        }
        return 0;
    }

    // Forgets filters that end at or before output offset `at`
    dropFilters(at) {
        if (this.filters.length && this.filters[0].start + this.filters[0].len <= at) this.filters = this.filters.filter((f) => f.start + f.len > at);
    }

    // Output bytes [from, to) still in the ring (unfiltered)
    copyOut(from, to, out = new Uint8Array(to - from), at = 0) {
        if (from > to || to > this.total || this.total - from > this.rs) throw new Rar5Error("output no longer in the dictionary");
        let n = to - from;
        let ri = (this.dp - (this.total - from)) % this.rs;
        if (ri < 0) ri += this.rs;
        while (n > 0) {
            const k = Math.min(n, this.rs - ri);
            out.set(this.ring.subarray(ri, ri + k), at);
            at += k;
            n -= k;
            ri = 0;
        }
        return out;
    }

    // Decoder state at the current position (a symbol boundary), without the dictionary; filters that end after it go along
    exportState() {
        const tl = NC + this.dc + LDC + RC;
        const pending = this.filters.filter((f) => f.start + f.len > this.total);
        const fofs = STATE_HEADER + (this.tablesRead ? tl : 0);
        const out = new Uint8Array(fofs + pending.length * FILTER_REC);
        const v = new DataView(out.buffer);
        v.setUint32(56, pending.length, true);
        pending.forEach((f, i) => {
            const o = fofs + i * FILTER_REC;
            v.setFloat64(o, f.start, true);
            v.setUint32(o + 8, f.len, true);
            out[o + 12] = f.type;
            out[o + 13] = f.channels;
            v.setFloat64(o + 14, f.fileOfs, true);
        });
        out[0] = 1;
        out[1] = KIND_RAR5;
        out[2] = (this.fileReady ? 1 : 0) | (this.inBlock ? 2 : 0) | (this.lastBlock ? 4 : 0) | (this.tablesRead ? 8 : 0);
        out[3] = this.bit;
        out[4] = this.blockBits;
        out[5] = this.version;
        v.setUint32(8, this.fi, true);
        v.setUint32(12, this.lastLength, true);
        v.setFloat64(16, this.blockEnd, true);
        v.setFloat64(24, this.od0, true); v.setFloat64(32, this.od1, true); v.setFloat64(40, this.od2, true); v.setFloat64(48, this.od3, true);
        if (this.tablesRead) out.set(this.lengths.subarray(0, tl), STATE_HEADER);
        return out;
    }

    /**
     * Restart at a checkpoint: state from exportState, output offset `out`, packed input offset `ip`. history =
     * [[outputOffset, bytes], …] are the dictionary bytes the following output reads; the rest of the ring is zero.
     */
    importState(blob, out, ip, history = []) {
        const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
        if (blob.length < STATE_HEADER || blob[0] !== 1 || blob[1] !== KIND_RAR5 || blob[5] !== this.version) throw new Rar5Error("bad RAR checkpoint");
        const flags = blob[2];
        this.fileReady = !!(flags & 1);
        this.inBlock = !!(flags & 2);
        this.lastBlock = !!(flags & 4);
        this.tablesRead = !!(flags & 8);
        this.bit = blob[3] & 7;
        this.blockBits = blob[4];
        this.fi = v.getUint32(8, true);
        this.lastLength = v.getUint32(12, true);
        this.blockEnd = v.getFloat64(16, true);
        this.od0 = v.getFloat64(24, true); this.od1 = v.getFloat64(32, true); this.od2 = v.getFloat64(40, true); this.od3 = v.getFloat64(48, true);
        if (this.fi > this.files.length) throw new Rar5Error("bad RAR checkpoint");
        const tl = this.tablesRead ? NC + this.dc + LDC + RC : 0;
        if (this.tablesRead) {
            if (blob.length < STATE_HEADER + tl) throw new Rar5Error("bad RAR checkpoint");
            this.lengths.set(blob.subarray(STATE_HEADER, STATE_HEADER + tl));
            this.buildTables();
        }
        const nf = v.getUint32(56, true), fofs = STATE_HEADER + tl;
        if (blob.length < fofs + nf * FILTER_REC) throw new Rar5Error("bad RAR checkpoint");
        this.filters = [];
        for (let i = 0; i < nf; i++) {
            const o = fofs + i * FILTER_REC;
            this.filters.push({ start: v.getFloat64(o, true), len: v.getUint32(o + 8, true), type: blob[o + 12], channels: blob[o + 13], fileOfs: v.getFloat64(o + 14, true) });
        }
        this.total = out;
        this.dp = out % this.rs;
        this.ip = ip;
        this.starved = false;
        this.ring.fill(0);
        this.addHistory(history);
    }

    // Writes output bytes src[off … off+len) that belong at output offset `at`; the part outside the ring window is skipped
    putHistory(at, src, off, len) {
        const lo = this.total - this.rs;
        if (at < lo) { off += lo - at; len -= lo - at; at = lo; }
        if (at + len > this.total) len = this.total - at;
        if (len <= 0) return;
        let ri = at % this.rs;
        while (len > 0) {
            const k = Math.min(len, this.rs - ri);
            this.ring.set(src.subarray(off, off + k), ri);
            off += k;
            len -= k;
            ri = 0;
        }
    }

    // Writes known output bytes [[outputOffset, bytes], …] (all within the last ring's worth of output) into the ring
    addHistory(history) {
        const out = this.total;
        for (const [at, bytes] of history) {
            if (at < out - this.rs || at + bytes.length > out) throw new Rar5Error("checkpoint history outside the dictionary");
            this.putHistory(at, bytes, 0, bytes.length);
        }
    }
}

function applyOne(f, d) {
    const n = d.length;
    if (f.type === FILTER_E8 || f.type === FILTER_E8E9) {
        const cmp2 = f.type === FILTER_E8E9 ? 0xE9 : 0xE8;
        const fileOfs = f.fileOfs % 0x1000000;
        for (let cur = 0; cur + 4 < n;) {
            const b = d[cur++];
            if (b === 0xE8 || b === cmp2) {
                const offset = (cur + fileOfs) % 0x1000000;
                const a = d[cur] | (d[cur + 1] << 8) | (d[cur + 2] << 16) | (d[cur + 3] << 24);
                let w = 0, put = false;
                if (a < 0) {
                    if (((a + offset) | 0) >= 0) { w = a + 0x1000000; put = true; }
                } else if (a < 0x1000000) {
                    w = a - offset; put = true;
                }
                if (put) { d[cur] = w; d[cur + 1] = w >>> 8; d[cur + 2] = w >>> 16; d[cur + 3] = w >>> 24; }
                cur += 4;
            }
        }
    } else if (f.type === FILTER_ARM) {
        const base = f.fileOfs % 4294967296;
        for (let cur = 0; cur + 3 < n; cur += 4) {
            if (d[cur + 3] === 0xEB) {
                const off = (d[cur] | (d[cur + 1] << 8) | (d[cur + 2] << 16)) - (((base + cur) % 4294967296) >>> 2);
                d[cur] = off; d[cur + 1] = off >>> 8; d[cur + 2] = off >>> 16;
            }
        }
    } else if (f.type === FILTER_DELTA) {
        const src = d.slice();
        let sp = 0;
        for (let c = 0; c < f.channels; c++) {
            let prev = 0;
            for (let dp = c; dp < n; dp += f.channels) {
                prev = (prev - src[sp++]) & 0xFF;
                d[dp] = prev;
            }
        }
    }
}

/**
 * Applies, in place, every filter that lies wholly inside buf (output offsets [bufStart, bufStart + buf.length)).
 * filters = [{ start, len, type, channels, fileOfs }] sorted by start; one starting inside the previous is skipped.
 */
export function applyFilters(buf, bufStart, filters, from = 0) {
    const bufEnd = bufStart + buf.length;
    let lastEnd = -1;
    for (let k = from; k < filters.length; k++) {
        const f = filters[k];
        if (f.start >= bufEnd) break;
        if (f.start < lastEnd) continue;
        lastEnd = f.start + f.len;
        if (f.start < bufStart || f.start + f.len > bufEnd) continue;
        applyOne(f, buf.subarray(f.start - bufStart, f.start + f.len - bufStart));
    }
}

// First filter index whose block ends after output offset `at` (filters sorted by start)
export function firstFilterAfter(filters, at) {
    let lo = 0, hi = filters.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (filters[mid].start + filters[mid].len > at) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

/**
 * Sequential filtered output of a decoder that collects its own filters: pull() returns the next finished bytes
 * (Uint8Array, maybe empty). Output stops at the start of a filter block until the whole block is decoded.
 */
export class Rar5Output {
    constructor(dec) {
        this.dec = dec;
        this.produced = 0;
        this.fk = 0;
    }
    pull() {
        const dec = this.dec, fl = dec.filters;
        while (this.fk < fl.length && fl[this.fk].start + fl[this.fk].len <= this.produced) this.fk++;
        let ready = dec.total;
        for (let k = this.fk; k < fl.length && fl[k].start < ready; k++) {
            if (fl[k].start + fl[k].len > dec.total) { ready = Math.max(this.produced, fl[k].start); break; }
        }
        if (ready <= this.produced) return new Uint8Array(0);
        const out = dec.copyOut(this.produced, ready);
        applyFilters(out, this.produced, fl, this.fk);
        this.produced = ready;
        return out;
    }
}

/**
 * Whole decode of one file or solid group from its concatenated packed data. Returns the filtered output.
 */
export function decodeRar5(files, packed, dictSize, opts = {}) {
    const dec = new Rar5Stream(files, dictSize, { ...opts, extra: 0 });
    dec.rs = Math.max(1, dec.size);
    dec.ring = new Uint8Array(dec.rs);
    dec.setInput(packed, 0);
    dec.decodeTo(dec.size);
    if (dec.starved || dec.total !== dec.size) throw new Rar5Error("RAR data ended early");
    const out = dec.copyOut(0, dec.size);
    applyFilters(out, 0, dec.filters);
    return out;
}

export { Rar5Stream };
