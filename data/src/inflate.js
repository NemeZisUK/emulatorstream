// Synchronous raw Deflate decoder (RFC 1951) for small zip members, e.g. one floppy image.
// Canonical Huffman decoding in the style of zlib's puff.c. Used where a core reads synchronously.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
    4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const MAX_BITS = 15;

function huffman(lengths) {
    const count = new Uint16Array(MAX_BITS + 1);
    const symbol = new Uint16Array(lengths.length);
    for (const len of lengths) count[len]++;
    count[0] = 0;
    const offs = new Uint16Array(MAX_BITS + 1);
    for (let len = 1; len < MAX_BITS; len++) offs[len + 1] = offs[len] + count[len];
    for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbol[offs[lengths[s]]++] = s;
    return { count, symbol };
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
 * Inflate raw Deflate data. outSize = expected size (zip member's uncompressed size); the result must fill it exactly.
 */
function inflateRaw(src, outSize) {
    const out = new Uint8Array(outSize);
    let inPos = 0, bitBuf = 0, bitCnt = 0, outPos = 0;
    const bits = (need) => {
        while (bitCnt < need) {
            if (inPos >= src.length) throw new InflateError("deflate data ends early");
            bitBuf |= src[inPos++] << bitCnt;
            bitCnt += 8;
        }
        const v = bitBuf & ((1 << need) - 1);
        bitBuf >>>= need;
        bitCnt -= need;
        return v;
    };
    const decode = (h) => {
        let code = 0, first = 0, index = 0;
        for (let len = 1; len <= MAX_BITS; len++) {
            code |= bits(1);
            const count = h.count[len];
            if (code - count < first) return h.symbol[index + (code - first)];
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        throw new InflateError("bad Huffman code");
    };
    const codes = (lit, dist) => {
        for (;;) {
            let sym = decode(lit);
            if (sym < 256) {
                if (outPos >= outSize) throw new InflateError("deflate data longer than expected");
                out[outPos++] = sym;
            } else if (sym === 256) {
                return;
            } else {
                sym -= 257;
                if (sym >= 29) throw new InflateError("bad length code");
                const len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
                const ds = decode(dist);
                if (ds >= 30) throw new InflateError("bad distance code");
                const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
                if (d > outPos) throw new InflateError("distance too far back");
                if (outPos + len > outSize) throw new InflateError("deflate data longer than expected");
                for (let i = 0; i < len; i++, outPos++) out[outPos] = out[outPos - d];
            }
        }
    };
    let last = 0;
    do {
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitBuf = 0;
            bitCnt = 0;
            if (inPos + 4 > src.length) throw new InflateError("deflate data ends early");
            const len = src[inPos] | (src[inPos + 1] << 8);
            const nlen = src[inPos + 2] | (src[inPos + 3] << 8);
            inPos += 4;
            if (len !== (~nlen & 0xffff)) throw new InflateError("bad stored block length");
            if (inPos + len > src.length) throw new InflateError("deflate data ends early");
            if (outPos + len > outSize) throw new InflateError("deflate data longer than expected");
            out.set(src.subarray(inPos, inPos + len), outPos);
            inPos += len;
            outPos += len;
        } else if (type === 1) {
            fixedTables();
            codes(fixedLit, fixedDist);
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
            codes(huffman(lengths.subarray(0, nlen)), huffman(lengths.subarray(nlen)));
        } else {
            throw new InflateError("bad block type");
        }
    } while (!last);
    if (outPos !== outSize) throw new InflateError("deflate data shorter than expected");
    return out;
}

let crcTable = null;
function crc32(data) {
    if (!crcTable) {
        crcTable = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c;
        }
    }
    let crc = -1;
    for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 255] ^ (crc >>> 8);
    return (crc ^ -1) >>> 0;
}

export { inflateRaw, crc32, InflateError };
