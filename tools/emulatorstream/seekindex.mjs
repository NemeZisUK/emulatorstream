#!/usr/bin/env node
// EmulatorStream.js seek index tool: builds "<zip>.esidx" sidecars so a core can start inflating a big Deflate
// zip member near any offset instead of from the start (docs/seek-index.md). The zip is only read, never written.
//
// 7z and RAR5 archives get a v2 index (decoder checkpoints + history pool, docs/seek-index-v2.md, seekindex7z.mjs,
// seekindexrar.mjs).
//
// Split archives are given by their first part (name.7z.001, name.part1.rar); the index is "<first part>.esidx".
// node tools/emulatorstream/seekindex.mjs build <zip|7z|rar> [archive...] [options]
//   --out-dir DIR     write <archive name>.esidx here (default: next to the archive)
//   --step KIB        output distance between restart points (default 256 for zip, 1024 for 7z and RAR)
//   --min-size MIB    only index Deflate members at least this big (default 8)
//   --add-to FILE     add the index to this manifest (as a streamed "support" file next to the zip)
//   --url URL         with --add-to: the index file's "url" (when it isn't served next to the zip)
//   --quiet
// node tools/emulatorstream/seekindex.mjs build-all <dir> --out-dir DIR [--step KIB] [--archive-step KIB] [--min-size MIB] [--force]
//   indexes every zip, 7z, RAR and split archive under <dir> into the same relative paths under DIR; skips archives
//   whose index is up to date and remembers ones with nothing to index (<archive>.esidx.none).
//   --step is the zip spacing (default 256), --archive-step the 7z/RAR spacing (default 1024)
// node tools/emulatorstream/seekindex.mjs verify <zip> [--index FILE] [--every N]
//   restarts inflating from every Nth restart point (default 1) and checks 4 KiB against the stored CRC
// node tools/emulatorstream/seekindex.mjs info <index>
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { zipIndex } from "./manifest.mjs";
import { isMain } from "./ismain.mjs";
import { build7zIndex, verify7zIndex, info7z, read7zFile, indexableFolders } from "./seekindex7z.mjs";
import { buildRarIndex, verifyRarIndex, infoRar, readRarFile, indexableGroups } from "./seekindexrar.mjs";
import { ARCHIVE_RAR5, MAGIC2 } from "../../data/src/seekindex2.js";
import { archiveKind, volumeParts, isIndexedArchive } from "./volumes.mjs";

export { isIndexedArchive };

export const MAGIC = Buffer.from("ESIDX\0\x01\0", "latin1");
const WIN = 32768;
const CHECK_LEN = 4096;
const HEADER = 24, MEMBER = 32, ENTRY = 32;

// ---------- inflate with block-boundary restart points ----------

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const FAST = 10;

// Canonical Huffman table: fast lookup for codes up to FAST bits, count/symbol walk for longer ones
function huffman(lengths, n) {
    const count = new Uint16Array(16), offs = new Uint16Array(16), symbol = new Uint16Array(n);
    for (let i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
    for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
    const fast = new Int32Array(1 << FAST);
    let code = 0, idx = 0;
    for (let len = 1; len <= FAST; len++) {
        for (let k = 0; k < count[len]; k++, code++, idx++) {
            let rev = 0;
            for (let b = 0; b < len; b++) rev |= ((code >> b) & 1) << (len - 1 - b);
            for (let r = rev; r < (1 << FAST); r += 1 << len) fast[r] = (symbol[idx] << 4) | len;
        }
        code <<= 1;
    }
    return { count, symbol, fast };
}

let FIXED_L = null, FIXED_D = null;
function fixedTables() {
    if (!FIXED_L) {
        const l = new Uint8Array(288);
        l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
        FIXED_L = huffman(l, 288);
        FIXED_D = huffman(new Uint8Array(30).fill(5), 30);
    }
}

/**
 * Inflates `csize` bytes of raw Deflate read through `readIn(pos, buf, len)` (pos relative to the stream start).
 * opts.startBit + opts.window (32 KiB, linear, oldest first) restart at a block boundary.
 * onOut(bytes) gets every output chunk. onBoundary(outPos, inBit, getWindow) is called before each block header.
 * opts.limit stops after that many output bytes. Returns total output bytes.
 */
export function inflateStream(readIn, csize, opts, onOut, onBoundary) {
    fixedTables();
    const CH = 4 << 20;
    const inp = Buffer.alloc(CH);
    let inBase = 0, ip = 0, iend = 0, overrun = 0;
    let bitbuf = 0, bitcnt = 0;
    const OUTCH = 4 << 20;
    const out = new Uint8Array(WIN + OUTCH + 512);
    let op = WIN, flushedAbs = 0, flushFrom = WIN;
    const limit = opts.limit ?? Infinity;
    if (opts.window) out.set(opts.window, 0);
    let startBit = opts.startBit ?? 0;

    const refill = () => {
        inBase += iend; ip = 0;
        const want = Math.min(CH, csize - inBase);
        iend = want > 0 ? readIn(inBase, inp, want) : 0;
        if (iend <= 0) {
            iend = 4; inp.fill(0, 0, 4);
            if ((overrun += 4) > 8) throw new Error("Deflate data ends early");
        }
    };
    const need = (n) => {
        while (bitcnt < n) {
            if (ip >= iend) refill();
            bitbuf |= inp[ip++] << bitcnt;
            bitcnt += 8;
        }
    };
    const bits = (n) => {
        need(n);
        const v = bitbuf & ((1 << n) - 1);
        bitbuf >>>= n; bitcnt -= n;
        return v;
    };
    const decode = (h) => {
        need(15);
        const e = h.fast[bitbuf & ((1 << FAST) - 1)];
        if (e) { const len = e & 15; bitbuf >>>= len; bitcnt -= len; return e >> 4; }
        let code = 0, first = 0, index = 0;
        for (let len = 1; len < 16; len++) {
            code |= (bitbuf >>> (len - 1)) & 1;
            const c = h.count[len];
            if (code - c < first) { bitbuf >>>= len; bitcnt -= len; return h.symbol[index + (code - first)]; }
            index += c; first += c; first <<= 1; code <<= 1;
        }
        throw new Error("bad Huffman code");
    };
    const flush = () => {
        if (op > flushFrom) onOut(out.subarray(flushFrom, op));
        flushedAbs += op - WIN;
        out.copyWithin(0, op - WIN, op);
        op = WIN; flushFrom = WIN;
    };
    const total = () => flushedAbs + (op - WIN);
    const windowNow = () => out.slice(op - WIN, op);

    if (startBit) {
        // refill() continues at inBase + iend, so this starts reading at the byte holding startBit
        inBase = Math.floor(startBit / 8); iend = 0;
        refill();
        const sh = startBit & 7;
        if (sh) { bitbuf = inp[ip++] >>> sh; bitcnt = 8 - sh; }
    }

    for (let final = 0; !final;) {
        if (onBoundary) onBoundary(total(), (inBase + ip) * 8 - bitcnt, windowNow);
        if (total() >= limit) break;
        final = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitbuf >>>= bitcnt & 7; bitcnt -= bitcnt & 7;
            const len = bits(16), nlen = bits(16);
            if ((len ^ 0xffff) !== nlen) throw new Error("bad stored block");
            let left = len;
            while (left && bitcnt) { if (op >= WIN + OUTCH) flush(); out[op++] = bits(8); left--; }
            while (left) {
                if (ip >= iend) refill();
                if (op >= WIN + OUTCH) flush();
                const n = Math.min(left, iend - ip, WIN + OUTCH - op);
                out.set(inp.subarray(ip, ip + n), op);
                ip += n; op += n; left -= n;
            }
            continue;
        }
        let lt, dt;
        if (type === 1) { lt = FIXED_L; dt = FIXED_D; }
        else if (type === 2) {
            const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
            const cl = new Uint8Array(19);
            for (let i = 0; i < hclen; i++) cl[CLORDER[i]] = bits(3);
            const ct = huffman(cl, 19);
            const lens = new Uint8Array(hlit + hdist);
            for (let i = 0; i < hlit + hdist;) {
                const sym = decode(ct);
                if (sym < 16) lens[i++] = sym;
                else {
                    let rep, val = 0;
                    if (sym === 16) { if (!i) throw new Error("bad code lengths"); val = lens[i - 1]; rep = 3 + bits(2); }
                    else if (sym === 17) rep = 3 + bits(3);
                    else rep = 11 + bits(7);
                    if (i + rep > hlit + hdist) throw new Error("bad code lengths");
                    lens.fill(val, i, i + rep); i += rep;
                }
            }
            lt = huffman(lens.subarray(0, hlit), hlit);
            dt = huffman(lens.subarray(hlit), hdist);
        } else throw new Error("bad block type");
        for (;;) {
            if (op >= WIN + OUTCH) flush();
            const sym = decode(lt);
            if (sym < 256) { out[op++] = sym; continue; }
            if (sym === 256) break;
            const li = sym - 257;
            if (li >= 29) throw new Error("bad length symbol");
            const len = LBASE[li] + (LEXT[li] ? bits(LEXT[li]) : 0);
            const ds = decode(dt);
            if (ds >= 30) throw new Error("bad distance symbol");
            const dist = DBASE[ds] + (DEXT[ds] ? bits(DEXT[ds]) : 0);
            if (dist > op) throw new Error("distance too far back");
            let from = op - dist;
            for (let k = 0; k < len; k++) out[op++] = out[from++];
        }
    }
    flush();
    return flushedAbs;
}

// ---------- build ----------

const ringOf = (lin, outPos) => {
    // DOSBox Pure keeps its 32 KiB window as a ring: byte at output position p lives at p & 32767
    const ring = new Uint8Array(WIN), s = outPos & (WIN - 1);
    ring.set(lin.subarray(0, WIN - s), s);
    ring.set(lin.subarray(WIN - s), 0);
    return ring;
};

function memberReader(fd, dataOffset) {
    return (pos, buf, len) => fs.readSync(fd, buf, 0, len, dataOffset + pos);
}

export const DEFAULT_STEP_KIB = 256, DEFAULT_MIN_SIZE_MIB = 8;

// Deflate members big enough to get restart points (reads only the zip's central directory)
export function indexableMembers(zipFile, minSizeMiB = DEFAULT_MIN_SIZE_MIB) {
    const minSize = minSizeMiB * 1048576;
    return zipIndex(zipFile).entries.filter((e) => e.method === 8 && e.size >= minSize && e.size < 2 ** 32 && e.csize < 2 ** 32);
}

export function buildIndex(zipFile, outFile, o = {}) {
    const step = (o.stepKiB ?? DEFAULT_STEP_KIB) * 1024;
    const zsize = fs.statSync(zipFile).size;
    const members = indexableMembers(zipFile, o.minSizeMiB ?? DEFAULT_MIN_SIZE_MIB);
    if (!members.length) return null;
    const maxCount = (m) => Math.ceil(m.size / step) + 2;
    let entriesOfs = HEADER + members.length * MEMBER;
    const layout = members.map((m) => { const at = entriesOfs; entriesOfs += maxCount(m) * ENTRY; return at; });
    const tmp = outFile + ".tmp";
    const fd = fs.openSync(zipFile, "r"), wfd = fs.openSync(tmp, "w");
    const stats = [];
    // o.onProgress(done, total): uncompressed bytes inflated so far, at most every 250 ms
    const totalBytes = members.reduce((n, m) => n + m.size, 0);
    let doneBefore = 0, lastReport = 0;
    const report = (done) => {
        const now = Date.now();
        if (o.onProgress && now - lastReport >= 250) { lastReport = now; o.onProgress(done, totalBytes); }
    };
    try {
        let blobPos = entriesOfs;
        const head = Buffer.alloc(HEADER + members.length * MEMBER);
        MAGIC.copy(head, 0);
        head.writeBigUInt64LE(BigInt(zsize), 8);
        head.writeUInt32LE(members.length, 16);
        head.writeUInt32LE(step, 20);
        members.forEach((m, mi) => {
            const t0 = Date.now();
            const pts = [];
            let crc = 0, lastOut = 0;
            const pendingChecks = [];
            let produced = 0;
            const onOut = (chunk) => {
                crc = zlib.crc32(chunk, crc);
                // CRC of the first CHECK_LEN bytes after each restart point (for verify)
                const chunkStart = produced;
                produced += chunk.length;
                report(doneBefore + produced);
                for (const p of pendingChecks) {
                    if (p.done) continue;
                    const a = Math.max(p.from, chunkStart), b = Math.min(p.from + CHECK_LEN, produced);
                    if (b > a) { p.crc = zlib.crc32(chunk.subarray(a - chunkStart, b - chunkStart), p.crc); p.got += b - a; }
                    if (p.got >= CHECK_LEN || p.from + p.got >= m.size) p.done = true;
                }
                while (pendingChecks.length && pendingChecks[0].done) pendingChecks.shift();
            };
            const onBoundary = (outPos, inBit, getWindow) => {
                if (outPos === 0 || outPos >= m.size || outPos - lastOut < step || pts.length >= maxCount(m)) return;
                lastOut = outPos;
                const ring = ringOf(getWindow(), outPos);
                let blob = zlib.deflateRawSync(ring, { level: 9 });
                let clen = blob.length;
                if (clen >= WIN) { blob = Buffer.from(ring); clen = 0; }
                fs.writeSync(wfd, blob, 0, blob.length, blobPos);
                const pt = { out: outPos, clen, inBit, blobOfs: blobPos, check: { from: outPos, crc: 0, got: 0, done: false } };
                pendingChecks.push(pt.check);
                pts.push(pt);
                blobPos += blob.length;
            };
            const total = inflateStream(memberReader(fd, m.dataOffset), m.csize, {}, onOut, onBoundary);
            const crcHex = (crc >>> 0).toString(16).padStart(8, "0");
            if (total !== m.size || crcHex !== m.crc32) throw new Error(`${m.name}: inflate check failed (size ${total}/${m.size}, crc ${crcHex}/${m.crc32})`);
            const eb = Buffer.alloc(pts.length * ENTRY);
            pts.forEach((p, i) => {
                eb.writeUInt32LE(p.out, i * ENTRY);
                eb.writeUInt32LE(p.clen, i * ENTRY + 4);
                eb.writeBigUInt64LE(BigInt(p.inBit), i * ENTRY + 8);
                eb.writeBigUInt64LE(BigInt(p.blobOfs), i * ENTRY + 16);
                eb.writeUInt32LE(p.check.crc >>> 0, i * ENTRY + 24);
                eb.writeUInt32LE(p.check.got, i * ENTRY + 28);
            });
            if (eb.length) fs.writeSync(wfd, eb, 0, eb.length, layout[mi]);
            const mo = HEADER + mi * MEMBER;
            head.writeBigUInt64LE(BigInt(m.dataOffset), mo);
            head.writeUInt32LE(m.csize, mo + 8);
            head.writeUInt32LE(m.size, mo + 12);
            head.writeUInt32LE(parseInt(m.crc32, 16), mo + 16);
            head.writeUInt32LE(pts.length, mo + 20);
            head.writeBigUInt64LE(BigInt(layout[mi]), mo + 24);
            doneBefore += m.size;
            const secs = (Date.now() - t0) / 1000;
            stats.push({ name: m.name, size: m.size, points: pts.length, seconds: +secs.toFixed(1) });
            if (!o.quiet) console.error(`  ${m.name}: ${pts.length} points, ${(m.size / 1048576).toFixed(0)} MB in ${secs.toFixed(1)} s`);
        });
        fs.writeSync(wfd, head, 0, head.length, 0);
        fs.ftruncateSync(wfd, blobPos);
    } finally {
        fs.closeSync(fd); fs.closeSync(wfd);
    }
    fs.renameSync(tmp, outFile);
    return { file: outFile, size: fs.statSync(outFile).size, zipSize: zsize, members: stats };
}

// ---------- read / verify ----------

export function readIndex(file) {
    const b = fs.readFileSync(file);
    if (b.length < HEADER || !b.subarray(0, 8).equals(MAGIC)) throw new Error("not a seek index (bad magic)");
    const zipSize = Number(b.readBigUInt64LE(8)), count = b.readUInt32LE(16), step = b.readUInt32LE(20);
    const members = [];
    for (let i = 0; i < count; i++) {
        const o = HEADER + i * MEMBER;
        const m = {
            dataOffset: Number(b.readBigUInt64LE(o)), csize: b.readUInt32LE(o + 8), size: b.readUInt32LE(o + 12),
            crc32: b.readUInt32LE(o + 16).toString(16).padStart(8, "0"), count: b.readUInt32LE(o + 20),
            entriesOfs: Number(b.readBigUInt64LE(o + 24)), points: []
        };
        for (let k = 0; k < m.count; k++) {
            const e = m.entriesOfs + k * ENTRY;
            m.points.push({
                out: b.readUInt32LE(e), clen: b.readUInt32LE(e + 4), inBit: Number(b.readBigUInt64LE(e + 8)),
                blobOfs: Number(b.readBigUInt64LE(e + 16)), checkCrc: b.readUInt32LE(e + 24), checkLen: b.readUInt32LE(e + 28)
            });
        }
        members.push(m);
    }
    return { zipSize, step, members, bytes: b };
}

export function windowOf(idx, p) {
    const blob = idx.bytes.subarray(p.blobOfs, p.blobOfs + (p.clen || WIN));
    const ring = p.clen ? zlib.inflateRawSync(blob) : blob;
    if (ring.length !== WIN) throw new Error("bad window blob");
    // back to linear (oldest first) for inflateStream
    const s = p.out & (WIN - 1), lin = new Uint8Array(WIN);
    lin.set(ring.subarray(s), 0);
    lin.set(ring.subarray(0, s), WIN - s);
    return lin;
}

export function verifyIndex(zipFile, indexFile, every = 1) {
    const idx = readIndex(indexFile);
    if (idx.zipSize !== fs.statSync(zipFile).size) throw new Error("index was built for a different zip (size)");
    const fd = fs.openSync(zipFile, "r");
    let checked = 0, failed = 0;
    try {
        for (const m of idx.members) {
            for (let k = 0; k < m.points.length; k += every) {
                const p = m.points[k];
                let crc = 0, got = 0;
                inflateStream(memberReader(fd, m.dataOffset), m.csize, { startBit: p.inBit, window: windowOf(idx, p), limit: p.out + CHECK_LEN }, (chunk) => {
                    const n = Math.min(chunk.length, p.checkLen - got);
                    if (n > 0) { crc = zlib.crc32(chunk.subarray(0, n), crc); got += n; }
                });
                checked++;
                if (got !== p.checkLen || (crc >>> 0) !== p.checkCrc) { failed++; console.error(`  FAIL member @${m.dataOffset} point ${k} (out ${p.out})`); }
            }
        }
    } finally { fs.closeSync(fd); }
    return { checked, failed };
}

// ---------- up-to-date checks (auto-indexer, build-all) ----------

const statOrNull = (f) => { try { return fs.statSync(f); } catch { return null; } };

// Size and newest mtime of an archive, all parts of a split one together; null when it isn't there
export function archiveStat(file) {
    const st = statOrNull(file);
    if (!st || !st.isFile()) return null;
    const parts = archiveKind(file) ? volumeParts(file) : null;
    if (!parts || parts.length < 2) return { size: st.size, mtimeMs: st.mtimeMs };
    let size = 0, mtimeMs = 0;
    for (const p of parts) {
        const s = fs.statSync(p);
        size += s.size;
        mtimeMs = Math.max(mtimeMs, s.mtimeMs);
    }
    return { size, mtimeMs };
}

// Archive size stored in a v1 (zip) or v2 (7z/RAR) index header, -1 when it isn't an index
function headerZipSize(indexFile) {
    const fd = fs.openSync(indexFile, "r");
    try {
        const b = Buffer.alloc(HEADER);
        if (fs.readSync(fd, b, 0, HEADER, 0) < HEADER) return -1;
        if (!b.subarray(0, 8).equals(MAGIC) && !b.subarray(0, 8).equals(Buffer.from(MAGIC2))) return -1;
        return Number(b.readBigUInt64LE(8));
    } finally { fs.closeSync(fd); }
}

/**
 * "fresh" = index matches the archive (size in the header, written after the archive), "none" = the archive was
 * checked and has nothing to index (marker <index>.none), "missing" = build one, "nozip" = the archive doesn't exist
 */
export function indexState(zipFile, indexFile) {
    const zst = archiveStat(zipFile);
    if (!zst) return "nozip";
    const ist = statOrNull(indexFile);
    if (ist && ist.mtimeMs >= zst.mtimeMs && headerZipSize(indexFile) === zst.size) return "fresh";
    try {
        const n = JSON.parse(fs.readFileSync(indexFile + ".none", "utf8"));
        if (n.zipSize === zst.size && n.zipMtimeMs === Math.floor(zst.mtimeMs)) return "none";
    } catch { /* no marker */ }
    return "missing";
}

/**
 * Uncompressed bytes an index build would decode: { count, total } (count 0 = nothing to index). Reads only the
 * archive's directory.
 */
export async function indexWork(file, minSizeMiB = DEFAULT_MIN_SIZE_MIB) {
    const kind = archiveKind(file);
    if (kind === "7z") {
        const idx = await read7zFile(file);
        const fs7 = idx ? indexableFolders(idx, minSizeMiB) : [];
        return { count: fs7.length, total: fs7.reduce((n, { f }) => n + f.unpackSize, 0) };
    }
    if (kind === "rar") {
        const idx = await readRarFile(file);
        const gs = idx ? indexableGroups(idx, minSizeMiB) : [];
        return { count: gs.length, total: gs.reduce((n, g) => n + g.entries.reduce((k, e) => k + e.size, 0), 0) };
    }
    const ms = indexableMembers(file, minSizeMiB);
    return { count: ms.length, total: ms.reduce((n, m) => n + m.size, 0) };
}

// Builds a zip (v1), 7z or RAR5 (v2) index; null when there is nothing to index
export async function buildAnyIndex(file, outFile, o = {}) {
    const kind = archiveKind(file);
    const opts = { ...o, stepKiB: kind ? o.archiveStepKiB ?? o.stepKiB : o.stepKiB };
    if (kind === "7z") return build7zIndex(file, outFile, opts);
    if (kind === "rar") return buildRarIndex(file, outFile, opts);
    return buildIndex(file, outFile, opts);
}

// Builds the index, or writes the "nothing to index" marker. Creates the output folder.
export async function buildOrMark(zipFile, indexFile, o = {}) {
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    const zst = archiveStat(zipFile);
    if (!zst) throw new Error("archive not found");
    const r = await buildAnyIndex(zipFile, indexFile, o);
    if (r) { fs.rmSync(indexFile + ".none", { force: true }); return r; }
    markNone(zipFile, indexFile, zst);
    return null;
}

// Writes the "nothing to index" marker for an archive
export function markNone(zipFile, indexFile, zst = archiveStat(zipFile)) {
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.rmSync(indexFile, { force: true });
    fs.writeFileSync(indexFile + ".none", JSON.stringify({ zipSize: zst.size, zipMtimeMs: Math.floor(zst.mtimeMs) }) + "\n");
}

function* archivesUnder(dir, rel = "") {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const r = rel ? rel + "/" + d.name : d.name;
        if (d.isDirectory()) yield* archivesUnder(dir, r);
        else if (d.isFile() && isIndexedArchive(d.name)) yield r;
    }
}

export async function buildAll(dir, outDir, o = {}) {
    const counts = { built: 0, fresh: 0, none: 0, failed: 0 };
    for (const rel of archivesUnder(dir)) {
        const zip = path.join(dir, rel), idx = path.join(outDir, rel + ".esidx");
        const state = o.force ? "missing" : indexState(zip, idx);
        if (state === "fresh" || state === "none") { counts[state]++; continue; }
        const t0 = Date.now();
        try {
            if (!(await indexWork(zip, o.minSizeMiB ?? DEFAULT_MIN_SIZE_MIB)).count) { markNone(zip, idx); counts.none++; continue; }
            const r = await buildOrMark(zip, idx, { ...o, quiet: true });
            if (!r) { counts.none++; continue; }
            counts.built++;
            if (!o.quiet) console.log(`${rel}: ${(r.size / 1048576).toFixed(1)} MB index (${(r.size / r.zipSize * 100).toFixed(1)} %), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        } catch (e) {
            counts.failed++;
            fs.rmSync(idx + ".tmp", { force: true });
            console.error(`${rel}: ${e.message}`);
        }
    }
    return counts;
}

// ---------- manifest ----------

export function addToManifest(manifestFile, zipPathInManifest, indexFile, url) {
    const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    const zp = zipPathInManifest ?? m.files.find((f) => /\.zip$/i.test(f.path))?.path;
    if (!zp) throw new Error("no zip in the manifest");
    const p = zp + ".esidx";
    if (!m.boot) m.boot = zp;
    m.files = m.files.filter((f) => f.path !== p);
    const entry = { path: p, size: fs.statSync(indexFile).size, role: "support", stream: true };
    if (url) entry.url = url;
    m.files.push(entry);
    fs.writeFileSync(manifestFile, JSON.stringify(m, null, 2) + "\n");
    return entry;
}

// ---------- CLI ----------

function parseArgs(argv) {
    const o = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--")) { o._.push(a); continue; }
        const k = a.slice(2);
        if (["quiet", "force"].includes(k)) o[k] = true;
        else o[k] = argv[++i];
    }
    return o;
}

async function main(argv) {
    const [cmd, ...rest] = argv;
    const o = parseArgs(rest);
    if (cmd === "build") {
        if (!o._.length) throw new Error("build: no archive given");
        for (const z of o._) {
            const out = path.join(o["out-dir"] ?? path.dirname(z), path.basename(z) + ".esidx");
            if (o["out-dir"]) fs.mkdirSync(o["out-dir"], { recursive: true });
            const t0 = Date.now();
            if (!o.quiet) console.error(path.basename(z));
            const opts = { stepKiB: o.step ? +o.step : undefined, minSizeMiB: o["min-size"] ? +o["min-size"] : undefined, mergeGap: o["merge-gap"] ? +o["merge-gap"] : undefined, quiet: o.quiet };
            const is7z = archiveKind(z) === "7z", isRar = archiveKind(z) === "rar";
            const r = is7z ? await build7zIndex(z, out, opts) : isRar ? await buildRarIndex(z, out, opts) : buildIndex(z, out, opts);
            if (!r) { console.error(`  no ${is7z ? "LZMA/LZMA2 folder" : isRar ? "compressed RAR5 file or solid group" : "Deflate member"} ≥ ${o["min-size"] ?? DEFAULT_MIN_SIZE_MIB} MiB, no index written`); continue; }
            console.log(`${out}: ${(r.size / 1048576).toFixed(1)} MB (${(r.size / r.zipSize * 100).toFixed(1)} % of the archive), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
            if (o["add-to"]) addToManifest(o["add-to"], null, out, o.url);
        }
    } else if (cmd === "build-all") {
        if (o._.length !== 1 || !o["out-dir"]) throw new Error("build-all: give one folder and --out-dir");
        const t0 = Date.now();
        const c = await buildAll(o._[0], o["out-dir"], { stepKiB: o.step ? +o.step : undefined, archiveStepKiB: o["archive-step"] ? +o["archive-step"] : undefined, minSizeMiB: o["min-size"] ? +o["min-size"] : undefined, force: o.force, quiet: o.quiet });
        console.log(`${c.built} built, ${c.fresh} already up to date, ${c.none} with nothing to index, ${c.failed} failed (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
        if (c.failed) process.exitCode = 1;
    } else if (cmd === "verify") {
        const z = o._[0];
        const every = o.every ? +o.every : 1;
        const r = archiveKind(z) === "7z" ? await verify7zIndex(z, o.index ?? z + ".esidx", every) : archiveKind(z) === "rar" ? await verifyRarIndex(z, o.index ?? z + ".esidx", every) : verifyIndex(z, o.index ?? z + ".esidx", every);
        console.log(`${r.checked} restart points checked, ${r.failed} failed`);
        if (r.failed) process.exitCode = 1;
    } else if (cmd === "info") {
        const head = Buffer.alloc(20);
        const ifd = fs.openSync(o._[0], "r");
        fs.readSync(ifd, head, 0, 20, 0);
        fs.closeSync(ifd);
        if (head[6] === 2 && head.readUInt32LE(16) === ARCHIVE_RAR5) { console.log(JSON.stringify(infoRar(o._[0]), null, 2)); return; }
        if (head[6] === 2) { console.log(JSON.stringify(info7z(o._[0]), null, 2)); return; }
        const idx = readIndex(o._[0]);
        console.log(JSON.stringify({ zipSize: idx.zipSize, step: idx.step, members: idx.members.map((m) => ({ dataOffset: m.dataOffset, csize: m.csize, size: m.size, crc32: m.crc32, points: m.count })) }, null, 2));
    } else {
        console.error("usage: seekindex.mjs build <zip>... [--out-dir DIR] [--step KIB] [--min-size MIB] [--add-to MANIFEST] [--url URL]\n       seekindex.mjs build-all <dir> --out-dir DIR [--step KIB] [--archive-step KIB] [--min-size MIB] [--force]\n       seekindex.mjs verify <zip> [--index FILE] [--every N]\n       seekindex.mjs info <index>");
        process.exitCode = 2;
    }
}

if (isMain(import.meta.url)) {
    main(process.argv.slice(2)).catch((e) => { console.error("error:", e.message); process.exitCode = 1; });
}
