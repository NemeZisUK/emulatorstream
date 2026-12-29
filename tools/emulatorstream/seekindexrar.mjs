// Seek index v2 for RAR5 archives: decoder checkpoints + a shared history pool (docs/seek-index-v2.md).
// Checkpoints never fall inside a filter block, so the output between two of them can be filtered on its own.
// The archive is only read, never written.
import fs from "node:fs";
import zlib from "node:zlib";
import { readRar5Index, rarListCrc, rarGroups, rarSegments } from "../../data/src/archiverar.js";
import { ArchiveFile } from "./volumes.mjs";
import { Rar5Stream, Rar5Output, applyFilters, KIND_RAR5 } from "../../data/src/rar5stream.js";
import { ARCHIVE_RAR5, encodeBlockList } from "../../data/src/seekindex2.js";
import { PoolFile, GranuleMap, mergeReads, writeIndex2, read7zSeekIndex, poolReader, pointHistory, pointState, DEFAULT_MERGE_GAP } from "./seekindex7z.mjs";

export const DEFAULT_STEP_KIB_RAR = 1024;
const CHECK_LEN = 4096;
const WINDOW = 16 << 20;
// Ring room beyond the dictionary: one step plus the longest stretch spent leaving a filter block
const SEGMENT_SLACK = 16 << 20;
// Packed bytes past the next checkpoint a restart reads (block header + tables look-ahead)
export const RAR_IN_PAD = 2048;

const crcHex = (v) => (v >>> 0).toString(16).padStart(8, "0");

// Member index of a RAR5 file (or all volumes of a split one, from .part1.rar) plus its size
export async function readRarFile(file) {
    const af = new ArchiveFile(file);
    try {
        const idx = await readRar5Index(async (start, len) => af.bytes(start, len), af.size, af.parts.length > 1 ? { volumes: af.sizes } : {});
        return idx ? { ...idx, size: af.size } : null;
    } finally {
        af.close();
    }
}

// Groups that get checkpoints: at least minSizeMiB unpacked
export function indexableGroups(idx, minSizeMiB) {
    const min = minSizeMiB * 1048576;
    return rarGroups(idx.entries).filter((g) => g.entries.reduce((n, e) => n + e.size, 0) >= min);
}

// Reads packed bytes [from, from + len) of a group: its members' data areas back to back
export function groupPackedReader(af, entries) {
    const segs = [];
    let p = 0;
    for (const e of entries) for (const [ofs, len] of rarSegments(e)) { segs.push([p, ofs, len]); p += len; }
    return (from, len) => {
        const out = Buffer.alloc(len);
        for (const [gp, ao, cs] of segs) {
            const a = Math.max(from, gp), b = Math.min(from + len, gp + cs);
            if (b > a) af.read(out, a - from, b - a, ao + (a - gp));
        }
        return new Uint8Array(out.buffer, out.byteOffset, len);
    };
}

const groupFiles = (entries) => entries.map((e) => ({ csize: e.csize, size: e.size }));

// Decodes until total >= target, refilling the input window whenever the decoder runs dry
function runTo(dec, target, readPacked) {
    while (dec.total < target) {
        dec.decodeTo(target);
        if (!dec.starved) break;
        const len = Math.min(dec.packSize - dec.ip, WINDOW);
        if (len <= 0) throw new Error("RAR data ended early");
        dec.setInput(readPacked(dec.ip, len), dec.ip);
    }
}

function buildGroup(af, g, step, pool, mergeGap, onBytes) {
    const entries = g.entries, files = groupFiles(entries);
    const readPacked = groupPackedReader(af, entries);
    const dec = new Rar5Stream(files, entries[0].dictSize, { version: entries[0].version, extra: step + SEGMENT_SLACK });
    const output = new Rar5Output(dec);
    const size = dec.size;
    let fi = 0, fcrc = 0, produced = 0;
    const pending = [];
    const emit = () => {
        const chunk = output.pull();
        if (!chunk.length) return;
        const s = produced;
        produced += chunk.length;
        if (onBytes) onBytes(chunk.length);
        let off = 0, at = 0;
        for (let k = 0; k < fi; k++) at += entries[k].size;
        while (off < chunk.length && fi < entries.length) {
            const e = entries[fi], abs = s + off;
            if (abs < at) { off = Math.min(chunk.length, at - s); continue; }
            const end = at + e.size, take = Math.min(chunk.length - off, end - abs);
            fcrc = zlib.crc32(chunk.subarray(off, off + take), fcrc);
            off += take;
            if (abs + take === end) {
                if (e.crc32 && crcHex(fcrc) !== e.crc32) throw new Error(`${e.name}: CRC mismatch (${crcHex(fcrc)}, expected ${e.crc32})`);
                fi++;
                at = end;
                fcrc = 0;
            }
        }
        for (const p of pending) {
            const a = Math.max(p.from, s), b = Math.min(p.from + p.len, produced);
            if (b > a) { p.crc = zlib.crc32(chunk.subarray(a - s, b - s), p.crc); p.got += b - a; }
        }
        while (pending.length && pending[0].got >= pending[0].len) pending.shift();
        dec.dropFilters(produced);
    };
    const ranges = new GranuleMap(dec.rs);
    const points = [];
    let current = null, lastOut = 0;
    const poolBefore = pool.size;
    let filtersSeen = 0, longest = 0;
    const finish = (cp) => {
        const blocks = new Set();
        for (const [a, b] of mergeReads(dec.track, mergeGap)) ranges.add(a, b, dec, pool, blocks);
        cp.blocks = encodeBlockList([...blocks].sort((x, y) => x - y));
    };
    const mark = () => {
        if (current) finish(current);
        const raw = dec.exportState();
        current = { out: dec.total, in: dec.ip, state: zlib.deflateRawSync(raw, { level: 9 }), stateRaw: raw.length, check: { from: dec.total, len: Math.min(CHECK_LEN, size - dec.total), crc: 0, got: 0 } };
        pending.push(current.check);
        points.push(current);
        dec.trackBelow = dec.total;
        dec.track = [];
        lastOut = dec.total;
    };
    while (dec.total < size) {
        const target = Math.min(size, lastOut + step);
        const n0 = dec.filters.length;
        runTo(dec, target, readPacked);
        // Move on to the first symbol boundary outside every filter block
        for (let end = dec.insideFilter(); end && dec.total < size; end = dec.insideFilter()) runTo(dec, end, readPacked);
        filtersSeen += Math.max(0, dec.filters.length - n0);
        longest = Math.max(longest, dec.total - lastOut);
        if (dec.total - lastOut > step + SEGMENT_SLACK) throw new Error("stretch between checkpoints too long for the ring");
        emit();
        if (dec.total < size) mark();
    }
    emit();
    if (current) finish(current);
    pool.padToBlock();
    if (produced !== size) throw new Error(`group at member ${g.first}: produced ${produced} of ${size} bytes`);
    if (fi < entries.length && entries.slice(fi).some((e) => e.size > 0)) throw new Error(`group at member ${g.first}: ${entries.length - fi} file(s) not checked`);
    let maxSegment = 0, prev = 0;
    for (const p of points) { maxSegment = Math.max(maxSegment, p.out - prev); prev = p.out; }
    maxSegment = Math.max(maxSegment, size - prev);
    const extra = zlib.deflateRawSync(Buffer.from(JSON.stringify({ files: files.map((f) => [f.csize, f.size]) })), { level: 9 });
    return {
        packOffset: entries[0].dataOffset, packSize: dec.packSize, unpackSize: size, folder: g.first, kind: KIND_RAR5,
        dictSize: entries[0].dictSize, propsByte: entries[0].version, points, maxSegment, poolBytes: pool.size - poolBefore,
        extra, files: entries.length
    };
}

/**
 * Builds a v2 index for a RAR5 archive. Returns null when no file / solid group is big enough, else stats.
 * o = { stepKiB (default 1024), minSizeMiB (default 8), quiet, onProgress(done, total) }
 */
export async function buildRarIndex(archive, outFile, o = {}) {
    const step = (o.stepKiB ?? DEFAULT_STEP_KIB_RAR) * 1024;
    const idx = await readRarFile(archive);
    if (!idx) throw new Error("not a RAR5 archive that can be indexed (RAR4, encrypted headers, volumes or damaged)");
    const groups = indexableGroups(idx, o.minSizeMiB ?? 8);
    if (!groups.length) return null;
    const tmp = outFile + ".tmp";
    const pool = new PoolFile(outFile + ".pool.tmp");
    const af = new ArchiveFile(archive);
    const streams = [];
    const totalBytes = groups.reduce((n, g) => n + g.entries.reduce((m, e) => m + e.size, 0), 0);
    let done = 0, lastReport = 0;
    const onBytes = (n) => {
        done += n;
        const now = Date.now();
        if (o.onProgress && now - lastReport >= 250) { lastReport = now; o.onProgress(done, totalBytes); }
    };
    try {
        for (const g of groups) {
            const t0 = Date.now();
            const s = buildGroup(af, g, step, pool, o.mergeGap ?? DEFAULT_MERGE_GAP, onBytes);
            s.seconds = (Date.now() - t0) / 1000;
            streams.push(s);
            if (!o.quiet) console.error(`  ${g.entries.length > 1 ? "solid group" : "file"} ${g.entries[0].name}${g.entries.length > 1 ? ` (+${g.entries.length - 1})` : ""}: ${s.points.length} checkpoints, ${(s.unpackSize / 1048576).toFixed(0)} MB in ${s.seconds.toFixed(1)} s, history ${(s.poolBytes / 1048576).toFixed(1)} MB`);
        }
        writeIndex2(tmp, { archiveSize: idx.size, kind: ARCHIVE_RAR5, headerCrc: rarListCrc(idx.entries), step }, streams, pool);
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
        members: streams.map((s) => ({ name: idx.entries[s.folder].name + (s.files > 1 ? ` (+${s.files - 1})` : ""), size: s.unpackSize, points: s.points.length, seconds: +s.seconds.toFixed(1), history: s.poolBytes }))
    };
}

// File list of a stream ([[csize, size], …]) from its extra blob
export function rarStreamFiles(bytes, s) {
    const at = s.pointsOfs + s.count * 56;
    return JSON.parse(zlib.inflateRawSync(bytes.subarray(at, at + s.crc)).toString()).files.map(([csize, size]) => ({ csize, size }));
}

/**
 * Restarts from every Nth checkpoint and decodes up to the next one: the filtered output must match a straight
 * decode and finish exactly at the next checkpoint's input offset. Returns { checked, failed }.
 */
export async function verifyRarIndex(archive, indexFile, every = 1, o = {}) {
    const arc = await readRarFile(archive);
    if (!arc) throw new Error("not a RAR5 archive that can be read");
    const idx = read7zSeekIndex(indexFile);
    if (idx.kind !== ARCHIVE_RAR5 || idx.archiveSize !== arc.size || idx.headerCrc !== rarListCrc(arc.entries)) throw new Error("index was built for a different archive");
    const pool = poolReader(idx);
    const af = new ArchiveFile(archive);
    const groups = rarGroups(arc.entries);
    let checked = 0, failed = 0;
    try {
        for (const s of idx.streams) {
            const g = groups.find((x) => x.first === s.folder);
            const files = rarStreamFiles(idx.bytes, s);
            if (!g || g.entries.length !== files.length || g.entries.some((e, i) => e.csize !== files[i].csize || e.size !== files[i].size)) throw new Error(`stream at member ${s.folder}: members don't match the archive`);
            const readPacked = groupPackedReader(af, g.entries);
            const opts = { version: s.propsByte, extra: s.maxSegment };
            const ends = s.points.map((p) => p.out).concat([s.unpackSize]);
            // Straight decode: CRC of every filtered stretch between checkpoints
            const seg = [];
            {
                const dec = new Rar5Stream(files, s.dictSize, { ...opts, extra: s.maxSegment + SEGMENT_SLACK });
                const out = new Rar5Output(dec);
                let k = 0, crc = 0, pos = 0;
                const take = (chunk) => {
                    let off = 0;
                    while (off < chunk.length) {
                        const n = Math.min(chunk.length - off, ends[k] - pos);
                        crc = zlib.crc32(chunk.subarray(off, off + n), crc);
                        off += n; pos += n;
                        if (pos === ends[k]) { seg.push(crc >>> 0); crc = 0; k++; }
                    }
                };
                while (dec.total < s.unpackSize) {
                    runTo(dec, Math.min(s.unpackSize, dec.total + (4 << 20)), readPacked);
                    take(out.pull());
                    dec.dropFilters(out.produced);
                }
                take(out.pull());
                if (seg.length !== ends.length) throw new Error(`stream at member ${s.folder}: straight decode gave ${seg.length} of ${ends.length} stretches`);
            }
            for (let k = 0; k < s.points.length; k += every) {
                const p = s.points[k], next = s.points[k + 1];
                const end = next ? next.out : s.unpackSize;
                const d = new Rar5Stream(files, s.dictSize, opts);
                let ok = true;
                try {
                    d.importState(pointState(idx, p), p.out, p.in, pointHistory(idx, p, pool, d.rs));
                    const inEnd = next ? Math.min(s.packSize, next.in + RAR_IN_PAD) : s.packSize;
                    d.setInput(readPacked(p.in, inEnd - p.in), p.in);
                    runTo(d, end, readPacked);
                    const out = d.copyOut(p.out, end);
                    applyFilters(out, p.out, d.filters);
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

export function infoRar(file) {
    const idx = read7zSeekIndex(file);
    return {
        version: 2, archiveSize: idx.archiveSize, kind: "rar5", step: idx.step, poolBlocks: idx.blockCount,
        streams: idx.streams.map((s) => ({ member: s.folder, files: rarStreamFiles(idx.bytes, s).length, packSize: s.packSize, unpackSize: s.unpackSize, dictSize: s.dictSize, checkpoints: s.count }))
    };
}
