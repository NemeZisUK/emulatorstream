// Seek index v2 for 7z archives: decoder checkpoints + a shared history pool (docs/seek-index-v2.md).
// The archive is only read, never written.
import fs from "node:fs";
import zlib from "node:zlib";
import { read7zIndex } from "../../data/src/archive7z.js";
import { ArchiveFile } from "./volumes.mjs";
import { LzmaStream, KIND_LZMA, KIND_LZMA2, dictSizeOf } from "../../data/src/lzmastream.js";
import {
    MAGIC2, HEADER2, STREAM2, POINT2, BLOCK2, ARCHIVE_7Z, POOL_BLOCK,
    parseHeader2, parseStreams2, parsePoints2, parseBlocks2, encodeBlockList, parseBlockList, encodePoolBlock, parsePoolBlock, historyFromBlocks, streamProps
} from "../../data/src/seekindex2.js";

export const DEFAULT_STEP_KIB_7Z = 1024;
const CHECK_LEN = 4096;
// Reads closer together than this are pooled as one range
export const DEFAULT_MERGE_GAP = 0;
const WINDOW = 16 << 20;

const hexBytes = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
const crcHex = (v) => (v >>> 0).toString(16).padStart(8, "0");

// Member index of a 7z file (or all parts of a split one) plus the CRC of its end header (from the signature header)
export async function read7zFile(file) {
    const af = new ArchiveFile(file);
    try {
        const size = af.size;
        const idx = await read7zIndex(async (start, len) => af.bytes(start, len), size);
        if (!idx) return null;
        const sig = Buffer.from(af.bytes(0, 32));
        return { ...idx, size, headerCrc: sig.readUInt32LE(28) };
    } finally {
        af.close();
    }
}

const kindOf = (f) => (f.coders.length === 1 && f.packSizes.length === 1 ? { lzma: KIND_LZMA, lzma2: KIND_LZMA2 }[f.coders[0].method] || 0 : 0);

// Folders that get checkpoints: one LZMA or LZMA2 coder, at least minSizeMiB unpacked
export function indexableFolders(idx, minSizeMiB) {
    const min = minSizeMiB * 1048576;
    return idx.folders.map((f, i) => ({ f, i })).filter(({ f }) => kindOf(f) && f.unpackSize >= min);
}

export class PoolFile {
    constructor(file) {
        this.file = file;
        this.fd = fs.openSync(file, "w+");
        this.size = 0;
        this.buf = Buffer.alloc(8 << 20);
        this.used = 0;
        this.flushed = 0;
        // Runs: output offset, length and pool offset of the history appended, in pool order
        this.runAt = [];
        this.runLen = [];
        this.runPool = [];
    }
    // History bytes at output offset `out` of the current stream; returns their pool offset
    appendHistory(bytes, out) {
        const p = this.append(bytes);
        const n = this.runAt.length - 1;
        if (n >= 0 && this.runAt[n] + this.runLen[n] === out && this.runPool[n] + this.runLen[n] === p) {
            this.runLen[n] += bytes.length;
        } else {
            this.runAt.push(out);
            this.runLen.push(bytes.length);
            this.runPool.push(p);
        }
        return p;
    }
    // Each stream's history starts in a new block, so a block's runs all belong to one stream
    padToBlock() {
        const r = this.size % POOL_BLOCK;
        if (r) this.append(new Uint8Array(POOL_BLOCK - r));
    }
    // Runs inside pool bytes [from, to), clipped: [{ at, len, pool }]
    runsIn(from, to) {
        let lo = 0, hi = this.runPool.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this.runPool[mid] + this.runLen[mid] > from) hi = mid;
            else lo = mid + 1;
        }
        const out = [];
        for (let i = lo; i < this.runPool.length && this.runPool[i] < to; i++) {
            const a = Math.max(from, this.runPool[i]), b = Math.min(to, this.runPool[i] + this.runLen[i]);
            if (b > a) out.push({ at: this.runAt[i] + (a - this.runPool[i]), len: b - a, pool: a });
        }
        return out;
    }
    append(bytes) {
        const at = this.size;
        if (this.used + bytes.length > this.buf.length) this.flush();
        if (bytes.length > this.buf.length) {
            fs.writeSync(this.fd, bytes, 0, bytes.length, this.flushed);
            this.flushed += bytes.length;
        } else {
            this.buf.set(bytes, this.used);
            this.used += bytes.length;
        }
        this.size += bytes.length;
        return at;
    }
    flush() {
        if (this.used) fs.writeSync(this.fd, this.buf, 0, this.used, this.flushed);
        this.flushed += this.used;
        this.used = 0;
    }
    read(at, len) {
        this.flush();
        const b = Buffer.alloc(len);
        fs.readSync(this.fd, b, 0, len, at);
        return b;
    }
    close() {
        fs.closeSync(this.fd);
        fs.rmSync(this.file, { force: true });
    }
}

// History is pooled in whole granules of this many output bytes
export const GRANULE = 4;

// Which granules of the last ring's worth of output are already in the pool, and where (pool offset / GRANULE)
export class GranuleMap {
    constructor(windowBytes) {
        this.n = Math.ceil(windowBytes / GRANULE) + 2;
        this.owner = new Int32Array(this.n).fill(-1);
        this.slot = new Int32Array(this.n);
    }
    // Adds the pool blocks holding [a, b) to `blocks`; granules not pooled yet are copied from the decoder's ring
    add(a, b, dec, pool, blocks) {
        const ga = Math.floor(a / GRANULE), gb = Math.ceil(b / GRANULE);
        let lastBlock = -1;
        for (let g = ga; g < gb;) {
            const s = g % this.n;
            if (this.owner[s] !== g) {
                // Run of granules not pooled yet: one copy (the last granule may stop at the decoded end)
                let e = g + 1;
                while (e < gb && this.owner[e % this.n] !== e) e++;
                const from = g * GRANULE, to = Math.min(e * GRANULE, dec.total);
                let bytes = dec.copyOut(from, to);
                if (bytes.length < (e - g) * GRANULE) { const padded = new Uint8Array((e - g) * GRANULE); padded.set(bytes); bytes = padded; }
                const at = pool.appendHistory(bytes, from);
                for (let k = g; k < e; k++) {
                    this.owner[k % this.n] = k;
                    this.slot[k % this.n] = at / GRANULE + (k - g);
                }
            }
            const blk = Math.floor(this.slot[s] * GRANULE / POOL_BLOCK);
            if (blk !== lastBlock) { blocks.add(blk); lastBlock = blk; }
            g++;
        }
    }
}

// Sorted, merged read ranges from the decoder's flat (start, length) list
export function mergeReads(track, gap) {
    const n = track.length / 2;
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((x, y) => track[2 * x] - track[2 * y]);
    const out = [];
    for (const i of order) {
        const s = track[2 * i], e = s + track[2 * i + 1];
        const last = out[out.length - 1];
        if (last && s <= last[1] + gap) { if (e > last[1]) last[1] = e; } else out.push([s, e]);
    }
    return out;
}

function buildStream(af, f, folderIndex, entries, step, pool, mergeGap, onBytes) {
    const kind = kindOf(f);
    const props = hexBytes(f.coders[0].props);
    const size = f.unpackSize, packSize = f.packSizes[0], packOffset = f.packOffset;
    const dec = new LzmaStream(kind, props, size, { extra: step + (8 << 20) });
    const readWin = (from, need = 0) => {
        const len = Math.min(packSize - from, Math.max(WINDOW, need));
        const b = Buffer.alloc(len);
        if (len) af.read(b, 0, len, packOffset + from);
        dec.setInput(new Uint8Array(b.buffer, b.byteOffset, len), from);
    };
    const ensure = (need) => { if (dec.ip + need > dec.inEnd && dec.inEnd < packSize) readWin(dec.ip, need); };
    readWin(0);
    const files = entries.filter((e) => e.folder === folderIndex && e.size > 0).sort((a, b) => a.folderOffset - b.folderOffset);
    let fi = 0, fcrc = 0, produced = 0;
    const pending = [];
    const emit = () => {
        if (dec.total === produced) return;
        const s = produced;
        const chunk = dec.copyOut(s, dec.total);
        produced = dec.total;
        if (onBytes) onBytes(chunk.length);
        let off = 0;
        while (off < chunk.length && fi < files.length) {
            const e = files[fi], abs = s + off;
            if (abs < e.folderOffset) { off = Math.min(chunk.length, e.folderOffset - s); continue; }
            const end = e.folderOffset + e.size, take = Math.min(chunk.length - off, end - abs);
            fcrc = zlib.crc32(chunk.subarray(off, off + take), fcrc);
            off += take;
            if (abs + take === end) {
                if (e.crc32 && crcHex(fcrc) !== e.crc32) throw new Error(`${e.name}: CRC mismatch (${crcHex(fcrc)}, expected ${e.crc32})`);
                fi++;
                fcrc = 0;
            }
        }
        for (const p of pending) {
            const a = Math.max(p.from, s), b = Math.min(p.from + p.len, produced);
            if (b > a) { p.crc = zlib.crc32(chunk.subarray(a - s, b - s), p.crc); p.got += b - a; }
        }
        while (pending.length && pending[0].got >= pending[0].len) pending.shift();
    };
    const ranges = new GranuleMap(dec.rs);
    const points = [];
    let current = null, lastOut = 0, poolBefore = pool.size;
    const finish = (cp) => {
        const blocks = new Set();
        for (const [a, b] of mergeReads(dec.track, mergeGap)) ranges.add(a, b, dec, pool, blocks);
        cp.blocks = encodeBlockList([...blocks].sort((x, y) => x - y));
    };
    const mark = () => {
        if (current) finish(current);
        const raw = dec.exportState(!dec.nextChunkResetsState());
        current = { out: dec.total, in: dec.ip, state: zlib.deflateRawSync(raw, { level: 9 }), stateRaw: raw.length, check: { from: dec.total, len: Math.min(CHECK_LEN, size - dec.total), crc: 0, got: 0 } };
        pending.push(current.check);
        points.push(current);
        dec.trackBelow = dec.total;
        dec.track = [];
        lastOut = dec.total;
    };
    // Checkpoints at the first symbol boundary (LZMA2: or chunk end) at least `step` after the previous one
    while (dec.total < size && !dec.ended) {
        const target = Math.min(size, lastOut + step);
        ensure(Math.ceil((target - dec.total) * 1.1) + 131072);
        dec.decodeTo(target);
        emit();
        if (dec.total < size && !dec.ended) {
            ensure(16);
            mark();
        }
    }
    if (current) finish(current);
    pool.padToBlock();
    if (produced !== size) throw new Error(`folder ${folderIndex}: decoded ${produced} of ${size} bytes`);
    if (fi < files.length) throw new Error(`folder ${folderIndex}: ${files.length - fi} file(s) not checked`);
    let maxSegment = 0, prev = 0;
    for (const p of points) { maxSegment = Math.max(maxSegment, p.out - prev); prev = p.out; }
    maxSegment = Math.max(maxSegment, size - prev);
    return {
        packOffset, packSize, unpackSize: size, folder: folderIndex, kind, dictSize: dictSizeOf(kind, props), propsByte: props[0],
        points, maxSegment, poolBytes: pool.size - poolBefore
    };
}

/**
 * Writes a v2 index file. Layout: header, stream table, checkpoint tables (each followed by its stream's extra blob,
 * length in the stream's crc field), state + block list blobs, pool block table, pool blocks.
 * head = { archiveSize, kind, headerCrc, step }; streams = { packOffset, packSize, unpackSize, folder, kind, dictSize,
 * propsByte, maxSegment, points, extra? }
 */
export function writeIndex2(file, head, streams, pool) {
    let pos = HEADER2 + streams.length * STREAM2;
    for (const s of streams) {
        s.pointsOfs = pos;
        pos += s.points.length * POINT2 + (s.extra ? s.extra.length : 0);
    }
    for (const s of streams) for (const p of s.points) {
        p.stateOfs = pos; pos += p.state.length;
        p.blocksOfs = pos; pos += p.blocks.length;
    }
    const blockCount = Math.ceil(pool.size / POOL_BLOCK);
    const blockTableOfs = pos;
    pos += blockCount * BLOCK2;
    const wfd = fs.openSync(file, "w");
    try {
        const h = Buffer.alloc(HEADER2 + streams.length * STREAM2);
        Buffer.from(MAGIC2).copy(h, 0);
        h.writeBigUInt64LE(BigInt(head.archiveSize), 8);
        h.writeUInt32LE(head.kind, 16);
        h.writeUInt32LE(head.headerCrc >>> 0, 20);
        h.writeUInt32LE(head.step, 24);
        h.writeUInt32LE(streams.length, 28);
        h.writeBigUInt64LE(BigInt(blockTableOfs), 32);
        h.writeUInt32LE(POOL_BLOCK, 40);
        h.writeUInt32LE(blockCount, 44);
        h.writeBigUInt64LE(BigInt(HEADER2), 48);
        streams.forEach((s, k) => {
            const o2 = HEADER2 + k * STREAM2;
            h.writeBigUInt64LE(BigInt(s.packOffset), o2);
            h.writeBigUInt64LE(BigInt(s.packSize), o2 + 8);
            h.writeBigUInt64LE(BigInt(s.unpackSize), o2 + 16);
            h.writeUInt32LE(s.folder, o2 + 24);
            h.writeUInt32LE(s.kind, o2 + 28);
            h.writeUInt32LE(s.dictSize >>> 0, o2 + 32);
            h.writeUInt32LE(s.propsByte, o2 + 36);
            h.writeUInt32LE(s.points.length, o2 + 40);
            h.writeUInt32LE(s.extra ? s.extra.length : 0, o2 + 44);
            h.writeBigUInt64LE(BigInt(s.pointsOfs), o2 + 48);
            h.writeBigUInt64LE(BigInt(s.maxSegment), o2 + 56);
        });
        fs.writeSync(wfd, h, 0, h.length, 0);
        for (const s of streams) {
            const t = Buffer.alloc(s.points.length * POINT2);
            s.points.forEach((p, k) => {
                const o2 = k * POINT2;
                t.writeBigUInt64LE(BigInt(p.out), o2);
                t.writeBigUInt64LE(BigInt(p.in), o2 + 8);
                t.writeBigUInt64LE(BigInt(p.stateOfs), o2 + 16);
                t.writeUInt32LE(p.state.length, o2 + 24);
                t.writeUInt32LE(p.blocks.length, o2 + 28);
                t.writeBigUInt64LE(BigInt(p.blocksOfs), o2 + 32);
                t.writeUInt32LE(p.check.crc >>> 0, o2 + 40);
                t.writeUInt32LE(p.check.got, o2 + 44);
                t.writeUInt32LE(p.stateRaw, o2 + 48);
            });
            if (t.length) fs.writeSync(wfd, t, 0, t.length, s.pointsOfs);
            if (s.extra && s.extra.length) fs.writeSync(wfd, s.extra, 0, s.extra.length, s.pointsOfs + t.length);
            for (const p of s.points) {
                fs.writeSync(wfd, p.state, 0, p.state.length, p.stateOfs);
                fs.writeSync(wfd, p.blocks, 0, p.blocks.length, p.blocksOfs);
            }
        }
        // Pool blocks (run directory + bytes): deflate-raw, or stored when that doesn't shrink them (packed = unpacked size)
        const table = Buffer.alloc(blockCount * BLOCK2);
        for (let k = 0; k < blockCount; k++) {
            const runs = pool.runsIn(k * POOL_BLOCK, Math.min(pool.size, (k + 1) * POOL_BLOCK));
            const whole = pool.read(k * POOL_BLOCK, Math.min(POOL_BLOCK, pool.size - k * POOL_BLOCK));
            const data = Buffer.concat(runs.map((r) => whole.subarray(r.pool - k * POOL_BLOCK, r.pool - k * POOL_BLOCK + r.len)));
            const raw = encodePoolBlock(runs, data);
            let blob = zlib.deflateRawSync(raw, { level: 9 });
            if (blob.length >= raw.length) blob = raw;
            table.writeBigUInt64LE(BigInt(pos), k * BLOCK2);
            table.writeUInt32LE(blob.length, k * BLOCK2 + 8);
            table.writeUInt32LE(raw.length, k * BLOCK2 + 12);
            fs.writeSync(wfd, blob, 0, blob.length, pos);
            pos += blob.length;
        }
        if (table.length) fs.writeSync(wfd, table, 0, table.length, blockTableOfs);
        fs.ftruncateSync(wfd, pos);
    } finally {
        fs.closeSync(wfd);
    }
}

/**
 * Builds a v2 index for a 7z. Returns null when no folder is big enough (or none uses LZMA/LZMA2), else stats.
 * o = { stepKiB (default 1024), minSizeMiB (default 8), quiet, onProgress(done, total) }
 */
export async function build7zIndex(archive, outFile, o = {}) {
    const step = (o.stepKiB ?? DEFAULT_STEP_KIB_7Z) * 1024;
    const idx = await read7zFile(archive);
    if (!idx) throw new Error("not a 7z archive that can be indexed (damaged, encrypted header or unsupported layout)");
    const folders = indexableFolders(idx, o.minSizeMiB ?? 8);
    if (!folders.length) return null;
    const tmp = outFile + ".tmp";
    const pool = new PoolFile(outFile + ".pool.tmp");
    const af = new ArchiveFile(archive);
    const streams = [];
    const totalBytes = folders.reduce((n, { f }) => n + f.unpackSize, 0);
    let done = 0, lastReport = 0;
    const onBytes = (n) => {
        done += n;
        const now = Date.now();
        if (o.onProgress && now - lastReport >= 250) { lastReport = now; o.onProgress(done, totalBytes); }
    };
    try {
        for (const { f, i } of folders) {
            const t0 = Date.now();
            const s = buildStream(af, f, i, idx.entries, step, pool, o.mergeGap ?? DEFAULT_MERGE_GAP, onBytes);
            s.seconds = (Date.now() - t0) / 1000;
            streams.push(s);
            if (!o.quiet) console.error(`  folder ${i} (${f.coders[0].method}): ${s.points.length} checkpoints, ${(s.unpackSize / 1048576).toFixed(0)} MB in ${s.seconds.toFixed(1)} s, history ${(s.poolBytes / 1048576).toFixed(1)} MB`);
        }
        writeIndex2(tmp, { archiveSize: idx.size, kind: ARCHIVE_7Z, headerCrc: idx.headerCrc, step }, streams, pool);
    } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
    } finally {
        af.close();
        pool.close();
    }
    fs.renameSync(tmp, outFile);
    return {
        file: outFile, size: fs.statSync(outFile).size, zipSize: idx.size,
        members: streams.map((s) => ({ name: "folder " + s.folder, size: s.unpackSize, points: s.points.length, seconds: +s.seconds.toFixed(1), history: s.poolBytes }))
    };
}

// ---------- read / verify ----------

export function read7zSeekIndex(file) {
    const b = fs.readFileSync(file);
    const h = parseHeader2(b);
    if (!h) throw new Error("not a v2 seek index");
    const streams = parseStreams2(b.subarray(h.streamTableOfs), h.streamCount);
    for (const s of streams) s.points = parsePoints2(b.subarray(s.pointsOfs), s.count);
    const blocks = parseBlocks2(b.subarray(h.blockTableOfs), h.blockCount);
    return { ...h, streams, blocks, bytes: b };
}

// Parsed pool block k (its runs), cached
export function poolReader(idx) {
    const cache = new Map();
    return (k) => {
        let runs = cache.get(k);
        if (!runs) {
            const bl = idx.blocks[k];
            if (!bl) throw new Error("pool block " + k + " missing");
            const blob = idx.bytes.subarray(bl.ofs, bl.ofs + bl.packed);
            const raw = bl.packed === bl.size ? blob : zlib.inflateRawSync(blob);
            if (raw.length !== bl.size) throw new Error("bad pool block " + k);
            runs = parsePoolBlock(raw);
            if (cache.size > 256) cache.clear();
            cache.set(k, runs);
        }
        return runs;
    };
}

// Dictionary history for a restart at checkpoint p with a ring of ringSize bytes
export function pointHistory(idx, p, pool, ringSize) {
    const list = parseBlockList(idx.bytes.subarray(p.blocksOfs, p.blocksOfs + p.blocksLen));
    return historyFromBlocks(list.map(pool), p.out, ringSize);
}

export function pointState(idx, p) {
    return zlib.inflateRawSync(idx.bytes.subarray(p.stateOfs, p.stateOfs + p.stateLen));
}

/**
 * Restarts from every Nth checkpoint and decodes up to the next one: the output must match a straight decode and
 * finish exactly at the next checkpoint's input offset. Returns { checked, failed }.
 */
export async function verify7zIndex(archive, indexFile, every = 1, o = {}) {
    const arc = await read7zFile(archive);
    if (!arc) throw new Error("not a 7z archive that can be read");
    const idx = read7zSeekIndex(indexFile);
    if (idx.archiveSize !== arc.size || idx.headerCrc !== arc.headerCrc) throw new Error("index was built for a different archive");
    const pool = poolReader(idx);
    const af = new ArchiveFile(archive);
    const readPacked = (s, from, to) => af.bytes(s.packOffset + from, to - from);
    let checked = 0, failed = 0;
    try {
        for (const s of idx.streams) {
            const props = streamProps(s);
            const ends = s.points.map((p) => p.out).concat([s.unpackSize]);
            // Straight decode: CRC of every stretch between checkpoints
            const seg = [];
            const dec = new LzmaStream(s.kind, props, s.unpackSize, { extra: s.maxSegment });
            let from = 0;
            for (const end of ends) {
                while (dec.total < end) {
                    if (dec.inEnd - dec.ip < (6 << 20) && dec.inEnd < s.packSize) dec.setInput(readPacked(s, dec.ip, Math.min(s.packSize, dec.ip + Math.max(WINDOW, (end - dec.total) * 2))), dec.ip);
                    dec.decodeTo(Math.min(end, dec.total + (4 << 20)));
                }
                if (dec.total !== end) throw new Error(`stream ${s.folder}: straight decode passed checkpoint ${end} (at ${dec.total})`);
                seg.push(zlib.crc32(dec.copyOut(from, end)) >>> 0);
                from = end;
            }
            for (let k = 0; k < s.points.length; k += every) {
                const p = s.points[k], next = s.points[k + 1];
                const end = next ? next.out : s.unpackSize;
                const d = new LzmaStream(s.kind, props, s.unpackSize, { extra: s.maxSegment });
                let ok = true;
                try {
                    d.importState(pointState(idx, p), p.out, p.in, pointHistory(idx, p, pool, d.rs));
                    d.setInput(readPacked(s, p.in, next ? next.in : s.packSize), p.in);
                    d.decodeTo(end);
                    const out = d.copyOut(p.out, end);
                    if (d.total !== end || (next && d.ip !== next.in)) ok = false;
                    else if ((zlib.crc32(out) >>> 0) !== seg[k + 1]) ok = false;
                    else if ((zlib.crc32(out.subarray(0, p.checkLen)) >>> 0) !== p.checkCrc) ok = false;
                } catch (e) {
                    ok = false;
                    if (!o.quiet) console.error(`  stream ${s.folder} checkpoint ${k}: ${e.message}`);
                }
                checked++;
                if (!ok) { failed++; if (!o.quiet) console.error(`  FAIL stream ${s.folder} checkpoint ${k} (out ${p.out})`); }
            }
        }
    } finally {
        af.close();
    }
    return { checked, failed };
}

export function info7z(file) {
    const idx = read7zSeekIndex(file);
    return {
        version: 2, archiveSize: idx.archiveSize, kind: "7z", step: idx.step, poolBlocks: idx.blockCount,
        streams: idx.streams.map((s) => ({ folder: s.folder, method: s.kind === KIND_LZMA2 ? "lzma2" : "lzma", packOffset: s.packOffset, packSize: s.packSize, unpackSize: s.unpackSize, dictSize: s.dictSize, checkpoints: s.count }))
    };
}
