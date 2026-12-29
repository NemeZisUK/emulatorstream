// Restartable LZMA / LZMA2 decoder over a ring dictionary: 7z folders read through a seek index v2 (docs/seek-index-v2.md)
import { LzmaError } from "./lzma.js";

const SIGN = -2147483648;
const STATES = 12;
const POS_STATES_MAX = 16;
const END_POS_MODEL = 14;
const FULL_DISTANCES = 128;
const ALIGN_BITS = 4;
const STATE_HEADER = 56;

export const KIND_LZMA = 1, KIND_LZMA2 = 2;

// LZMA2 dictionary size property byte → bytes
export function lzma2DictSize(p) {
    if (p > 40) throw new LzmaError("bad LZMA2 dictionary size");
    return p === 40 ? 0xFFFFFFFF : (2 | (p & 1)) * 2 ** (Math.floor(p / 2) + 11);
}

// Dictionary size of a 7z LZMA (5 props bytes) or LZMA2 (1 byte) coder
export function dictSizeOf(kind, props) {
    if (kind === KIND_LZMA2) return lzma2DictSize(props[0]);
    if (!props || props.length < 5) throw new LzmaError("bad LZMA properties");
    return (props[1] | (props[2] << 8) | (props[3] << 16) | (props[4] << 24)) >>> 0;
}

function lenCoder() {
    return { choice: new Uint16Array(2), low: new Uint16Array(POS_STATES_MAX * 8), mid: new Uint16Array(POS_STATES_MAX * 8), high: new Uint16Array(256) };
}

/**
 * Decodes one LZMA or LZMA2 stream of known unpacked size into a ring buffer. Positions (total, ip) are absolute in
 * the stream's output and packed input. Input comes in windows (setInput); output is copied out with copyOut.
 */
class LzmaStream {
    /**
     * kind = KIND_LZMA (props = 5 bytes) or KIND_LZMA2 (props = 1 byte), size = unpacked size.
     * opts.extra = ring bytes beyond the dictionary (the index builder reads history after decoding past it)
     */
    constructor(kind, props, size, opts = {}) {
        if (kind !== KIND_LZMA && kind !== KIND_LZMA2) throw new LzmaError("unknown LZMA kind");
        this.kind = kind;
        this.size = size;
        this.dictSize = Math.max(4096, dictSizeOf(kind, props));
        this.rs = Math.max(1, Math.min(size, this.dictSize + (opts.extra || 0)));
        this.ring = new Uint8Array(this.rs);
        this.dp = 0;
        this.total = 0;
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
        this.state = 0;
        this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
        this.range = 0; this.code = 0;
        this.coderReady = false;
        this.input = null; this.inBase = 0; this.inEnd = 0; this.ip = 0;
        // LZMA2 chunk state: 0 = between chunks, 1 = uncompressed chunk, 2 = LZMA chunk
        this.chunkType = 0;
        this.chunkLeft = 0;
        this.chunkInEnd = 0;
        this.needDict = true;
        this.needProps = true;
        this.ended = false;
        // Builder only: reads of output positions below trackBelow are pushed to track as (start, length) pairs
        this.trackBelow = -1;
        this.track = null;
        if (kind === KIND_LZMA) {
            this.setProps(props[0]);
            this.resetState();
            this.needDict = this.needProps = false;
        }
    }

    setProps(b) {
        if (b >= 9 * 5 * 5) throw new LzmaError("bad LZMA properties");
        this.lc = b % 9;
        const d = Math.floor(b / 9);
        this.lp = d % 5;
        this.pb = Math.floor(d / 5);
        const n = 0x300 << (this.lc + this.lp);
        if (!this.literal || this.literal.length !== n) this.literal = new Uint16Array(n);
    }

    probArrays() {
        const l = this.lenDec, r = this.repLenDec;
        return [this.isMatch, this.isRep, this.isRepG0, this.isRepG1, this.isRepG2, this.isRep0Long, this.posSlot, this.posSpecial, this.align,
            l.choice, l.low, l.mid, l.high, r.choice, r.low, r.mid, r.high, this.literal];
    }

    resetState() {
        for (const a of this.probArrays()) a.fill(1024);
        this.state = 0;
        this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
    }

    // Packed bytes from absolute input offset `base`
    setInput(bytes, base) {
        this.input = bytes;
        this.inBase = base;
        this.inEnd = base + bytes.length;
    }

    nextByte() {
        if (this.ip >= this.inEnd || this.ip < this.inBase) throw new LzmaError("LZMA input ended early");
        return this.input[this.ip++ - this.inBase];
    }

    initCoder() {
        if (this.nextByte() !== 0) throw new LzmaError("bad LZMA stream start");
        this.range = 0xFFFFFFFF;
        this.code = 0;
        for (let i = 0; i < 4; i++) this.code = this.code * 256 + this.nextByte();
        if (this.code === this.range) throw new LzmaError("bad LZMA stream start");
        this.coderReady = true;
    }

    noteRead(start, len) {
        const end = Math.min(start + len, this.trackBelow);
        if (end > start) this.track.push(start, end - start);
    }

    /**
     * LZMA symbols while total < limit; a match may run past limit but never past hardEnd.
     * Returns true when an end marker was read.
     */
    symbols(limit, hardEnd) {
        const ring = this.ring, rs = this.rs;
        const pbMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1, lc = this.lc, lcShift = 8 - lc;
        const tb = this.trackBelow;
        const input = this.input, inBase = this.inBase, inLen = this.inEnd - inBase;
        let ib = this.ip - inBase;
        if (ib < 0) throw new LzmaError("LZMA input ended early");
        const isMatch = this.isMatch, isRep = this.isRep, isRepG0 = this.isRepG0, isRepG1 = this.isRepG1, isRepG2 = this.isRepG2;
        const isRep0Long = this.isRep0Long, posSlot = this.posSlot, posSpecial = this.posSpecial, align = this.align, literal = this.literal;
        const ld = this.lenDec, rd = this.repLenDec;
        const dictStart = this.dictStart;
        // range/code stay int32; unsigned compares flip the sign bit
        let range = this.range | 0, code = this.code | 0;
        let total = this.total, dp = this.dp, state = this.state;
        let rep0 = this.rep0, rep1 = this.rep1, rep2 = this.rep2, rep3 = this.rep3;
        let ended = false;
        let p = 0, bound = 0, m = 0, k = 0;
        // Each "bit" below is the range decoder's probability bit, inlined; normalisation pulls the next input byte
        while (total < limit) {
            const pos = total - dictStart;
            const posState = pos & pbMask;
            const st = state;
            k = (st << 4) + posState;
            p = isMatch[k]; bound = Math.imul(range >>> 11, p);
            if ((code ^ SIGN) < (bound ^ SIGN)) {
                range = bound; isMatch[k] = p + ((2048 - p) >>> 5);
                if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                let prev = 0;
                if (pos > 0) {
                    prev = ring[dp === 0 ? rs - 1 : dp - 1];
                    if (total - 1 < tb) this.noteRead(total - 1, 1);
                }
                const base = 0x300 * (((pos & lpMask) << lc) + (prev >>> lcShift));
                let sym = 1;
                if (st >= 7) {
                    if (rep0 >= pos || rep0 >= rs) throw new LzmaError("LZMA distance before the dictionary start");
                    let si = dp - rep0 - 1;
                    if (si < 0) si += rs;
                    if (total - rep0 - 1 < tb) this.noteRead(total - rep0 - 1, 1);
                    let matchByte = ring[si];
                    while (sym < 0x100) {
                        const mb = (matchByte >>> 7) & 1;
                        matchByte <<= 1;
                        k = base + ((1 + mb) << 8) + sym;
                        p = literal[k]; bound = Math.imul(range >>> 11, p);
                        let b;
                        if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; literal[k] = p + ((2048 - p) >>> 5); b = 0; } else { range = (range - bound) | 0; code = (code - bound) | 0; literal[k] = p - (p >>> 5); b = 1; }
                        if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                        sym = (sym << 1) | b;
                        if (mb !== b) break;
                    }
                }
                while (sym < 0x100) {
                    k = base + sym;
                    p = literal[k]; bound = Math.imul(range >>> 11, p);
                    if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; literal[k] = p + ((2048 - p) >>> 5); sym <<= 1; } else { range = (range - bound) | 0; code = (code - bound) | 0; literal[k] = p - (p >>> 5); sym = (sym << 1) | 1; }
                    if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                }
                ring[dp] = sym & 0xFF;
                if (++dp === rs) dp = 0;
                total++;
                state = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
                continue;
            }
            range = (range - bound) | 0; code = (code - bound) | 0; isMatch[k] = p - (p >>> 5);
            if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
            let lc0 = null;
            let isMatchSym = false;
            p = isRep[st]; bound = Math.imul(range >>> 11, p);
            if ((code ^ SIGN) < (bound ^ SIGN)) {
                range = bound; isRep[st] = p + ((2048 - p) >>> 5);
                if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                rep3 = rep2; rep2 = rep1; rep1 = rep0;
                state = st < 7 ? 7 : 10;
                lc0 = ld;
                isMatchSym = true;
            } else {
                range = (range - bound) | 0; code = (code - bound) | 0; isRep[st] = p - (p >>> 5);
                if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                if (pos === 0) throw new LzmaError("LZMA repeat at the dictionary start");
                p = isRepG0[st]; bound = Math.imul(range >>> 11, p);
                if ((code ^ SIGN) < (bound ^ SIGN)) {
                    range = bound; isRepG0[st] = p + ((2048 - p) >>> 5);
                    if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                    k = (st << 4) + posState;
                    p = isRep0Long[k]; bound = Math.imul(range >>> 11, p);
                    if ((code ^ SIGN) < (bound ^ SIGN)) {
                        range = bound; isRep0Long[k] = p + ((2048 - p) >>> 5);
                        if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                        state = st < 7 ? 9 : 11;
                        if (rep0 >= pos || rep0 >= rs) throw new LzmaError("LZMA distance before the dictionary start");
                        if (total + 1 > hardEnd) throw new LzmaError("LZMA match runs past the output size");
                        let si = dp - rep0 - 1;
                        if (si < 0) si += rs;
                        if (total - rep0 - 1 < tb) this.noteRead(total - rep0 - 1, 1);
                        ring[dp] = ring[si];
                        if (++dp === rs) dp = 0;
                        total++;
                        continue;
                    }
                    range = (range - bound) | 0; code = (code - bound) | 0; isRep0Long[k] = p - (p >>> 5);
                    if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                } else {
                    range = (range - bound) | 0; code = (code - bound) | 0; isRepG0[st] = p - (p >>> 5);
                    if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                    let dist;
                    p = isRepG1[st]; bound = Math.imul(range >>> 11, p);
                    if ((code ^ SIGN) < (bound ^ SIGN)) {
                        range = bound; isRepG1[st] = p + ((2048 - p) >>> 5);
                        if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                        dist = rep1;
                    } else {
                        range = (range - bound) | 0; code = (code - bound) | 0; isRepG1[st] = p - (p >>> 5);
                        if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                        p = isRepG2[st]; bound = Math.imul(range >>> 11, p);
                        if ((code ^ SIGN) < (bound ^ SIGN)) {
                            range = bound; isRepG2[st] = p + ((2048 - p) >>> 5);
                            if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                            dist = rep2;
                        } else {
                            range = (range - bound) | 0; code = (code - bound) | 0; isRepG2[st] = p - (p >>> 5);
                            if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                            dist = rep3;
                            rep3 = rep2;
                        }
                        rep2 = rep1;
                    }
                    rep1 = rep0;
                    rep0 = dist;
                }
                state = st < 7 ? 8 : 11;
                lc0 = rd;
            }
            // Match length: choice bits, then a 3-bit low/mid tree or an 8-bit high tree
            let probs, tbase, bits, len;
            const choice = lc0.choice;
            p = choice[0]; bound = Math.imul(range >>> 11, p);
            if ((code ^ SIGN) < (bound ^ SIGN)) {
                range = bound; choice[0] = p + ((2048 - p) >>> 5);
                probs = lc0.low; tbase = posState << 3; bits = 3; len = 0;
            } else {
                range = (range - bound) | 0; code = (code - bound) | 0; choice[0] = p - (p >>> 5);
                if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                p = choice[1]; bound = Math.imul(range >>> 11, p);
                if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; choice[1] = p + ((2048 - p) >>> 5); probs = lc0.mid; tbase = posState << 3; bits = 3; len = 8; } else { range = (range - bound) | 0; code = (code - bound) | 0; choice[1] = p - (p >>> 5); probs = lc0.high; tbase = 0; bits = 8; len = 16; }
            }
            if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
            m = 1;
            for (let i = 0; i < bits; i++) {
                k = tbase + m;
                p = probs[k]; bound = Math.imul(range >>> 11, p);
                if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; probs[k] = p + ((2048 - p) >>> 5); m <<= 1; } else { range = (range - bound) | 0; code = (code - bound) | 0; probs[k] = p - (p >>> 5); m = (m << 1) | 1; }
                if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
            }
            len += m - (1 << bits);
            if (isMatchSym) {
                // Distance: 6-bit slot tree, then reverse-tree or direct + align bits
                const sbase = (len < 3 ? len : 3) << 6;
                m = 1;
                for (let i = 0; i < 6; i++) {
                    k = sbase + m;
                    p = posSlot[k]; bound = Math.imul(range >>> 11, p);
                    if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; posSlot[k] = p + ((2048 - p) >>> 5); m <<= 1; } else { range = (range - bound) | 0; code = (code - bound) | 0; posSlot[k] = p - (p >>> 5); m = (m << 1) | 1; }
                    if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                }
                const slot = m - 64;
                let dist = slot;
                if (slot >= 4) {
                    const numDirect = (slot >>> 1) - 1;
                    dist = (2 | (slot & 1)) << numDirect;
                    let rprobs, rbase, rbits;
                    if (slot < END_POS_MODEL) {
                        rprobs = posSpecial; rbase = dist - slot - 1; rbits = numDirect;
                    } else {
                        let res = 0;
                        for (let i = numDirect - ALIGN_BITS; i > 0; i--) {
                            range = range >>> 1;
                            if ((code ^ SIGN) >= (range ^ SIGN)) { code = (code - range) | 0; res = (res << 1) | 1; } else res <<= 1;
                            if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                        }
                        dist = (dist + (res << 4)) | 0;
                        rprobs = align; rbase = 0; rbits = ALIGN_BITS;
                    }
                    m = 1;
                    let res = 0;
                    for (let i = 0; i < rbits; i++) {
                        k = rbase + m;
                        p = rprobs[k]; bound = Math.imul(range >>> 11, p);
                        if ((code ^ SIGN) < (bound ^ SIGN)) { range = bound; rprobs[k] = p + ((2048 - p) >>> 5); m <<= 1; } else { range = (range - bound) | 0; code = (code - bound) | 0; rprobs[k] = p - (p >>> 5); m = (m << 1) | 1; res |= 1 << i; }
                        if ((range >>> 24) === 0) { if (ib >= inLen) throw new LzmaError("LZMA input ended early"); range <<= 8; code = (code << 8) | input[ib++]; }
                    }
                    dist = (dist + res) | 0;
                }
                if (dist < 0) {
                    if (dist !== -1) throw new LzmaError("LZMA distance before the dictionary start");
                    ended = true;
                    break;
                }
                rep0 = dist;
            }
            len += 2;
            if (rep0 >= pos || rep0 >= rs) throw new LzmaError("LZMA distance before the dictionary start");
            if (total + len > hardEnd) throw new LzmaError("LZMA match runs past the output size");
            const srcAbs = total - rep0 - 1;
            if (srcAbs < tb) this.noteRead(srcAbs, len);
            let si = dp - rep0 - 1;
            if (si < 0) si += rs;
            if (si + len <= rs && dp + len <= rs) {
                if (rep0 + 1 >= len) ring.copyWithin(dp, si, si + len);
                else for (let i = 0; i < len; i++) ring[dp + i] = ring[si + i];
                dp += len;
                if (dp === rs) dp = 0;
            } else {
                for (let i = 0; i < len; i++) {
                    ring[dp] = ring[si];
                    if (++dp === rs) dp = 0;
                    if (++si === rs) si = 0;
                }
            }
            total += len;
        }
        this.ip = ib + inBase;
        this.range = range >>> 0; this.code = code >>> 0;
        this.total = total; this.dp = dp; this.state = state;
        this.rep0 = rep0; this.rep1 = rep1; this.rep2 = rep2; this.rep3 = rep3;
        if (ended) this.ended = true;
        return ended;
    }

    /**
     * Decode until total >= limit: the first symbol boundary at or after limit (LZMA2 chunk ends and uncompressed
     * chunks stop exactly at it).
     */
    decodeTo(limit) {
        limit = Math.min(limit, this.size);
        if (this.kind === KIND_LZMA) {
            if (this.total >= limit || this.ended) return;
            if (!this.coderReady) this.initCoder();
            if (this.symbols(limit, this.size) && this.total !== this.size) throw new LzmaError("LZMA stream ended early");
            return;
        }
        while (this.total < limit && !this.ended) {
            if (this.chunkType === 0) {
                this.chunkHeader();
                continue;
            }
            if (this.chunkType === 1) {
                const n = Math.min(this.chunkLeft, limit - this.total);
                this.copyIn(n);
                this.chunkLeft -= n;
            } else {
                const end = this.total + this.chunkLeft;
                const before = this.total;
                this.symbols(Math.min(end, limit), end);
                this.chunkLeft -= this.total - before;
            }
            if (this.chunkLeft === 0) {
                if (this.chunkType === 2 && this.ip !== this.chunkInEnd) throw new LzmaError("LZMA2 chunk size mismatch");
                this.chunkType = 0;
            }
        }
        if (!this.ended && this.total === this.size && this.chunkType === 0 && this.ip < this.inEnd && this.input[this.ip - this.inBase] === 0) this.ended = true;
    }

    chunkHeader() {
        const c = this.nextByte();
        if (c === 0) {
            if (this.total !== this.size) throw new LzmaError("LZMA2 stream ended early");
            this.ended = true;
            return;
        }
        if (c === 1 || c === 2) {
            if (c === 1) { this.dictStart = this.total; this.needDict = false; } else if (this.needDict) throw new LzmaError("LZMA2 missing dictionary reset");
            const n = ((this.nextByte() << 8) | this.nextByte()) + 1;
            if (this.total + n > this.size) throw new LzmaError("LZMA2 chunk out of range");
            this.chunkType = 1;
            this.chunkLeft = n;
            return;
        }
        if (c < 0x80) throw new LzmaError("bad LZMA2 chunk");
        const unpacked = ((c & 0x1F) << 16) + (this.nextByte() << 8) + this.nextByte() + 1;
        const packed = (this.nextByte() << 8) + this.nextByte() + 1;
        const mode = (c >>> 5) & 3;
        if (mode === 3) { this.dictStart = this.total; this.needDict = false; } else if (this.needDict) throw new LzmaError("LZMA2 missing dictionary reset");
        if (mode >= 2) {
            const pb = this.nextByte();
            if (pb >= 9 * 5 * 5 || Math.floor(pb / 9) % 5 + pb % 9 > 4) throw new LzmaError("bad LZMA2 properties");
            this.setProps(pb);
            this.needProps = false;
        } else if (this.needProps) {
            throw new LzmaError("LZMA2 missing properties");
        }
        if (mode >= 1) this.resetState();
        if (this.total + unpacked > this.size) throw new LzmaError("LZMA2 chunk out of range");
        this.chunkInEnd = this.ip + packed;
        this.chunkType = 2;
        this.chunkLeft = unpacked;
        this.initCoder();
    }

    copyIn(n) {
        if (this.ip + n > this.inEnd) throw new LzmaError("LZMA input ended early");
        let src = this.ip - this.inBase;
        this.ip += n;
        while (n > 0) {
            const k = Math.min(n, this.rs - this.dp);
            this.ring.set(this.input.subarray(src, src + k), this.dp);
            src += k;
            n -= k;
            this.dp += k;
            if (this.dp === this.rs) this.dp = 0;
            this.total += k;
        }
    }

    // Output bytes [from, to) still in the ring
    copyOut(from, to, out = new Uint8Array(to - from), at = 0) {
        if (from > to || to > this.total || this.total - from > this.rs) throw new LzmaError("output no longer in the dictionary");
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

    // LZMA2 between chunks and the next one resets the state: a checkpoint here needs no probabilities
    nextChunkResetsState() {
        if (this.kind !== KIND_LZMA2 || this.chunkType !== 0 || this.ip >= this.inEnd) return false;
        return this.input[this.ip - this.inBase] >= 0xA0;
    }

    /**
     * Decoder state at the current position (a symbol boundary), without the dictionary. withProbs = false only when
     * the next LZMA2 chunk resets the state.
     */
    exportState(withProbs = true) {
        const arrays = withProbs ? this.probArrays() : [];
        const probCount = arrays.reduce((n, a) => n + a.length, 0);
        const out = new Uint8Array(STATE_HEADER + probCount * 2);
        const v = new DataView(out.buffer);
        out[0] = 1;
        out[1] = this.kind;
        out[2] = (withProbs ? 1 : 0) | (this.needProps ? 2 : 0) | (this.needDict ? 4 : 0) | (this.coderReady ? 8 : 0);
        out[3] = this.lc; out[4] = this.lp; out[5] = this.pb; out[6] = this.state;
        out[7] = this.chunkType;
        v.setUint32(8, this.rep0, true); v.setUint32(12, this.rep1, true); v.setUint32(16, this.rep2, true); v.setUint32(20, this.rep3, true);
        v.setUint32(24, this.range >>> 0, true); v.setUint32(28, this.code >>> 0, true);
        v.setFloat64(32, this.dictStart, true);
        v.setFloat64(40, this.chunkInEnd, true);
        v.setUint32(48, this.chunkLeft, true);
        let p = STATE_HEADER;
        for (const a of arrays) for (let i = 0; i < a.length; i++, p += 2) v.setUint16(p, a[i], true);
        return out;
    }

    /**
     * Restart at a checkpoint: state from exportState, output offset `out`, packed input offset `ip`. history =
     * [[outputOffset, bytes], …] are the dictionary bytes the following output reads; the rest of the ring is zero.
     */
    importState(blob, out, ip, history = []) {
        const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
        if (blob.length < STATE_HEADER || blob[0] !== 1 || blob[1] !== this.kind) throw new LzmaError("bad LZMA checkpoint");
        const flags = blob[2];
        this.lc = blob[3]; this.lp = blob[4]; this.pb = blob[5];
        const n = 0x300 << (this.lc + this.lp);
        if (!this.literal || this.literal.length !== n) this.literal = new Uint16Array(n);
        this.state = blob[6];
        this.rep0 = v.getUint32(8, true); this.rep1 = v.getUint32(12, true); this.rep2 = v.getUint32(16, true); this.rep3 = v.getUint32(20, true);
        this.range = v.getUint32(24, true); this.code = v.getUint32(28, true);
        this.dictStart = v.getFloat64(32, true);
        this.needProps = !!(flags & 2);
        this.needDict = !!(flags & 4);
        this.coderReady = !!(flags & 8);
        if (flags & 1) {
            let p = STATE_HEADER;
            for (const a of this.probArrays()) {
                if (p + a.length * 2 > blob.length) throw new LzmaError("bad LZMA checkpoint");
                for (let i = 0; i < a.length; i++, p += 2) a[i] = v.getUint16(p, true);
            }
        }
        this.total = out;
        this.dp = out % this.rs;
        this.ip = ip;
        this.chunkType = this.kind === KIND_LZMA2 ? blob[7] : 0;
        this.chunkInEnd = v.getFloat64(40, true);
        this.chunkLeft = v.getUint32(48, true);
        if (this.chunkType > 2) throw new LzmaError("bad LZMA checkpoint");
        this.ended = false;
        this.ring.fill(0);
        this.addHistory(history);
    }

    // Writes output bytes src[off … off+len) that belong at output offset `at`; the part outside the ring window is skipped
    putHistory(at, src, off, len) {
        const lo = this.total - this.rs;
        if (at < lo) { off += lo - at; len -= lo - at; at = lo; }
        if (at + len > this.total) len = this.total - at;
        if (len <= 0) return;
        const ring = this.ring, rs = this.rs;
        let ri = at % rs;
        if (len < 64 && ri + len <= rs) {
            for (let i = 0; i < len; i++) ring[ri + i] = src[off + i];
            return;
        }
        while (len > 0) {
            const k = Math.min(len, rs - ri);
            ring.set(src.subarray(off, off + k), ri);
            off += k;
            len -= k;
            ri = 0;
        }
    }

    // Writes known output bytes [[outputOffset, bytes], …] (all within the last ring's worth of output) into the ring
    addHistory(history) {
        const out = this.total;
        for (const [at, bytes] of history) {
            if (at < out - this.rs || at + bytes.length > out) throw new LzmaError("checkpoint history outside the dictionary");
            let ri = at % this.rs, s = 0;
            while (s < bytes.length) {
                const k = Math.min(bytes.length - s, this.rs - ri);
                this.ring.set(bytes.subarray(s, s + k), ri);
                s += k;
                ri = 0;
            }
        }
    }
}

export { LzmaStream };
