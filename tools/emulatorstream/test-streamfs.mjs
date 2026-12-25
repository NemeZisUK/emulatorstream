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
const { EJS_BlockCache, EJS_StreamFile, EJS_LazyFile, EJS_SeekIndex, EJS_InflateFile, EJS_SliceFile, mountStreamFile } = await import("../../data/src/streamfs.js");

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
        const cr = new TextEncoder().encode((res.headers.get("content-range") || "") + "\\n" + (res.headers.get("etag") || ""));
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
    const [contentRange, etag] = new TextDecoder().decode(new Uint8Array(sab, 16, ctl[3]).slice()).split("\n");
    const body = new Uint8Array(sab, 272, ctl[2]).slice();
    const got = { "content-range": contentRange || null, etag: etag || null };
    return { status, header: (name) => got[name.toLowerCase()] ?? null, bytes: status ? body : null };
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
    const d = EJS_StreamFile.deferred(s, s.files[1], new EJS_BlockCache(BS * 4), { syncGet: syncGetWithRange, pageSize: BS });
    eq(kindOf(() => readAt(d, 0, 10)), "range", "deferred probe on a server that ignores Range = range error");
});

// ---------- deferred probe (further files of a server that answered Range) ----------
await withServer(8809, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const cache = new EJS_BlockCache(64 * 1024 * 1024);
    const first = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: BS });
    syncCalls = [];
    const d = EJS_StreamFile.deferred(s, s.files[1], cache, { syncGet: syncGetWithRange, pageSize: BS }, first);
    eq([d.deferred, d.stats.aheadBytes + d.stats.syncBytes, syncCalls.length, d.bytesPerMs === first.bytesPerMs], [true, 0, 0, true], "deferred = no request at mount, speed from the probed file");
    ok(same(readAt(d, BS * 5 + 3, 20), big.subarray(BS * 5 + 3, BS * 5 + 23)), "deferred first read correct");
    ok(!d.deferred && typeof d.validator === "string" && d.validator.length > 0, "validator taken from the first response", String(d.validator));
    eq(syncCalls.length, 1, "first read = one request");
    const t = new Date(Date.now() + 9000);
    fs.utimesSync(path.join(tmp, "g/disc2.bin"), t, t);
    eq(kindOf(() => readAt(d, BS * 30, 10)), "changed", "deferred file changed after first read = changed");
});

// ---------- slow link: longer read-ahead ----------
await withServer(8810, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: 16384 });
    const normal = sf.lim.aheadMax;
    sf.setSlowLink(true);
    eq([normal, sf.lim.aheadMax, sf.slowLink], [32 * 4, 64 * 4, true], "slow link doubles read-ahead (pages)");
    sf.setSlowLink(false);
    eq(sf.lim.aheadMax, normal, "slow link off restores read-ahead");
    const small = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(4 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: 16384 });
    small.setSlowLink(true);
    eq(small.lim.aheadMax, 32 * 4, "small cache: read-ahead not raised past a quarter of it");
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
        const v0 = lf.version;
        eq([lf.write(disk.length - 2, w), lf.size, lf.version > v0], [4, disk.length + 2, true], `${label}: write past the end grows the file`);
        ok(same(readAt(lf, disk.length - 4, 8), Buffer.from([disk[disk.length - 4], disk[disk.length - 3], 1, 2, 3, 4])), `${label}: grown tail readable`);
        eq([lf.truncate(0), lf.size, readAt(lf, 0, 4).length], [true, 0, 0], `${label}: truncate to 0`);
        for (let o = 0; o < disk.length; o += 512) lf.write(o, disk.subarray(o, o + 512));
        ok(lf.size === disk.length && same(readAt(lf, 0, disk.length), disk), `${label}: rewritten from 0 in 512-byte writes`);
        eq([lf.truncate(disk.length + 100), Array.from(readAt(lf, disk.length, 100)).every((b) => b === 0)], [true, true], `${label}: truncate up zero fills`);
        lf.truncate(disk.length);
        ok(same(fs.readFileSync(path.join(tmp, "g/disk2.adf")), disk), `${label}: server file untouched`);
        const hooked = new EJS_LazyFile(s, s.files[1], { syncGet: syncGetWithRange });
        const seen = [];
        hooked.onLoad = (f) => {
            seen.push(f.bytes.length);
            f.replaceBytes(Uint8Array.from(f.bytes, (b, i) => (i < 4 ? 0xee : b)));
        };
        eq([Array.from(readAt(hooked, 0, 5)), seen], [[0xee, 0xee, 0xee, 0xee, disk[4]], [disk.length]], `${label}: onLoad runs once before the first read sees the bytes`);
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

// ---------- zip members: seek index restarts, stored slices ----------
{
    const zlib = await import("node:zlib");
    const { zipIndex } = await import("./manifest.mjs");
    const { buildIndex } = await import("./seekindex.mjs");
    // Minimal zip writer: local headers + data, central directory, end record
    const writeZip = (file, members) => {
        const parts = [], central = [];
        let off = 0;
        for (const m of members) {
            const name = Buffer.from(m.name), crc = zlib.crc32(m.data) >>> 0;
            const body = m.method === 8 ? zlib.deflateRawSync(m.data, { level: 6 }) : m.data;
            const lh = Buffer.alloc(30);
            lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(m.method, 8);
            lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(m.data.length, 22); lh.writeUInt16LE(name.length, 26);
            const ch = Buffer.alloc(46);
            ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(m.method, 10);
            ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(m.data.length, 24); ch.writeUInt16LE(name.length, 28);
            ch.writeUInt32LE(off, 42);
            parts.push(lh, name, body);
            central.push(ch, name);
            off += 30 + name.length + body.length;
        }
        const cd = Buffer.concat(central), end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10);
        end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
        fs.writeFileSync(file, Buffer.concat([...parts, cd, end]));
    };
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16) & 255;
    // CD-image-like: sectors of patterns, text, noise and zero runs
    const iso = Buffer.alloc(3 * 1048576 + 1234);
    for (let i = 0; i < iso.length; i++) {
        const sec = i >> 11;
        iso[i] = sec % 9 === 0 ? 0 : sec % 5 === 0 ? rnd() : sec % 3 === 0 ? 65 + ((i * 7 + sec) % 26) : (i ^ sec) & 0x3f;
    }
    const wav = bytes(300000, 11);
    const cue = Buffer.from('FILE "GAME.ISO" BINARY\r\n  TRACK 01 MODE1/2048\r\n    INDEX 01 00:00:00\r\n');
    const zipPath = path.join(tmp, "g/cd32.zip");
    writeZip(zipPath, [{ name: "GAME.CUE", method: 8, data: cue }, { name: "GAME.ISO", method: 8, data: iso }, { name: "TRACK02.WAV", method: 0, data: wav }]);
    const entries = zipIndex(zipPath).entries;
    const [eCue, eIso, eWav] = entries;
    const built = buildIndex(zipPath, zipPath + ".esidx", { stepKiB: 64, minSizeMiB: 1, quiet: true });
    ok(built && built.members[0].points > 10, "zip: test index built", JSON.stringify(built && built.members));
    const zipSize = fs.statSync(zipPath).size, idxSize = fs.statSync(zipPath + ".esidx").size;
    const zm = (base) => ({ emulatorstream: 1, base, blockSize: BS, boot: "cd32.zip", files: [{ path: "cd32.zip", size: zipSize, stream: true, zip: { entries } }, { path: "cd32.zip.esidx", size: idxSize, role: "support", stream: true }] });
    await withServer(8808, [], async (base) => {
        const s = await EJS_Stream.open(zm(base));
        const cache = new EJS_BlockCache(16 * 1048576);
        const zip = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: 16384 });
        const isf = await EJS_StreamFile.open(s, s.files[1], cache, { syncGet: syncGetWithRange, randomAccess: true, pageSize: 4096 });
        eq(EJS_SeekIndex.load(isf, zipSize + 1), null, "seek index for another zip size = ignored");
        const idx = EJS_SeekIndex.load(isf, zipSize);
        ok(idx && idx.members.length === 1, "seek index loads");
        eq([idx.points(eCue), idx.points({ ...eIso, crc32: "00000000" })], [null, null], "no points for an unindexed or different member");
        const pts = idx.points(eIso);
        eq(pts.length, built.members[0].points, "restart points read");
        const inf = new EJS_InflateFile(zip, "GAME.ISO", eIso, idx, pts, cache, {});
        eq([inf.size, inf.file.path], [iso.length, "GAME.ISO"], "inflate file: unpacked size and member path");
        // Random reads, including ones spanning restart points and the last byte
        const mid = pts[pts.length >> 1].out;
        const spots = [[mid - 100, 300], [0, 2048], [iso.length - 1, 10], [pts[3].out - 1, 2], [1048576, 65536], [5, 1]];
        let good = 0;
        for (const [p, n] of spots) if (same(readAt(inf, p, n), iso.subarray(p, Math.min(iso.length, p + n)))) good++;
        eq(good, spots.length, "random reads match (spanning restart points, end of file)");
        ok(inf.stats.windowFetches >= 1, "a jump fetches the restart point's window", JSON.stringify(inf.stats));
        // Whole member in 2 KiB sector reads
        const fresh = new EJS_InflateFile(zip, "GAME.ISO", eIso, idx, pts, new EJS_BlockCache(16 * 1048576), {});
        const all = Buffer.alloc(iso.length);
        for (let p = 0; p < iso.length; p += 2048) all.set(readAt(fresh, p, 2048), p);
        ok(same(all, iso), "sequential sector reads give the whole member");
        eq(fresh.stats.windowFetches, 0, "reading on uses the previous output as window (no window fetches)");
        eq(fresh.stats.inflated, iso.length, "every byte inflated once");
        // Stored member straight from the zip
        const slice = new EJS_SliceFile(zip, "TRACK02.WAV", eWav);
        ok(same(readAt(slice, 0, wav.length), wav) && same(readAt(slice, 123456, 1000), wav.subarray(123456, 124456)), "stored member read from inside the zip");
        eq(readAt(slice, wav.length, 10).length, 0, "stored member: read at end = 0");
        // Damage: a restart point's check CRC that doesn't match
        const badPts = pts.map((p, k) => (k === 5 ? { ...p, checkCrc: (p.checkCrc ^ 1) >>> 0 } : p));
        const bad = new EJS_InflateFile(zip, "GAME.ISO", eIso, idx, badPts, new EJS_BlockCache(16 * 1048576), {});
        eq(kindOf(() => readAt(bad, badPts[5].out + 10, 10)), "corrupt", "restart point check mismatch = corrupt");
        eq(kindOf(() => readAt(bad, 0, 10)), "corrupt", "corrupt error is sticky");
        const shifted = new EJS_InflateFile(zip, "GAME.ISO", eIso, idx, pts.map((p) => ({ ...p, inBit: p.inBit + 3 })), new EJS_BlockCache(16 * 1048576), {});
        eq(kindOf(() => readAt(shifted, mid + 10, 10)), "corrupt", "wrong bit offset = corrupt, not wrong data");
        // Big unindexed Deflate member: header reads come from a compressed prefix, a read further on loads it whole
        {
            const track = Buffer.alloc(9 * 1048576);
            for (let i = 0; i < track.length; i++) track[i] = (Math.sin(i / 50) * 100 + (i % 7)) & 255;
            const tz = path.join(tmp, "g/track.zip");
            writeZip(tz, [{ name: "T.WAV", method: 8, data: track }]);
            const te = zipIndex(tz).entries[0];
            const ts = await EJS_Stream.open({ emulatorstream: 1, base, blockSize: BS, files: [{ path: "track.zip", size: fs.statSync(tz).size, zip: { entries: [te] } }] });
            syncCalls = [];
            const lf = new EJS_LazyFile(ts, ts.files[0], { syncGet: syncGetWithRange, member: te, path: "T.WAV" });
            ok(same(readAt(lf, 0, 44), track.subarray(0, 44)) && same(readAt(lf, 200000, 1000), track.subarray(200000, 201000)), "big member: head reads match");
            ok(!lf.loaded && lf.stats.syncBytes < te.csize / 4, "big member: head reads fetch only a prefix", `${lf.stats.syncBytes} of ${te.csize}`);
            ok(same(readAt(lf, 5000000, 100), track.subarray(5000000, 5000100)) && lf.loaded, "big member: read past the head loads it whole");
        }
        zip.error = Object.assign(new Error("x"), { kind: "network" });
        eq(kindOf(() => readAt(new EJS_SliceFile(zip, "W", eWav), 0, 1)), "network", "zip stream error passes through");
    });
}

// ---------- background preload: whole file into RAM ----------
const pagesInCache = (cache, sf) => [...cache.map.keys()].filter((k) => k.startsWith(sf.id + ":")).length;
await withServer(8840, [], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const cache = new EJS_BlockCache(64 * 1024 * 1024);
    const sf = await EJS_StreamFile.open(s, s.files[0], cache, { syncGet: syncGetWithRange, pageSize: BS });
    readAt(sf, BS * 7, 10);
    eq([sf.preloadedBytes, sf.preloadDone], [0, false], "preload: nothing before preload()");
    const p = sf.preload();
    eq(sf.preload(), p, "preload: one run at a time");
    eq(pagesInCache(cache, sf), 0, "preload: cached pages moved into the RAM copy");
    eq([await p, sf.preloadDone, sf.preloadedBytes, sf.havePages], [true, true, big.length, sf.blocks], "preload: whole file in RAM");
    ok(same(sf.full, big), "preload: RAM copy matches the file");
    syncCalls = [];
    let good = true;
    for (let k = 0; k < 100; k++) {
        const pos = Math.floor(Math.random() * big.length), len = 1 + Math.floor(Math.random() * BS * 3);
        if (!same(readAt(sf, pos, len), big.subarray(pos, Math.min(big.length, pos + len)))) good = false;
        await wait(0);
    }
    eq([good, syncCalls.length, pagesInCache(cache, sf), sf.inflight.size], [true, 0, 0, 0], "preload: reads from RAM, no requests, no read-ahead");
    eq(await sf.preload(), true, "preload: done stays done");
    // A cache smaller than the file doesn't limit the RAM copy
    const tiny = new EJS_BlockCache(2 * BS);
    const sf2 = await EJS_StreamFile.open(s, s.files[1], tiny, { syncGet: syncGetWithRange, pageSize: BS });
    eq([await sf2.preload(), same(sf2.full, big), tiny.evicted], [true, true, 0], "preload: small cache, whole file, nothing evicted");
});
await withServer(8841, ["--throttle", "8"], async (base) => {
    const s = await EJS_Stream.open(manifest(base));
    const sf = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: BS });
    const p = sf.preload();
    await wait(700);
    sf.stopPreload();
    const r = await p;
    const part = sf.preloadedBytes;
    ok(!r && !sf.preloadDone && part > BS && part < big.length, "preload: stop keeps what arrived", `${r} ${part}`);
    ok(same(readAt(sf, 0, big.length), big), "preload: stopped file still reads correctly");
    // Restart, then a blocking miss at the end: the core's read wins, preload still completes
    const sf3 = await EJS_StreamFile.open(s, s.files[1], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange, pageSize: BS });
    const p3 = sf3.preload();
    await wait(300);
    syncCalls = [];
    ok(same(readAt(sf3, big.length - 1000, 1000), big.subarray(big.length - 1000)), "preload: blocking miss during preload");
    eq(syncCalls.length, 1, "preload: miss = one sync request");
    eq([await p3, same(sf3.full, big)], [true, true], "preload: completes after the miss");
});
{
    const zlib = await import("node:zlib");
    const st = bytes(500000, 21);
    const deflated = zlib.deflateRawSync(st);
    fs.writeFileSync(path.join(tmp, "g/pz.zip"), Buffer.concat([bytes(100, 1), deflated]));
    const member = { name: "D.ST", method: 8, dataOffset: 100, csize: deflated.length, size: st.length, crc32: zlib.crc32(st).toString(16).padStart(8, "0") };
    await withServer(8842, [], async (base) => {
        const s = await EJS_Stream.open({ emulatorstream: 1, base, boot: "pz.zip", files: [{ path: "pz.zip", size: 100 + deflated.length }] });
        const zip = await EJS_StreamFile.open(s, s.files[0], new EJS_BlockCache(64 * 1024 * 1024), { syncGet: syncGetWithRange });
        const lf = new EJS_LazyFile(s, s.files[0], { syncGet: syncGetWithRange, member, source: zip });
        await zip.preload();
        syncCalls = [];
        ok(same(readAt(lf, 0, st.length), st), "preload: zip member unpacked from the zip's RAM copy");
        eq([syncCalls.length, lf.stats.syncRequests, lf.stats.aheadRequests], [0, 0, 0], "preload: zip member needs no request");
        const lf2 = new EJS_LazyFile(s, s.files[0], { syncGet: syncGetWithRange, member, source: zip });
        eq([lf2.fetch(), lf2.loaded], [null, true], "preload: background fetch of a member = from RAM");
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
    eq([wn.stream_ops.write({ node: wn }, wheap, 4, 3, disk.length), wn.usedBytes], [3, disk.length + 3], "FS write past end grows the file");
    wn.node_ops.setattr(wn, { size: 10 });
    eq([lf.size, wn.usedBytes], [10, 10], "FS truncate (fopen wb) resizes");
    wn.node_ops.setattr(wn, { size: disk.length });
    setattrs.length = 0;
    wn.node_ops.setattr(wn, { size: disk.length, timestamp: 1 });
    eq(setattrs, [{ timestamp: 1 }], "same-size setattr passes the rest on");
    const small = new EJS_LazyFile(s, s.files[2], { syncGet: syncGetWithRange, maxSize: disk.length });
    const sn = mountStreamFile(FS, "/small.adf", small);
    eq(kindOf(() => sn.stream_ops.write({ node: sn }, wheap, 0, 4, disk.length)), "errno 51", "write past maxSize = ENOSPC");
    eq(kindOf(() => sn.node_ops.setattr(sn, { size: disk.length + 1 })), "errno 51", "truncate past maxSize = ENOSPC");
    const ro = mountStreamFile(FS, "/ro.bin", sf);
    eq(kindOf(() => ro.node_ops.setattr(ro, { size: 10 })), "errno 2", "read-only file truncate refused");
});

worker.terminate();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
