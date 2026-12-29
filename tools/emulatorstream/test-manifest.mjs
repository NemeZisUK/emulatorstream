#!/usr/bin/env node
// Tests for manifest.mjs and the dev server's Range/ETag/If-Range handling. Builds its own fixtures in a temp dir.
// Usage: node tools/emulatorstream/test-manifest.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generate, validate, zipIndex, checkDir, probe, hashFile } from "./manifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-manifest-"));
let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const mk = (rel, data) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
const bytes = (n, seed) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };

// Minimal zip writer: stored or deflate entries, optional extra field that differs between local and central headers
function makeZip(entries) {
    const locals = [], centrals = [];
    let off = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name), data = e.method === 8 ? zlib.deflateRawSync(e.data) : e.data;
        const crc = zlib.crc32(e.data) >>> 0, lx = Buffer.alloc(e.localExtra ?? 0);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(e.method, 8);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.data.length, 22);
        lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(lx.length, 28);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(e.method, 10);
        ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(e.data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, name, lx, data); centrals.push(ch, name);
        e.expectOffset = off + 30 + name.length + lx.length; e.csize = data.length;
        off += 30 + name.length + lx.length + data.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cd, end]);
}

// ---------- fixtures ----------
const t1 = bytes(2352 * 40, 1), t2 = bytes(2352 * 25, 7);
mk("cue/Game (Europe).cue", 'FILE "Game (Europe) (Track 1).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\nFILE "game (europe) (track 2).bin" BINARY\r\n  TRACK 02 AUDIO\r\n    INDEX 01 00:00:00\r\n');
mk("cue/Game (Europe) (Track 1).bin", t1);
mk("cue/Game (Europe) (Track 2).bin", t2);
mk("cue/cover.png", "png");

const zipEntries = [
    { name: "GAME/README.TXT", method: 0, data: Buffer.from("hello stored"), localExtra: 9 },
    { name: "GAME/DATA.BIN", method: 8, data: bytes(50000, 3) },
    { name: "GAME/", method: 0, data: Buffer.alloc(0) },
];
mk("zip/Game.zip", makeZip(zipEntries));

for (const n of [1, 2, 3]) mk(`discs/Big Game (USA) (Disc ${n})${n === 2 ? " (Rev 1)" : ""}.chd`, bytes(1000 + n, n));
mk("discs/Other Game (USA) (Disc 1).chd", bytes(500, 9));
mk("discs/Big Game (USA) (Disc 1).png", "png");

mk("m3u/Set.m3u", "# set\nSet (Disc 1).cue\nSet (Disc 2).cue\n");
for (const n of [1, 2]) { mk(`m3u/Set (Disc ${n}).cue`, `FILE "Set (Disc ${n}).bin" BINARY\n  TRACK 01 MODE1/2352\n`); mk(`m3u/Set (Disc ${n}).bin`, bytes(4704, n)); }

mk("broken/Broken.cue", 'FILE "Nope.bin" BINARY\n');

// ---------- generate ----------
{
    const { manifest: m, warnings } = await generate([path.join(tmp, "cue/Game (Europe).cue")], { system: "psx" });
    eq(m.boot, "Game (Europe).cue", "cue: boot");
    eq(m.files.map((f) => f.path), ["Game (Europe).cue", "Game (Europe) (Track 1).bin", "Game (Europe) (Track 2).bin"], "cue: files (case-fixed, no cover)");
    eq(m.files[1].size, t1.length, "cue: size");
    const h = await hashFile(path.join(tmp, "cue/Game (Europe) (Track 1).bin"));
    eq([m.files[1].sha1, m.files[1].crc32], [h.sha1, h.crc32], "cue: hashes");
    eq((zlib.crc32(t1) >>> 0).toString(16).padStart(8, "0"), h.crc32, "crc32 matches zlib");
    ok(warnings.some((w) => w.includes("ignoring case")), "cue: case warning");
    eq(validate(m).errors, [], "cue: validates");
    eq(await checkDir(m, path.join(tmp, "cue"), true), [], "cue: checkDir with hashes");
}
{
    const { manifest: m } = await generate([path.join(tmp, "cue")], { noHash: true });
    eq(m.boot, "Game (Europe).cue", "dir: boot guessed");
    ok(m.files.length === 4 && !("sha1" in m.files[0]), "dir: all files, no hashes");
}
{
    const { manifest: m, warnings } = await generate([path.join(tmp, "zip/Game.zip")], {});
    ok(!("boot" in m), "zip: single file, no boot");
    const e = m.files[0].zip.entries;
    eq(e.map((x) => x.name), ["GAME/README.TXT", "GAME/DATA.BIN"], "zip: entries (no dirs)");
    eq(e.map((x) => x.dataOffset), [zipEntries[0].expectOffset, zipEntries[1].expectOffset], "zip: dataOffset uses local header extra");
    eq([e[1].method, e[1].csize, e[1].size], [8, zipEntries[1].csize, 50000], "zip: deflate sizes");
    const raw = fs.readFileSync(path.join(tmp, "zip/Game.zip"));
    eq(raw.subarray(e[0].dataOffset, e[0].dataOffset + e[0].csize).toString(), "hello stored", "zip: stored bytes at dataOffset");
    ok(zlib.inflateRawSync(raw.subarray(e[1].dataOffset, e[1].dataOffset + e[1].csize)).equals(zipEntries[1].data), "zip: deflate bytes inflate");
    eq(warnings, [], "zip: no warnings");
    eq(validate(m).errors, [], "zip: validates");
}
{
    const { manifest: m } = await generate([path.join(tmp, "discs/Big Game (USA) (Disc 2) (Rev 1).chd")], { noHash: true });
    eq(m.boot, "Big Game (USA).m3u", "siblings: generated m3u boot");
    eq(m.generated["Big Game (USA).m3u"], "Big Game (USA) (Disc 1).chd\nBig Game (USA) (Disc 2) (Rev 1).chd\nBig Game (USA) (Disc 3).chd\n", "siblings: m3u text (tags after disc no.)");
    eq(m.discs.map((d) => d.name), ["Disc 1", "Disc 2 (Rev 1)", "Disc 3"], "siblings: disc names keep trailing tags");
    eq(m.files.length, 3, "siblings: other games + png left out");
    eq(validate(m).errors, [], "siblings: validates");
    const { manifest: one } = await generate([path.join(tmp, "discs/Big Game (USA) (Disc 2) (Rev 1).chd")], { noHash: true, noSiblings: true });
    ok(one.files.length === 1 && !one.generated, "--no-siblings");
}
{
    for (const n of [1, 2, 3]) mk(`floppy/Fight Game (Disk ${n} of 3).adf`, bytes(901120 / 64, n));
    const { manifest: m } = await generate([path.join(tmp, "floppy/Fight Game (Disk 1 of 3).adf")], { noHash: true });
    eq(m.boot, "Fight Game.m3u", "floppy set: generated m3u");
    eq(m.discs.map((d) => d.name), ["Disk 1", "Disk 2", "Disk 3"], "floppy set: named Disk N, no 'of 3'");
}
{
    for (const n of [1, 2]) mk(`tosec/Space Game (1991)(Pub)(Disk ${n} of 2)(Disk ${"AB"[n - 1]})[cr X][t].st`, bytes(737280 / 64, n));
    const { manifest: m } = await generate([path.join(tmp, "tosec/Space Game (1991)(Pub)(Disk 1 of 2)(Disk A)[cr X][t].st")], { noHash: true });
    eq(m.discs.map((d) => d.name), ["Disk A", "Disk B"], "floppy set: letter tag names the disk, [] dump tags dropped");
}
{
    const { manifest: m } = await generate([path.join(tmp, "m3u/Set.m3u")], { noHash: true });
    eq(m.boot, "Set.m3u", "m3u: boot");
    eq(m.files.length, 5, "m3u: m3u + 2 cue + 2 bin");
    eq(m.discs.map((d) => d.path), ["Set (Disc 1).cue", "Set (Disc 2).cue"], "m3u: discs");
    eq(validate(m).errors, [], "m3u: validates");
}
{
    let msg = "";
    try { await generate([path.join(tmp, "broken/Broken.cue")], {}); } catch (e) { msg = e.message; }
    ok(msg.includes("not found: Nope.bin"), "broken cue: error names the file", msg);
}

// ---------- validate (bad manifests) ----------
const base = { emulatorstream: 1, files: [{ path: "a.bin", size: 10 }] };
const bad = (patch, needle, name) => {
    const { errors } = validate({ ...structuredClone(base), ...patch });
    ok(errors.some((e) => e.includes(needle)), `validate: ${name}`, JSON.stringify(errors));
};
eq(validate(base).errors, [], "validate: minimal ok");
bad({ emulatorstream: 2 }, "emulatorstream must be 1", "version");
bad({ files: [] }, "non-empty", "empty files");
bad({ files: [{ path: "/abs.bin", size: 1 }] }, "path invalid", "absolute path");
bad({ files: [{ path: "x/../y.bin", size: 1 }] }, "path invalid", "dotdot path");
bad({ files: [{ path: "x\\y.bin", size: 1 }] }, "path invalid", "backslash path");
bad({ files: [{ path: "a", size: 1 }, { path: "a", size: 1 }], boot: "a" }, "duplicated", "duplicate path");
bad({ files: [{ path: "a", size: -1 }] }, "size", "negative size");
bad({ files: [{ path: "a", size: 1, sha1: "ABC" }] }, "sha1", "bad sha1");
bad({ files: [{ path: "a", size: 1 }, { path: "b", size: 1 }] }, "boot is required", "missing boot");
bad({ boot: "zzz" }, "isn't in files", "boot unknown");
bad({ blockSize: 1000 }, "blockSize", "block size");
bad({ auth: { type: "bearer", token: "x" } }, "secrets must not", "token in manifest");
bad({ generated: { "a.bin": "x" }, boot: "a.bin" }, "clashes", "generated clash");
bad({ generated: { "s.m3u": "nope.chd\n" }, boot: "s.m3u" }, "isn't in files", "m3u unknown line");
bad({ files: [{ path: "z.zip", size: 100, zip: { entries: [{ name: "a", method: 0, dataOffset: 90, csize: 20, size: 20 }] } }] }, "past the end", "zip overrun");
bad({ expires: "tomorrow" }, "expires", "bad expires");
ok(validate({ ...base, extraThing: 1 }).warnings.some((w) => w.includes("extraThing")), "validate: unknown field warns");
{
    const dosBase = { ...structuredClone(base), boot: base.files[0].path.replace(/\.[^.]+$/, ".zip") };
    dosBase.files[0].path = dosBase.boot;
    const v = validate({ ...dosBase, dosLaunch: { run: "C:\\GAME\\GO.EXE", mount: "cd/a.cue" } });
    ok(v.errors.length === 0 && !v.warnings.some((w) => /dosLaunch/.test(w)), "dosLaunch: good hint, known field");
    ok(validate({ ...dosBase, dosLaunch: { run: "A\nB" } }).errors.some((e) => /dosLaunch: run/.test(e)), "dosLaunch: unusable hint is an error");
    ok(validate({ ...dosBase, dosLaunch: { run: "C:\\A.EXE", settings: { nope: 1 } } }).warnings.some((w) => /settings\.nope/.test(w)), "dosLaunch: partly bad hint warns");
    ok(validate({ ...base, boot: base.files[0].path, dosLaunch: { run: "C:\\A.EXE" } }).warnings.some((w) => /only used when the boot file is a zip/.test(w)) || /\.zip$/i.test(base.files[0].path), "dosLaunch: non-zip boot warns");
}

// ---------- dev server: Range, ETag, If-Range, --no-range ----------
async function withServer(extra, fn) {
    const port = 18000 + Math.floor(Math.random() * 2000);
    const p = spawn(process.execPath, [path.join(here, "dev-server.mjs"), "--port", String(port), "--root", tmp, "--games", tmp, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((res, rej) => { p.stdout.once("data", res); p.once("exit", (c) => rej(new Error(`dev server exited ${c}`))); });
    try { return await fn(`http://127.0.0.1:${port}/games/`); } finally { p.kill(); }
}
{
    const { manifest: m } = await generate([path.join(tmp, "cue/Game (Europe).cue")], {});
    await withServer([], async (url) => {
        const res = await probe(m, url + "cue/", "http://play.example");
        eq(res.map((r) => r.errors), [[], [], []], "probe: dev server passes (Range, ETag, If-Range, CORS)");
        ok(res.every((r) => r.notes.some((n) => n.includes("ETag ok"))), "probe: ETag used");
        const u = url + "cue/" + encodeURIComponent("Game (Europe) (Track 1).bin");
        const r = await fetch(u, { headers: { Range: "bytes=100-199" } });
        const body = Buffer.from(await r.arrayBuffer());
        ok(r.status === 206 && body.equals(t1.subarray(100, 200)), "range: exact bytes");
        eq(r.headers.get("content-range"), `bytes 100-199/${t1.length}`, "range: Content-Range");
        const etag = r.headers.get("etag");
        // File changes during the session: the old ETag must no longer match
        const f = path.join(tmp, "cue/Game (Europe) (Track 1).bin");
        const later = new Date(Date.now() + 5000); fs.utimesSync(f, later, later);
        const r2 = await fetch(u, { headers: { Range: "bytes=0-9", "If-Range": etag } });
        await r2.arrayBuffer();
        ok(r2.status === 200 && r2.headers.get("etag") !== etag, "If-Range: changed file gives 200 + new ETag", `status ${r2.status}`);
        const r3 = await fetch(u, { method: "OPTIONS" });
        ok(/If-Range/.test(r3.headers.get("access-control-allow-headers") ?? "") && /Authorization/.test(r3.headers.get("access-control-allow-headers") ?? ""), "preflight: If-Range + Authorization allowed");
        const r4 = await fetch(u, { headers: { Range: `bytes=${t1.length}-` } });
        await r4.arrayBuffer();
        eq([r4.status, r4.headers.get("content-range")], [416, `bytes */${t1.length}`], "range: 416 past end");
    });
    await withServer(["--no-range"], async (url) => {
        const res = await probe(m, url + "cue/");
        ok(res.every((r) => r.errors.some((e) => e.includes("ignores Range"))), "--no-range: probe sees 200 fallback");
    });
    await withServer(["--no-expose"], async (url) => {
        const res = await probe(m, url + "cue/", "http://play.example");
        ok(res.every((r) => r.errors.some((e) => e.includes("content-range not in Access-Control-Expose-Headers"))), "--no-expose: probe flags hidden Content-Range", JSON.stringify(res.map((r) => r.errors)));
    });
}

// ---------- seek index sidecars ----------
{
    mk("idx/Dos Game.zip", makeZip(zipEntries));
    mk("idx/Dos Game.zip.esidx", "index bytes");
    mk("idxdir/Dos Game.zip.esidx", "other index");
    const { manifest: m } = await generate([path.join(tmp, "idx/Dos Game.zip")], { noHash: true });
    eq(m.boot, "Dos Game.zip", "index: boot kept with 2 files");
    eq(m.files[1], { path: "Dos Game.zip.esidx", size: 11, role: "support", stream: true }, "index next to zip added");
    eq(validate(m).errors, [], "index: validates");
    const { manifest: d } = await generate([path.join(tmp, "idx")], { noHash: true, boot: "Dos Game.zip" });
    eq(d.files.filter((f) => f.path.endsWith(".esidx")).map((f) => [f.role, f.stream]), [["support", true]], "index: dir input lists it once as support");
    const { manifest: e } = await generate([path.join(tmp, "idx/Dos Game.zip")], { noHash: true, indexDir: path.join(tmp, "idxdir"), indexUrl: "https://i.example/idx" });
    eq([e.files[1].size, e.files[1].url], [11, "https://i.example/idx/Dos%20Game.zip.esidx"], "index: --index-dir + --index-url");
    const { manifest: n } = await generate([path.join(tmp, "zip/Game.zip")], { noHash: true });
    eq(n.files.length, 1, "no index, no extra file");
    mk("idx7/Big Game.7z", bytes(300, 1));
    mk("idx7/Big Game.7z.esidx", "7z index");
    const { manifest: s7 } = await generate([path.join(tmp, "idx7/Big Game.7z")], { noHash: true });
    eq(s7.files.map((f) => [f.path, f.url]), [["Big Game.7z", undefined], ["Big Game.7z.esidx", undefined]], "index: 7z sidecar");
}

// ---------- split archives ----------
{
    mk("split/Full Game.7z.001", bytes(1000, 1));
    mk("split/Full Game.7z.002", bytes(1000, 2));
    mk("split/Full Game.7z.003", bytes(500, 3));
    mk("split/Full Game.7z.001.esidx", "split index");
    const { manifest: m } = await generate([path.join(tmp, "split/Full Game.7z.001")], { noHash: true });
    eq(m.files[0], { path: "Full Game.7z", size: 2500, parts: [{ url: "Full%20Game.7z.001", size: 1000 }, { url: "Full%20Game.7z.002", size: 1000 }, { url: "Full%20Game.7z.003", size: 500 }] }, "split 7z: one file with its parts");
    eq([m.boot, m.files[1].path, m.files[1].url], ["Full Game.7z", "Full Game.7z.esidx", "Full%20Game.7z.001.esidx"], "split 7z: boot + index named after part 1");
    eq(validate(m).errors, [], "split 7z: validates");
    eq(await checkDir(m, path.join(tmp, "split")), [], "split 7z: checkDir");
    const { manifest: d } = await generate([path.join(tmp, "split")], { noHash: true, boot: "Full Game.7z.001" });
    eq(d.files.map((f) => f.path), ["Full Game.7z", "Full Game.7z.esidx"], "split 7z: folder input, parts and index listed once");
    mk("splitr/Game.part01.rar", bytes(700, 4));
    mk("splitr/Game.part02.rar", bytes(70, 5));
    const { manifest: r } = await generate([path.join(tmp, "splitr/Game.part01.rar")], { noHash: true });
    eq([r.files.length, r.files[0].path, r.files[0].size, r.files[0].parts.length], [1, "Game.part01.rar", 770, 2], "split RAR: logical name = part 1");
    const bad = { emulatorstream: 1, files: [{ path: "a.7z", size: 10, parts: [{ url: "a.7z.001", size: 4 }, { url: "a.7z.002", size: 5 }] }] };
    ok(validate(bad).errors.some((e) => /add up/.test(e)), "split: part sizes must add up");
    ok(validate({ emulatorstream: 1, files: [{ path: "a.7z", size: 4, parts: [{ size: 4 }] }] }).errors.some((e) => /url/.test(e)), "split: part needs url");
    mk("split/Full Game.7z.002", bytes(999, 2));
    ok((await checkDir(m, path.join(tmp, "split"))).some((e) => /part Full%20Game\.7z\.002/.test(e)), "split: checkDir sees a changed part");
}

// RetroAchievements hashes (rahash/rahash.js). Mega CD hash = md5 of the first 512 bytes of the data track.
{
    const crypto = await import("node:crypto");
    const md5 = (b) => crypto.createHash("md5").update(b).digest("hex");
    const disc = (seed) => { const b = bytes(2048 * 40, seed); b.write("SEGADISCSYSTEM  ", 0, "latin1"); return b; };
    const d1 = disc(1), d2 = disc(2);
    mk("ra/Game (Disc 1).iso", d1); mk("ra/Game (Disc 2).iso", d2);
    const { manifest: m, warnings } = await generate([path.join(tmp, "ra/Game (Disc 1).iso")], { noHash: true, raHash: true, system: "segaCD" });
    eq([m.raHash, m.discs.map((d) => d.raHash)], [md5(d1.subarray(0, 512)), [md5(d1.subarray(0, 512)), md5(d2.subarray(0, 512))]], "ra: per-disc hashes, game = disc 1");
    eq(validate(m).errors, [], "ra: validates");
    ok(warnings.every((w) => !/RetroAchievements/.test(w)), "ra: no hash warnings");
    const { manifest: one } = await generate([path.join(tmp, "ra/Game (Disc 1).iso")], { noHash: true, raHash: true, raConsole: "9", noSiblings: true });
    eq([one.raHash, one.discs], [md5(d1.subarray(0, 512)), undefined], "ra: single file with --ra-console");
    mk("ra2/Blank.iso", Buffer.alloc(2048 * 40));
    const { manifest: bad, warnings: bw } = await generate([path.join(tmp, "ra2/Blank.iso")], { noHash: true, raHash: true, system: "segaCD" });
    ok(!("raHash" in bad) && bw.some((w) => /no RetroAchievements hash/.test(w)), "ra: unhashable image = warning, no field");
    let threw = false;
    try { await generate([path.join(tmp, "ra2/Blank.iso")], { noHash: true, raHash: true }); } catch (e) { threw = /--ra-hash needs/.test(e.message); }
    ok(threw, "ra: no system = error");
    const { warnings: zw } = await generate([path.join(tmp, "zip/Game.zip")], { noHash: true, raHash: true, system: "segaMD" });
    ok(zw.some((w) => /no raHash for archives/.test(w)), "ra: archives skipped");
    const base = { emulatorstream: 1, files: [{ path: "a.chd", size: 1 }] };
    ok(validate({ ...base, raHash: "ABC" }).errors.some((e) => /raHash/.test(e)), "ra: bad top hash rejected");
    ok(validate({ ...base, raHash: "0123456789abcdef0123456789abcdef" }).errors.length === 0, "ra: good top hash");
    ok(validate({ ...base, discs: [{ path: "a.chd", raHash: 5 }] }).errors.some((e) => /discs\[0\]\.raHash/.test(e)), "ra: bad disc hash rejected");
    ok(!validate({ ...base, raHash: "0123456789abcdef0123456789abcdef" }).warnings.some((w) => /raHash/.test(w)), "ra: raHash is a known field");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
