// LZMA and LZMA2 decoders (7z headers and members). Output goes into one flat buffer that is also the dictionary.

const TOP = 16777216;
const STATES = 12;
const POS_STATES_MAX = 16;
const LEN_LOW = 8, LEN_MID = 8, LEN_HIGH = 256;
const END_POS_MODEL = 14;
const FULL_DISTANCES = 128;
const ALIGN_BITS = 4;

class LzmaError extends Error {
    constructor(message) {
        super(message);
        this.name = "LzmaError";
    }
}

function lenCoder() {
    return { choice: new Uint16Array(2), low: new Uint16Array(POS_STATES_MAX * LEN_LOW), mid: new Uint16Array(POS_STATES_MAX * LEN_MID), high: new Uint16Array(LEN_HIGH) };
}

class LzmaDecoder {
    /**
     * @param {Uint8Array} out Output buffer (its full length is decoded unless an end marker comes first)
     */
    constructor(out) {
        this.out = out;
        this.outPos = 0;
        this.dictStart = 0;
        this.isMatch = new Uint16Array(STATES * POS_STATES_MAX);
        this.isRep = new Uint16Array(STATES);
        this.isRepG0 = new Uint16Array(STATES);
        this.isRepG1 = new Uint16Array(STATES);
        this.isRepG2 = new Uint16Array(STATES);
        this.isRep0Long = new Uint16Array(STATES * POS_STATES_MAX);
        this.posSlot = new Uint16Array(4 * 64);
        this.posSpecial = new Uint16Array(FULL_DISTANCES - END_POS_MODEL);
        this.align = new Uint16Array(1 << ALIGN_BITS);
        this.lenDec = lenCoder();
        this.repLenDec = lenCoder();
        this.literal = null;
        this.lc = 0; this.lp = 0; this.pb = 0;
    }

    setProps(propsByte) {
        if (propsByte >= 9 * 5 * 5) throw new LzmaError("bad LZMA properties");
        this.lc = propsByte % 9;
        const d = Math.floor(propsByte / 9);
        this.lp = d % 5;
        this.pb = Math.floor(d / 5);
        const n = 0x300 << (this.lc + this.lp);
        if (!this.literal || this.literal.length !== n) this.literal = new Uint16Array(n);
    }

    resetState() {
        for (const a of [this.isMatch, this.isRep, this.isRepG0, this.isRepG1, this.isRepG2, this.isRep0Long, this.posSlot, this.posSpecial, this.align, this.literal,
            this.lenDec.choice, this.lenDec.low, this.lenDec.mid, this.lenDec.high, this.repLenDec.choice, this.repLenDec.low, this.repLenDec.mid, this.repLenDec.high]) a.fill(1024);
        this.state = 0;
        this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
    }

    resetDict() {
        this.dictStart = this.outPos;
    }

    // Range coder over input[pos … end)
    initCoder(input, pos, end) {
        if (end - pos < 5 || input[pos] !== 0) throw new LzmaError("bad LZMA stream start");
        this.input = input;
        this.inEnd = end;
        this.range = 0xFFFFFFFF;
        this.code = ((input[pos + 1] << 24) >>> 0) + (input[pos + 2] << 16) + (input[pos + 3] << 8) + input[pos + 4];
        this.inPos = pos + 5;
        if (this.code === this.range) throw new LzmaError("bad LZMA stream start");
    }

    nextByte() {
        if (this.inPos >= this.inEnd) throw new LzmaError("LZMA input ended early");
        return this.input[this.inPos++];
    }

    bit(probs, i) {
        const p = probs[i];
        const bound = (this.range >>> 11) * p;
        let b;
        if (this.code < bound) {
            this.range = bound;
            probs[i] = p + ((2048 - p) >>> 5);
            b = 0;
        } else {
            this.range -= bound;
            this.code -= bound;
            probs[i] = p - (p >>> 5);
            b = 1;
        }
        if (this.range < TOP) {
            this.range = this.range * 256;
            this.code = this.code * 256 + this.nextByte();
        }
        return b;
    }

    direct(count) {
        let res = 0;
        for (let i = 0; i < count; i++) {
            this.range = this.range >>> 1;
            let b = 0;
            if (this.code >= this.range) {
                this.code -= this.range;
                b = 1;
            }
            res = res * 2 + b;
            if (this.range < TOP) {
                this.range = this.range * 256;
                this.code = this.code * 256 + this.nextByte();
            }
        }
        return res;
    }

    tree(probs, base, bits) {
        let m = 1;
        for (let i = 0; i < bits; i++) m = (m << 1) | this.bit(probs, base + m);
        return m - (1 << bits);
    }

    reverseTree(probs, base, bits) {
        let m = 1, res = 0;
        for (let i = 0; i < bits; i++) {
            const b = this.bit(probs, base + m);
            m = (m << 1) | b;
            res |= b << i;
        }
        return res;
    }

    length(c, posState) {
        if (!this.bit(c.choice, 0)) return this.tree(c.low, posState * LEN_LOW, 3);
        if (!this.bit(c.choice, 1)) return 8 + this.tree(c.mid, posState * LEN_MID, 3);
        return 16 + this.tree(c.high, 0, 8);
    }

    distance(len) {
        const slot = this.tree(this.posSlot, (len < 3 ? len : 3) * 64, 6);
        if (slot < 4) return slot;
        const numDirect = (slot >>> 1) - 1;
        let dist = (2 | (slot & 1)) * 2 ** numDirect;
        if (slot < END_POS_MODEL) return dist + this.reverseTree(this.posSpecial, dist - slot - 1, numDirect);
        dist += this.direct(numDirect - ALIGN_BITS) * 16;
        return dist + this.reverseTree(this.align, 0, ALIGN_BITS);
    }

    /**
     * Decode until outPos reaches `limit` (or an end marker). Returns true when an end marker was read.
     * allowEnd = an end marker is legal here (LZMA alone; never inside LZMA2).
     */
    decode(limit, allowEnd) {
        const out = this.out;
        const pbMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1, lc = this.lc;
        while (this.outPos < limit) {
            const pos = this.outPos - this.dictStart;
            const posState = pos & pbMask;
            const st = this.state;
            if (!this.bit(this.isMatch, (st << 4) + posState)) {
                const prev = pos > 0 ? out[this.outPos - 1] : 0;
                const base = 0x300 * (((pos & lpMask) << lc) + (prev >>> (8 - lc)));
                let sym = 1;
                if (st >= 7) {
                    if (this.rep0 >= pos) throw new LzmaError("LZMA distance before the dictionary start");
                    let matchByte = out[this.outPos - this.rep0 - 1];
                    while (sym < 0x100) {
                        const mb = (matchByte >>> 7) & 1;
                        matchByte <<= 1;
                        const b = this.bit(this.literal, base + ((1 + mb) << 8) + sym);
                        sym = (sym << 1) | b;
                        if (mb !== b) break;
                    }
                }
                while (sym < 0x100) sym = (sym << 1) | this.bit(this.literal, base + sym);
                out[this.outPos++] = sym & 0xFF;
                this.state = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
                continue;
            }
            let len;
            if (!this.bit(this.isRep, st)) {
                this.rep3 = this.rep2; this.rep2 = this.rep1; this.rep1 = this.rep0;
                len = this.length(this.lenDec, posState);
                this.state = st < 7 ? 7 : 10;
                const dist = this.distance(len);
                if (dist === 0xFFFFFFFF) {
                    if (!allowEnd) throw new LzmaError("unexpected LZMA end marker");
                    return true;
                }
                this.rep0 = dist;
            } else {
                if (pos === 0) throw new LzmaError("LZMA repeat at the dictionary start");
                if (!this.bit(this.isRepG0, st)) {
                    if (!this.bit(this.isRep0Long, (st << 4) + posState)) {
                        this.state = st < 7 ? 9 : 11;
                        if (this.rep0 >= pos) throw new LzmaError("LZMA distance before the dictionary start");
                        out[this.outPos] = out[this.outPos - this.rep0 - 1];
                        this.outPos++;
                        continue;
                    }
                } else {
                    let dist;
                    if (!this.bit(this.isRepG1, st)) {
                        dist = this.rep1;
                    } else {
                        if (!this.bit(this.isRepG2, st)) {
                            dist = this.rep2;
                        } else {
                            dist = this.rep3;
                            this.rep3 = this.rep2;
                        }
                        this.rep2 = this.rep1;
                    }
                    this.rep1 = this.rep0;
                    this.rep0 = dist;
                }
                len = this.length(this.repLenDec, posState);
                this.state = st < 7 ? 8 : 11;
            }
            len += 2;
            if (this.rep0 >= pos) throw new LzmaError("LZMA distance before the dictionary start");
            if (this.outPos + len > limit) throw new LzmaError("LZMA match runs past the output size");
            let src = this.outPos - this.rep0 - 1;
            for (let i = 0; i < len; i++) out[this.outPos++] = out[src++];
        }
        return false;
    }
}

/**
 * Raw LZMA (7z coder 030101): props = 5 bytes (lc/lp/pb byte + dictionary size), unpacked size known.
 */
function decodeLzma(props, input, outSize) {
    if (!props || props.length < 5) throw new LzmaError("bad LZMA properties");
    const out = new Uint8Array(outSize);
    const d = new LzmaDecoder(out);
    d.setProps(props[0]);
    d.resetState();
    if (outSize === 0) return out;
    d.initCoder(input, 0, input.length);
    d.decode(outSize, true);
    if (d.outPos !== outSize) throw new LzmaError("LZMA stream ended early");
    return out;
}

/**
 * LZMA2 (7z coder 21): a sequence of chunks, each uncompressed or LZMA with an optional state/props/dictionary reset.
 */
function decodeLzma2(input, outSize) {
    const out = new Uint8Array(outSize);
    const d = new LzmaDecoder(out);
    let p = 0, needDict = true, needProps = true;
    for (;;) {
        if (p >= input.length) throw new LzmaError("LZMA2 input ended early");
        const c = input[p++];
        if (c === 0) break;
        if (c === 1 || c === 2) {
            if (c === 1) { d.resetDict(); needDict = false; } else if (needDict) throw new LzmaError("LZMA2 missing dictionary reset");
            const n = ((input[p] << 8) | input[p + 1]) + 1;
            p += 2;
            if (p + n > input.length || d.outPos + n > outSize) throw new LzmaError("LZMA2 chunk out of range");
            out.set(input.subarray(p, p + n), d.outPos);
            d.outPos += n;
            p += n;
            continue;
        }
        if (c < 0x80) throw new LzmaError("bad LZMA2 chunk");
        const unpacked = ((c & 0x1F) << 16) + (input[p] << 8) + input[p + 1] + 1;
        const packed = (input[p + 2] << 8) + input[p + 3] + 1;
        p += 4;
        const mode = (c >>> 5) & 3;
        if (mode === 3) { d.resetDict(); needDict = false; } else if (needDict) throw new LzmaError("LZMA2 missing dictionary reset");
        if (mode >= 2) {
            const pb = input[p++];
            if (pb >= 9 * 5 * 5 || Math.floor(pb / 9) % 5 + pb % 9 > 4) throw new LzmaError("bad LZMA2 properties");
            d.setProps(pb);
            needProps = false;
        } else if (needProps) {
            throw new LzmaError("LZMA2 missing properties");
        }
        if (mode >= 1) d.resetState();
        if (p + packed > input.length || d.outPos + unpacked > outSize) throw new LzmaError("LZMA2 chunk out of range");
        d.initCoder(input, p, p + packed);
        d.decode(d.outPos + unpacked, false);
        p += packed;
    }
    if (d.outPos !== outSize) throw new LzmaError("LZMA2 stream ended early");
    return out;
}

export { LzmaDecoder, LzmaError, decodeLzma, decodeLzma2 };
