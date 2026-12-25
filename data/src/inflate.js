// Synchronous raw Deflate decoder (RFC 1951) for zip members, used where a core reads synchronously.
// Canonical Huffman decoding with a fast lookup table for short codes. Can start at a seek index restart point
// (a block boundary: bit offset + the 32 KiB of output before it) and stop after any number of output bytes.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
    4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const MAX_BITS = 15;
const FAST = 9;
const WINDOW = 32768;

function huffman(lengths) {
    const count = new Uint16Array(MAX_BITS + 1);
    const symbol = new Uint16Array(lengths.length);
    for (const len of lengths) count[len]++;
    count[0] = 0;
    const offs = new Uint16Array(MAX_BITS + 2);
    for (let len = 1; len <= MAX_BITS; len++) offs[len + 1] = offs[len] + count[len];
    for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbol[offs[lengths[s]]++] = s;
    // fast[bits] = symbol << 4 | length for codes up to FAST bits (bits as read, LSB first); 0 = walk the tree
    const fast = new Int32Array(1 << FAST);
    let code = 0, index = 0;
    for (let len = 1; len <= FAST; len++) {
        for (let k = 0; k < count[len]; k++, code++, index++) {
            let rev = 0;
            for (let b = 0; b < len; b++) rev |= ((code >> b) & 1) << (len - 1 - b);
            for (let r = rev; r < 1 << FAST; r += 1 << len) fast[r] = (symbol[index] << 4) | len;
        }
        code <<= 1;
    }
    return { count, symbol, fast };
}

let fixedLit = null, fixedDist = null;
function fixedTables() {
    if (!fixedLit) {
        const l = new Uint8Array(288);
        l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
        fixedLit = huffman(l);
        fixedDist = huffman(new Uint8Array(30).fill(5));
    }
}

class InflateError extends Error {}

/**
 * Inflate raw Deflate data into a new Uint8Array of outSize bytes.
 * opts.startBit: bit offset in src of a block header to start at (default 0).
 * opts.window: the output bytes just before that point (oldest first, up to 32 KiB) for back references.
 * opts.partial: stop as soon as outSize bytes are out (the rest of the stream is not read or checked).
 * Without partial the stream must end exactly at outSize bytes (a zip member's uncompressed size).
 */
function inflateRaw(src, outSize, opts = {}) {
    const win = opts.window || null;
    const base = win ? Math.min(win.length, WINDOW) : 0;
    const buf = new Uint8Array(base + outSize);
    if (base) buf.set(win.subarray(win.length - base), 0);
    const end = base + outSize;
    const partial = !!opts.partial;
    const startBit = opts.startBit || 0;
    let inPos = startBit >>> 3, bitBuf = 0, bitCnt = 0, outPos = base, pad = 0;
    if (startBit & 7) {
        if (inPos >= src.length) throw new InflateError("deflate data ends early");
        bitBuf = src[inPos++] >>> (startBit & 7);
        bitCnt = 8 - (startBit & 7);
    }
    // Reads past the end of src give zero bytes so a lookahead near the end works; using them is an error
    const need = (n) => {
        while (bitCnt < n) {
            if (inPos < src.length) bitBuf |= src[inPos++] << bitCnt;
            else pad++;
            bitCnt += 8;
        }
    };
    const used = () => {
        if (pad > 0 && pad * 8 > bitCnt) throw new InflateError("deflate data ends early");
    };
    const bits = (n) => {
        need(n);
        const v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        used();
        return v;
    };
    const decode = (h) => {
        need(MAX_BITS);
        const e = h.fast[bitBuf & ((1 << FAST) - 1)];
        if (e) {
            const len = e & 15;
            bitBuf >>>= len;
            bitCnt -= len;
            used();
            return e >> 4;
        }
        let code = 0, first = 0, index = 0;
        for (let len = 1; len <= MAX_BITS; len++) {
            code |= (bitBuf >>> (len - 1)) & 1;
            const count = h.count[len];
            if (code - count < first) {
                bitBuf >>>= len;
                bitCnt -= len;
                used();
                return h.symbol[index + (code - first)];
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        throw new InflateError("bad Huffman code");
    };
    const longer = () => new InflateError("deflate data longer than expected");
    // Returns true when partial output is complete
    const codes = (lit, dist) => {
        for (;;) {
            if (partial && outPos >= end) return true;
            let sym = decode(lit);
            if (sym < 256) {
                if (outPos >= end) throw longer();
                buf[outPos++] = sym;
            } else if (sym === 256) {
                return false;
            } else {
                sym -= 257;
                if (sym >= 29) throw new InflateError("bad length code");
                let len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
                const ds = decode(dist);
                if (ds >= 30) throw new InflateError("bad distance code");
                const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
                if (d > outPos) throw new InflateError("distance too far back");
                if (outPos + len > end) {
                    if (!partial) throw longer();
                    len = end - outPos;
                }
                for (let i = 0; i < len; i++, outPos++) buf[outPos] = buf[outPos - d];
            }
        }
    };
    let last = 0;
    do {
        if (partial && outPos >= end) break;
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitBuf >>>= bitCnt & 7;
            bitCnt -= bitCnt & 7;
            const len = bits(16);
            const nlen = bits(16);
            if (len !== (~nlen & 0xffff)) throw new InflateError("bad stored block length");
            let left = len;
            // Whole bytes still in the bit buffer come first
            while (left && bitCnt >= 8) {
                if (outPos >= end) {
                    if (partial) break;
                    throw longer();
                }
                buf[outPos++] = bits(8);
                left--;
            }
            if (partial) left = Math.min(left, end - outPos);
            if (inPos + left > src.length) throw new InflateError("deflate data ends early");
            if (outPos + left > end) throw longer();
            buf.set(src.subarray(inPos, inPos + left), outPos);
            inPos += left;
            outPos += left;
        } else if (type === 1) {
            fixedTables();
            if (codes(fixedLit, fixedDist)) break;
        } else if (type === 2) {
            const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
            if (nlen > 286 || ndist > 30) throw new InflateError("bad dynamic block counts");
            const cl = new Uint8Array(19);
            for (let i = 0; i < ncode; i++) cl[CL_ORDER[i]] = bits(3);
            const clh = huffman(cl);
            const lengths = new Uint8Array(nlen + ndist);
            for (let i = 0; i < nlen + ndist;) {
                const sym = decode(clh);
                if (sym < 16) {
                    lengths[i++] = sym;
                    continue;
                }
                let rep = 0, val = 0;
                if (sym === 16) {
                    if (i === 0) throw new InflateError("repeat with no previous length");
                    val = lengths[i - 1];
                    rep = 3 + bits(2);
                } else if (sym === 17) {
                    rep = 3 + bits(3);
                } else {
                    rep = 11 + bits(7);
                }
                if (i + rep > nlen + ndist) throw new InflateError("too many code lengths");
                lengths.fill(val, i, i + rep);
                i += rep;
            }
            if (!lengths[256]) throw new InflateError("no end-of-block code");
            if (codes(huffman(lengths.subarray(0, nlen)), huffman(lengths.subarray(nlen)))) break;
        } else {
            throw new InflateError("bad block type");
        }
    } while (!last);
    if (outPos !== end) throw new InflateError("deflate data shorter than expected");
    return base ? buf.subarray(base) : buf;
}

let crcTable = null;
function crc32(data, prev = 0) {
    if (!crcTable) {
        crcTable = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c;
        }
    }
    let crc = ~prev;
    for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 255] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
}

export { inflateRaw, crc32, InflateError, WINDOW };
