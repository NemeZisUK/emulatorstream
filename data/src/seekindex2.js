// Seek index v2 file layout (7z), shared by the index builder and the player (docs/seek-index-v2.md)

export const MAGIC2 = [0x45, 0x53, 0x49, 0x44, 0x58, 0, 2, 0];
export const HEADER2 = 64, STREAM2 = 64, POINT2 = 56, BLOCK2 = 16;
export const ARCHIVE_7Z = 2, ARCHIVE_RAR5 = 3;
export const POOL_BLOCK = 65536;

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (v, o) => v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;

export function isIndexV2(head) {
    return head.length >= 8 && MAGIC2.every((x, i) => head[i] === x);
}

export function parseHeader2(b) {
    if (b.length < HEADER2 || !isIndexV2(b)) return null;
    const v = view(b);
    return {
        archiveSize: u64(v, 8), kind: v.getUint32(16, true), headerCrc: v.getUint32(20, true), step: v.getUint32(24, true),
        streamCount: v.getUint32(28, true), blockTableOfs: u64(v, 32), blockSize: v.getUint32(40, true), blockCount: v.getUint32(44, true),
        streamTableOfs: u64(v, 48)
    };
}

// kind 1 = LZMA (props = lc/lp/pb byte + dictionary size), 2 = LZMA2 (props = dictionary size byte)
export function parseStreams2(b, count) {
    const v = view(b), out = [];
    for (let i = 0; i < count; i++) {
        const o = i * STREAM2;
        out.push({
            packOffset: u64(v, o), packSize: u64(v, o + 8), unpackSize: u64(v, o + 16), folder: v.getUint32(o + 24, true),
            kind: v.getUint32(o + 28, true), dictSize: v.getUint32(o + 32, true), propsByte: v.getUint32(o + 36, true),
            count: v.getUint32(o + 40, true), crc: v.getUint32(o + 44, true), pointsOfs: u64(v, o + 48), maxSegment: u64(v, o + 56)
        });
    }
    return out;
}

// Coder properties for LzmaStream
export function streamProps(s) {
    if (s.kind === 2) return Uint8Array.of(s.propsByte);
    const d = s.dictSize;
    return Uint8Array.of(s.propsByte, d & 0xFF, (d >>> 8) & 0xFF, (d >>> 16) & 0xFF, (d >>> 24) & 0xFF);
}

export function parsePoints2(b, count) {
    const v = view(b), out = [];
    for (let i = 0; i < count; i++) {
        const o = i * POINT2;
        out.push({
            out: u64(v, o), in: u64(v, o + 8), stateOfs: u64(v, o + 16), stateLen: v.getUint32(o + 24, true),
            blocksLen: v.getUint32(o + 28, true), blocksOfs: u64(v, o + 32), checkCrc: v.getUint32(o + 40, true), checkLen: v.getUint32(o + 44, true),
            stateRaw: v.getUint32(o + 48, true)
        });
    }
    return out;
}

export function parseBlocks2(b, count) {
    const v = view(b), out = [];
    for (let i = 0; i < count; i++) {
        const o = i * BLOCK2;
        out.push({ ofs: u64(v, o), packed: v.getUint32(o + 8, true), size: v.getUint32(o + 12, true) });
    }
    return out;
}

export function writeVarint(arr, v) {
    while (v >= 128) {
        arr.push((v % 128) | 128);
        v = Math.floor(v / 128);
    }
    arr.push(v);
}

function varintReader(b) {
    let p = 0;
    return {
        num() {
            let v = 0, mul = 1;
            for (;;) {
                if (p >= b.length) throw new Error("seek index varint list ends early");
                const x = b[p++];
                v += (x & 127) * mul;
                if (x < 128) return v;
                mul *= 128;
            }
        },
        get pos() { return p; }
    };
}

const zig = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
const unzig = (z) => (z % 2 ? -(z + 1) / 2 : z / 2);

// Pool blocks a checkpoint needs: count, first block, then gaps to the next (sorted, varints)
export function encodeBlockList(blocks) {
    const arr = [];
    writeVarint(arr, blocks.length);
    blocks.forEach((k, i) => writeVarint(arr, i === 0 ? k : k - blocks[i - 1]));
    return Uint8Array.from(arr);
}

export function parseBlockList(b) {
    const r = varintReader(b);
    const n = r.num(), out = [];
    for (let i = 0; i < n; i++) out.push(i === 0 ? r.num() : out[i - 1] + r.num());
    return out;
}

/**
 * Unpacked pool block: run directory, then the history bytes in the same order. Directory: run count, then per run
 * the output offset (first: as is, then zigzag gap from the previous run's end) and length, varints.
 */
export function encodePoolBlock(runs, data) {
    const arr = [];
    writeVarint(arr, runs.length);
    let prevEnd = 0;
    runs.forEach((r, i) => {
        writeVarint(arr, i === 0 ? r.at : zig(r.at - prevEnd));
        writeVarint(arr, r.len);
        prevEnd = r.at + r.len;
    });
    const out = new Uint8Array(arr.length + data.length);
    out.set(arr, 0);
    out.set(data, arr.length);
    return out;
}

// Calls fn(at, length, dataOffset) for each run of an unpacked pool block, in order, without allocating
export function forEachRun(raw, fn) {
    let p = 0;
    const num = () => {
        let v = 0, mul = 1;
        for (;;) {
            if (p >= raw.length) throw new Error("seek index pool block ends early");
            const x = raw[p++];
            v += (x & 127) * mul;
            if (x < 128) return v;
            mul *= 128;
        }
    };
    const n = num();
    // Directory first, data after it: walk the directory twice (sizes, then copies) to find where the data starts
    const dirStart = p;
    let total = 0;
    for (let i = 0; i < n; i++) { num(); total += num(); }
    let data = p;
    if (data + total > raw.length) throw new Error("seek index pool block ends early");
    p = dirStart;
    let prevEnd = 0;
    for (let i = 0; i < n; i++) {
        const v = num();
        const at = i === 0 ? v : prevEnd + unzig(v);
        const len = num();
        fn(at, len, data);
        data += len;
        prevEnd = at + len;
    }
}

/**
 * Copies the runs of an unpacked pool block into a ring buffer of size rs (output offset `at` → ring[at % rs]),
 * keeping only the part inside the output window [lo, hi)
 */
export function poolBlockToRing(raw, ring, rs, lo, hi) {
    const rl = raw.length;
    let p = 0;
    let n = 0;
    for (let mul = 1; ; mul *= 128) {
        if (p >= rl) throw new Error("seek index pool block ends early");
        const x = raw[p++];
        n += (x & 127) * mul;
        if (x < 128) break;
    }
    // Directory first, data after it: one pass to find where the data starts
    const dirStart = p;
    let total = 0;
    for (let i = 0; i < 2 * n; i++) {
        let v = 0;
        for (let mul = 1; ; mul *= 128) {
            if (p >= rl) throw new Error("seek index pool block ends early");
            const x = raw[p++];
            v += (x & 127) * mul;
            if (x < 128) break;
        }
        if (i & 1) total += v;
    }
    let data = p;
    if (data + total > rl) throw new Error("seek index pool block ends early");
    p = dirStart;
    let prevEnd = 0;
    // Ring index of prevEnd, kept incrementally (gaps are small) to avoid a modulo per run
    let endRi = 0;
    for (let i = 0; i < n; i++) {
        let v = raw[p++], len = 0, x = 0;
        if (v >= 128) {
            v &= 127;
            for (let mul = 128; ; mul *= 128) {
                x = raw[p++];
                v += (x & 127) * mul;
                if (x < 128) break;
            }
        }
        len = raw[p++];
        if (len >= 128) {
            len &= 127;
            for (let mul = 128; ; mul *= 128) {
                x = raw[p++];
                len += (x & 127) * mul;
                if (x < 128) break;
            }
        }
        let at, ri;
        if (i === 0) {
            at = v;
            ri = at % rs;
        } else {
            const gap = v < 0x80000000 ? (v & 1 ? -((v + 1) >>> 1) : v >>> 1) : unzig(v);
            at = prevEnd + gap;
            ri = endRi + gap;
            if (ri < 0 || ri >= rs) ri = ((ri % rs) + rs) % rs;
        }
        prevEnd = at + len;
        endRi = ri + len;
        if (endRi >= rs) endRi -= rs;
        let off = data;
        data += len;
        if (at < lo) { const c = lo - at; off += c; len -= c; at = lo; ri = (ri + c) % rs; }
        if (at + len > hi) len = hi - at;
        if (len <= 0) continue;
        if (ri + len <= rs) {
            if (len < 32) for (let j = 0; j < len; j++) ring[ri + j] = raw[off + j];
            else ring.set(raw.subarray(off, off + len), ri);
        } else {
            const k = rs - ri;
            ring.set(raw.subarray(off, off + k), ri);
            ring.set(raw.subarray(off + k, off + len), 0);
        }
    }
}

// [{ at, len, bytes }] of an unpacked pool block
export function parsePoolBlock(raw) {
    const r = varintReader(raw);
    const n = r.num(), runs = [];
    let prevEnd = 0;
    for (let i = 0; i < n; i++) {
        const v = r.num();
        const at = i === 0 ? v : prevEnd + unzig(v);
        const len = r.num();
        runs.push({ at, len });
        prevEnd = at + len;
    }
    let p = r.pos;
    for (const run of runs) {
        if (p + run.len > raw.length) throw new Error("seek index pool block ends early");
        run.bytes = raw.subarray(p, p + run.len);
        p += run.len;
    }
    return runs;
}

// History for a restart at output offset `out` with a ring of `ringSize` bytes: every pooled byte the ring can hold
export function historyFromBlocks(blocks, out, ringSize) {
    const lo = Math.max(0, out - ringSize), list = [];
    for (const runs of blocks) {
        for (const r of runs) {
            const a = Math.max(lo, r.at), b = Math.min(out, r.at + r.len);
            if (b > a) list.push([a, r.bytes.subarray(a - r.at, b - r.at)]);
        }
    }
    return list;
}
