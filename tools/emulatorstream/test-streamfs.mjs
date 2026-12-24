#!/usr/bin/env node
// Tests for data/src/streamfs.js (block cache, block reads, read-ahead, errors, FS node) against the dev server.
// Node has no synchronous XHR, so the sync GET runs in a worker and the test thread waits with Atomics.wait.
// Usage: node tools/emulatorstream/test-streamfs.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-streamfs-"));
globalThis.document = { baseURI: "http://127.0.0.1/" };
const { EJS_Stream } = await import("../../data/src/stream.js");
const { EJS_BlockCache, EJS_StreamFile, EJS_LazyFile, mountStreamFile } = await import("../../data/src/streamfs.js");

let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const bytes = (n, seed) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed + (i >> 9)) & 255; return b; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const kindOf = (fn) => { try { fn(); return "no error"; } catch (e) { return e.kind || e.message; } };

// ---------- sync GET through a worker ----------
// Shared buffer layout: [0..16) control ints, [16..272) Content-Range text, [272..) body
const sab = new SharedArrayBuffer(272 + 8 * 1024 * 1024);
const ctl = new Int32Array(sab, 0, 4);
const worker = new Worker(`
const { parentPort, workerData: sab } = require("node:worker_threads");
const ctl = new Int32Array(sab, 0, 4);
const hdr = new Uint8Array(sab, 16, 256);
const body = new Uint8Array(sab, 272);
parentPort.on("message", async ({ url, headers }) => {
    let status = 0, n = 0, h = 0;
    try {
        const res = await fetch(url, { headers, cache: "no-store" });
        status = res.status;
        const cr = new TextEncoder().encode(res.headers.get("content-range") || "");
        hdr.set(cr); h = cr.length;
        const buf = new Uint8Array(await res.arrayBuffer());
        body.set(buf);
        n = buf.length;
    } catch (e) { status = 0; }
    ctl[1] = status; ctl[2] = n; ctl[3] = h;
    Atomics.store(ctl, 0, 1);
    Atomics.notify(ctl, 0);
});`, { eval: true, workerData: sab });
let syncCalls = [];
function syncGetWithRange(url, headers) {
    syncCalls.push(headers.Range);
    Atomics.store(ctl, 0, 0);
    worker.postMessage({ url, headers });
    Atomics.wait(ctl, 0, 0);
    const status = ctl[1];
    const contentRange = new TextDecoder().decode(new Uint8Array(sab, 16, ctl[3]).slice()) || null;
    const body = new Uint8Array(sab, 272, ctl[2]).slice();
    return { status, header: (name) => (name.toLowerCase() === "content-range" ? contentRange : null), bytes: status ? body : null };
}

// ---------- fixtures ----------
const BS = 65536;
const big = bytes(BS * 40 + 777, 3);
fs.mkdirSync(path.join(tmp, "g"), { recursive: true });
fs.writeFileSync(path.join(tmp, "g/disc.bin"), big);
fs.writeFileSync(path.join(tmp, "g/disc2.bin"), big);
const manifest = (base) => ({ emulatorstream: 1, base, blockSize: BS, boot: "disc.bin", files: [{ path: "disc.bin", size: big.length }, { path: "disc2.bin", size: big.length }] });

async function withServer(port, extra, fn) {
    const p = spawn(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port), "--root", tmp, "--games", tmp, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { p.stdout.once("data", res); p.once("exit", (c) => rej(new Error(`dev server exited ${c}`))); });
    try { return await fn(`http://127.0.0.1:${port}/games/g/`); } finally { p.kill(); }
}
const readAt = (sf, pos, len) => { const out = new Uint8Array(len); const n = sf.read(pos, out, len); return out.subarray(0, n); };

// ---------- block cache ----------
{
    const c = new EJS_BlockCache(10);
    c.put("a", new Uint8Array(4)); c.put("b", new Uint8Array(4));
    c.get("a");
    c.put("c", new Uint8Array(4));
    eq([c.has("a"), c.has("b"), c.has("c"), c.bytes, c.evicted], [true, false, true, 8, 1], "LRU evicts least recently used");
    c.put("a", new Uint8Array(2));
    eq(c.bytes, 6, "replace updates byte count");
    c.put("big", new Uint8Array(50));
    eq([c.map.size, c.has("big")], [1, true], "oversized block kept alone");
    eq(new EJS_BlockCache(0).limit, 64 * 1024 * 1024, "default 64 MiB");
}

// ---------- reads ----------
await withServer(8793, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const cache = new EJS_BlockCache(64 * 1024 * 1024);
    const sf = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: BS });
    ok(sf !== null, "open with Range server");
    eq([sf.blocks, sf.stats.aheadBytes, cache.has(sf.key(0))], [41, BS, true], "probe block cached");

    syncCalls = [];
    ok(same(readAt(sf, 10, 100), big.subarray(10, 110)), "read inside first block (cached)");
    eq(syncCalls.length, 0, "first block = no request");

    ok(same(readAt(sf, BS * 7 - 5, 10), big.subarray(BS * 7 - 5, BS * 7 + 5)), "read across block boundary");
    eq(syncCalls, [`bytes=${BS * 6}-${BS * 8 - 1}`], "read across 2 blocks = one request");

    syncCalls = [];
    ok(same(readAt(sf, BS * 30 + 1, 10), big.subarray(BS * 30 + 1, BS * 30 + 11)), "random small read");
    eq(syncCalls, [`bytes=${BS * 30}-${BS * 31 - 1}`], "random read = single block");

    ok(same(readAt(sf, big.length - 50, 500), big.subarray(big.length - 50)), "read past end is short");
    eq(readAt(sf, big.length, 10).length, 0, "read at end = 0");

    let good = true;
    for (let k = 0; k < 200; k++) {
        const pos = Math.floor(Math.random() * big.length), len = 1 + Math.floor(Math.random() * BS * 3);
        if (!same(readAt(sf, pos, len), big.subarray(pos, Math.min(big.length, pos + len)))) { good = false; break; }
    }
    ok(good, "200 random reads match the file");
});

// ---------- sequential reads use read-ahead ----------
await withServer(8794, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const cache = new EJS_BlockCache(64 * 1024 * 1024);
    const sf = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: BS });
    syncCalls = [];
    const chunk = 2352 * 8;
    let pos = 0, good = true;
    while (pos < big.length) {
        const got = readAt(sf, pos, chunk);
        if (!same(got, big.subarray(pos, pos + chunk))) { good = false; break; }
        pos += got.length;
        await wait(5);
    }
    ok(good, "sequential read matches");
    ok(sf.stats.aheadRequests > 0, "read-ahead requests made", JSON.stringify(sf.stats));
    ok(syncCalls.length <= 2, "sequential read mostly from read-ahead", `${syncCalls.length} sync: ${syncCalls.join(" ")}`);
    eq(sf.inflight.size, 0, "no read-ahead left in flight");
});

// ---------- random-access files (seek indexes): only the pages a read touches ----------
await withServer(8800, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: BS, randomAccess: true });
    syncCalls = [];
    ok(same(readAt(sf, BS * 20 + 100, 40000), big.subarray(BS * 20 + 100, BS * 20 + 40100)), "random-access read");
    eq(syncCalls, [`bytes=${BS * 20}-${BS * 21 - 1}`], "random-access miss = just that page");
    syncCalls = [];
    ok(same(readAt(sf, BS * 21, 1000), big.subarray(BS * 21, BS * 21 + 1000)), "sequential random-access read");
    eq(syncCalls, [`bytes=${BS * 21}-${BS * 22 - 1}`], "no sync run on sequential misses");
    ok(same(readAt(sf, BS * 25 - 10, 20), big.subarray(BS * 25 - 10, BS * 25 + 10)), "random-access read across pages");
    await wait(50);
    eq([sf.stats.aheadRequests, sf.inflight.size, sf.prefetches.size], [0, 0, 0], "random-access = no read-ahead or prefetch");
});

// ---------- miss size follows the measured link (small pages) ----------
await withServer(8801, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const P = 8192;
    const open = () => EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: P });
    const at = (sf, pos, len) => same(readAt(sf, pos, len), big.subarray(pos, pos + len));
    const fast = await open();
    eq([fast.blocks, fast.cache.has(fast.key(7)), fast.cache.has(fast.key(8))], [Math.ceil(big.length / P), true, false], "probe block split into pages");
    ok(fast.bytesPerMs > 0, "bandwidth measured from the probe", String(fast.bytesPerMs));
    fast.bytesPerMs = 1e6;
    fast.rttMs = 1;
    syncCalls = [];
    ok(at(fast, BS * 20 + 5, 10), "fast link: random read matches");
    eq(syncCalls, [`bytes=${BS * 20}-${BS * 21 - 1}`], "fast link: random miss = one whole block");

    const slow = await open();
    slow.bytesPerMs = 100; // 0.8 Mbit/s
    slow.rttMs = 50;
    syncCalls = [];
    ok(at(slow, BS * 20 + 5, 10), "slow link: random read matches");
    eq(syncCalls, [`bytes=${BS * 20}-${BS * 20 + P - 1}`], "slow link: random miss = one page");
    await wait(300);
    syncCalls = [];
    ok(at(slow, BS * 20 + P + 3, 10) && at(slow, BS * 21 - 20, 20), "slow link: rest of the block read");
    eq(syncCalls.length, 0, "slow link: rest of the block came in the background");

    slow.bytesPerMs = 100;
    readAt(slow, BS * 30, 10);
    syncCalls = [];
    ok(at(slow, BS * 30 + 10, P), "slow link: sequential read matches");
    eq(syncCalls, [`bytes=${BS * 30 + P}-${BS * 30 + 4 * P - 1}`], "slow link: sequential miss = 250 ms of transfer (3 pages)");
    await wait(300);
    eq(slow.inflight.size, 0, "nothing left in flight");
});

// ---------- one read of the whole file (cores that load the file into memory) ----------
await withServer(8800, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: BS });
    syncCalls = [];
    ok(same(readAt(sf, 0, big.length), big), "whole-file read matches");
    eq(syncCalls, [`bytes=${BS}-${BS * 41 - 1}`].map((r) => r.replace(`${BS * 41 - 1}`, `${big.length - 1}`)), "whole-file read = one big request");
    const small = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(BS * 8), { syncGet: syncGetWithRange, pageSize: BS });
    syncCalls = [];
    ok(same(readAt(small, 0, big.length), big), "whole-file read with a small cache matches");
    ok(syncCalls.length >= 10 && syncCalls.every((r) => { const [a, b] = r.slice(6).split("-").map(Number); return b - a + 1 <= BS * 4; }), "runs capped to half the cache", syncCalls.length + " requests");
});

// ---------- small cache: eviction, still correct ----------
await withServer(8795, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const cache = new EJS_BlockCache(BS * 3);
    const sf = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: BS });
    let good = true;
    for (let k = 0; k < 100; k++) {
        const pos = Math.floor(Math.random() * big.length), len = 1 + Math.floor(Math.random() * BS * 2);
        if (!same(readAt(sf, pos, len), big.subarray(pos, Math.min(big.length, pos + len)))) { good = false; break; }
    }
    ok(good, "reads correct with a 3-block cache");
    ok(cache.bytes <= BS * 5 && cache.evicted > 0, "cache stays bounded", `${cache.bytes} bytes, ${cache.evicted} evicted`);

    // Two files share one cache without mixing blocks
    const sf2 = await EJS_StreamFile.open(s, s.files[1], cache, { syncGet: syncGetWithRange, pageSize: BS });
    ok(sf2.id !== sf.id && same(readAt(sf2, BS * 2, 10), big.subarray(BS * 2, BS * 2 + 10)), "second file, own keys");
});

// ---------- errors ----------
await withServer(8796, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(BS * 4), { syncGet: syncGetWithRange, pageSize: BS });
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(tmp, "g/disc.bin"), t, t);
    eq(kindOf(() => readAt(sf, BS * 20, 10)), "changed", "file changed (If-Range → 200) = changed");
    eq(kindOf(() => readAt(sf, 0, 10)), "changed", "error sticks after change");
});
{
    const s = await EJS_Stream.open(manifest("http://127.0.0.1:8797/games/g/"));
    const sf = new EJS_StreamFile(s, s.files[0], new EJS_BlockCache(BS * 4), { syncGet: syncGetWithRange, pageSize: BS });
    syncCalls = [];
    eq(kindOf(() => readAt(sf, 0, 10)), "network", "server gone = network error");
    eq(syncCalls.length, 4, "1 try + 3 retries");
}
await withServer(8798, ["--token", "sekrit"], async (base) => {
    const s = await EJS_Stream.open(manifest(base), { type: "bearer", token: "sekrit" });
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(BS * 4), { syncGet: syncGetWithRange, pageSize: BS });
    ok(same(readAt(sf, BS * 9, 10), big.subarray(BS * 9, BS * 9 + 10)), "bearer token sent on sync reads");
    s.token = "wrong";
    let refreshed = false;
    s.refreshAuth = async () => { refreshed = true; return false; };
    eq(kindOf(() => readAt(sf, BS * 30, 10)), "auth", "401 on sync read = auth error");
    ok(refreshed, "auth refresh started");
});
await withServer(8799, ["--no-range"], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    eq(await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(BS * 4), { syncGet: syncGetWithRange, pageSize: BS }), null, "no Range server = null (load whole)");
});

// ---------- on-demand whole files (floppy disks of a set) ----------
const disk = bytes(901120, 11);
fs.writeFileSync(path.join(tmp, "g/disk2.adf"), disk);
const diskManifest = (base) => ({ emulatorstream: 1, base, boot: "disc.bin", files: [{ path: "disc.bin", size: big.length }, { path: "disk2.adf", size: disk.length }] });
for (const [port, extra, label] of [[8802, [], "Range"], [8803, ["--no-range"], "no Range"]]) {
    await withServer(port, extra, async (base) => {
        const s = await EJS_Stream.open(diskManifest(base));
        syncCalls = [];
        const lf = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange });
        eq([lf.loaded, syncCalls.length], [false, 0], `${label}: nothing fetched until read`);
        ok(same(readAt(lf, 1000, 31), disk.subarray(1000, 1031)), `${label}: first read`);
        eq([syncCalls, lf.loaded, lf.stats.syncBytes], [[`bytes=0-${disk.length - 1}`], true, disk.length], `${label}: one request for the whole file`);
        ok(same(readAt(lf, 0, disk.length + 10), disk), `${label}: whole file, short at end`);
        eq([syncCalls.length, readAt(lf, disk.length, 5).length], [1, 0], `${label}: later reads from RAM, EOF = 0`);
        const w = new Uint8Array([1, 2, 3, 4]);
        eq([lf.write(500, w), lf.writtenBytes, lf.dirty], [4, 4, true], `${label}: write into RAM copy`);
        ok(same(readAt(lf, 498, 8), Buffer.from([disk[498], disk[499], 1, 2, 3, 4, disk[504], disk[505]])), `${label}: read sees the write`);
        eq([lf.write(disk.length - 2, w), lf.write(disk.length, w)], [2, 0], `${label}: writes never grow the file`);
        ok(same(fs.readFileSync(path.join(tmp, "g/disk2.adf")), disk), `${label}: server file untouched`);
    });
}
await withServer(8804, [], async (base) => {
    const s = await EJS_Stream.open(diskManifest(base));
    syncCalls = [];
    const lf = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange });
    const p = lf.fetch();
    eq(lf.fetch(), p, "background fetch: one at a time");
    await p;
    eq([lf.loaded, lf.stats.aheadBytes], [true, disk.length], "background fetch loads it");
    ok(same(readAt(lf, 7, 100), disk.subarray(7, 107)) && syncCalls.length === 0, "read after background fetch = no sync request");
    const unwritten = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange });
    eq([unwritten.write(0, new Uint8Array([9])), syncCalls.length], [1, 1], "write before any read fetches first");
    const gone = new EJS_LazyFile(s, { ...s.files[1], path: "missing.adf", url: base + "missing.adf" }, { syncGet: syncGetWithRange });
    eq(kindOf(() => readAt(gone, 0, 10)), "http", "404 = http error");
    const changed = new EJS_LazyFile(s, { ...s.files[1], size: disk.length - 1 }, { syncGet: syncGetWithRange });
    eq(kindOf(() => readAt(changed, 0, 10)), "changed", "size mismatch = changed");
    eq(kindOf(() => readAt(changed, 0, 10)), "changed", "error is sticky");
});

// ---------- on-demand disk inside a zip (one member, unpacked in RAM) ----------
{
    const zlib = await import("node:zlib");
    const st = bytes(819200, 5);
    const deflated = zlib.deflateRawSync(st, { level: 9 });
    const head = bytes(100, 9);
    // [100 bytes stand-in for the local header][deflated member][stored member]
    fs.writeFileSync(path.join(tmp, "g/disk.zip"), Buffer.concat([head, deflated, st]));
    const zipSize = head.length + deflated.length + st.length;
    const crc = zlib.crc32(st).toString(16).padStart(8, "0");
    const deflMember = { name: "DISK.ST", method: 8, dataOffset: 100, csize: deflated.length, size: st.length, crc32: crc };
    const storedMember = { name: "DISK.ST", method: 0, dataOffset: 100 + deflated.length, csize: st.length, size: st.length, crc32: crc };
    const zipManifest = (base) => ({ emulatorstream: 1, base, boot: "disc.bin", files: [{ path: "disc.bin", size: big.length }, { path: "disk.zip", size: zipSize }] });
    for (const [port, extra, label] of [[8805, [], "Range"], [8806, ["--no-range"], "no Range"]]) {
        await withServer(port, extra, async (base) => {
            const s = await EJS_Stream.open(zipManifest(base));
            syncCalls = [];
            const lf = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: deflMember });
            eq([lf.size, lf.loaded, syncCalls.length], [st.length, false, 0], `zip ${label}: unpacked size, nothing fetched yet`);
            ok(same(readAt(lf, 5000, 64), st.subarray(5000, 5064)), `zip ${label}: first read unpacks the member`);
            eq([syncCalls, lf.stats.syncBytes], [[`bytes=100-${100 + deflated.length - 1}`], extra.length ? zipSize : deflated.length], `zip ${label}: one request for the member's bytes only`);
            ok(same(readAt(lf, 0, st.length), st), `zip ${label}: whole member`);
            const stored = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: storedMember });
            ok(same(readAt(stored, 0, st.length), st), `zip ${label}: stored member`);
        });
    }
    await withServer(8807, [], async (base) => {
        const s = await EJS_Stream.open(zipManifest(base));
        syncCalls = [];
        const lf = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: deflMember });
        await lf.fetch();
        eq([lf.loaded, lf.stats.aheadBytes, syncCalls.length], [true, deflated.length, 0], "zip: background fetch unpacks");
        ok(same(readAt(lf, 819100, 200), st.subarray(819100)), "zip: read after background fetch");
        eq([lf.write(10, new Uint8Array([1, 2])), lf.dirty, fs.statSync(path.join(tmp, "g/disk.zip")).size], [2, true, zipSize], "zip: writes stay in RAM");
        const badCrc = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: { ...deflMember, crc32: "00000000" } });
        eq(kindOf(() => readAt(badCrc, 0, 10)), "corrupt", "zip: checksum mismatch = corrupt");
        const badData = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: { ...deflMember, dataOffset: 0, crc32: null } });
        eq(kindOf(() => readAt(badData, 0, 10)), "corrupt", "zip: not deflate data = corrupt");
        const bg = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange, member: { ...deflMember, crc32: "00000000" } });
        await bg.fetch();
        eq([bg.loaded, bg.error], [false, null], "zip: failed background unpack leaves nothing behind");
    });
}

// ---------- FS node ----------
await withServer(8800, [], async (base) => {
    fs.writeFileSync(path.join(tmp, "g/disc.bin"), big);
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(BS * 8), { syncGet: syncGetWithRange, pageSize: BS });
    class ErrnoError extends Error { constructor(errno) { super("errno " + errno); this.errno = errno; } }
    const created = [];
    const FS = {
        ErrnoError,
        createFile(dir, name, props, r, w) {
            created.push([dir, name, r, w]);
            return { usedBytes: 0, contents: new Uint8Array(0), stream_ops: { llseek: () => "memfs-llseek", read: () => -1, write: () => -1 } };
        }
    };
    let reported = [];
    const node = mountStreamFile(FS, "/Game Folder/disc.bin", sf, (e) => reported.push(e.kind));
    eq(created, [["/Game Folder", "disc.bin", true, false]], "file created read-only in its folder");
    eq([node.usedBytes, node.contents, node.stream_ops.llseek()], [big.length, null, "memfs-llseek"], "size from stream, MEMFS llseek kept");
    const heap = new Int8Array(BS * 3);
    const n = node.stream_ops.read({ node }, heap, 100, BS + 10, BS * 5 - 3);
    ok(n === BS + 10 && same(new Uint8Array(heap.buffer, 100, n), big.subarray(BS * 5 - 3, BS * 6 + 7)), "FS read into heap view");
    eq(kindOf(() => node.stream_ops.write()), "errno 2", "write refused (EACCES)");
    eq(kindOf(() => node.stream_ops.mmap()), "errno 43", "mmap refused (ENODEV)");
    eq(mountStreamFile(FS, "top.bin", sf).stream_ops !== undefined && created[1][0], "/", "root-level path");
    sf.error = Object.assign(new Error("x"), { kind: "network" });
    eq(kindOf(() => node.stream_ops.read({ node }, heap, 0, 10, 0)), "errno 29", "stream error = EIO");
    kindOf(() => node.stream_ops.read({ node }, heap, 0, 10, 0));
    eq(reported, ["network"], "error reported once");

    // Writable node for an on-demand disk
    s.files.push({ path: "disk2.adf", url: base + "disk2.adf", size: disk.length, role: "rom", etag: null });
    const lf = new EJS_LazyFile(s, s.files[2], { syncGet: syncGetWithRange });
    const setattrs = [];
    FS.createFile = (dir, name, props, r, w) => {
        created.push([dir, name, r, w]);
        return { node_ops: { setattr: (n, a) => setattrs.push(a) }, stream_ops: { llseek: () => 0 } };
    };
    const wn = mountStreamFile(FS, "/disk2.adf", lf);
    eq(created.at(-1), ["/", "disk2.adf", true, true], "disk node created writable");
    const wheap = new Int8Array(16);
    wheap.set([5, 6, 7], 4);
    eq(wn.stream_ops.write({ node: wn }, wheap, 4, 3, 100), 3, "FS write goes to the RAM copy");
    eq(Array.from(readAt(lf, 99, 5)), [disk[99], 5, 6, 7, disk[103]], "FS write visible to reads");
    eq(kindOf(() => wn.stream_ops.write({ node: wn }, wheap, 0, 4, disk.length)), "errno 51", "write past end = ENOSPC");
    eq(kindOf(() => wn.node_ops.setattr(wn, { size: 10 })), "errno 2", "truncate refused");
    wn.node_ops.setattr(wn, { size: disk.length, timestamp: 1 });
    eq(setattrs, [{ timestamp: 1 }], "same-size setattr passes the rest on");
});

worker.terminate();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
