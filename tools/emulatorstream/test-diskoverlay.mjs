#!/usr/bin/env node
// Unit tests for disk write overlays (data/src/diskoverlay.js) and their sync through a save store.
// node tools/emulatorstream/test-diskoverlay.mjs
import * as O from "../../data/src/diskoverlay.js";
import { EJS_MemorySaveStore, EJS_SaveSync } from "../../data/src/savestore.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
function throws(name, fn, re) {
    try {
        fn();
        check(name, false, "no error");
    } catch (e) {
        check(name, e instanceof O.EJS_OverlayError && (!re || re.test(e.message)), e.message);
    }
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function disk(size, seed) {
    const b = new Uint8Array(size);
    let x = seed;
    for (let i = 0; i < size; i++) {
        x = (x * 1103515245 + 12345) >>> 0;
        b[i] = x >>> 24;
    }
    return b;
}
const PS = O.OVERLAY_PAGE;
const ADF = 901120;          // 27.5 pages: last page partial
const orig = disk(ADF, 7);
const base = O.diskBase(orig);

// ---------- diff / encode / decode / apply ----------
check("unchanged disk → no overlay", O.diffOverlay(base, orig.slice()) === null);
const w = orig.slice();
w[5] ^= 1;
w[PS * 3 + 100] ^= 0xff;
w[ADF - 1] ^= 0x55;
let ov = O.diffOverlay(base, w);
check("changed pages found", same([...ov.pages.keys()], [0, 3, 27]), [...ov.pages.keys()]);
check("partial last page length", ov.pages.get(27).length === ADF - 27 * PS);
let enc = O.encodeOverlay(ov);
check("overlay size = header + index + pages", enc.length === 36 + 3 * 4 + 2 * PS + (ADF - 27 * PS), enc.length);
let dec = O.decodeOverlay(enc);
check("decode round trip", dec.baseSize === ADF && dec.baseCrc === base.crc && dec.size === ADF && dec.pageSize === PS && same([...dec.pages.keys()], [0, 3, 27]));
let fresh = orig.slice();
let out = O.applyOverlay(fresh, dec);
check("apply in place restores the written disk", out === fresh && same(out, w));
check("deterministic encoding", same(O.encodeOverlay(O.diffOverlay(base, out)), enc));

const grown = new Uint8Array(ADF + 1000);
grown.set(orig);
grown.fill(9, ADF);
ov = O.diffOverlay(base, grown);
check("grown disk: old partial page + new tail", same([...ov.pages.keys()], [27]) && ov.size === ADF + 1000);
out = O.applyOverlay(orig.slice(), O.decodeOverlay(O.encodeOverlay(ov)));
check("grown disk applied", out.length === ADF + 1000 && same(out, grown));
const shrunk = orig.slice(0, PS * 2);
ov = O.diffOverlay(base, shrunk);
check("shrunk to whole pages: size only", ov.pages.size === 0 && ov.size === PS * 2);
out = O.applyOverlay(orig.slice(), O.decodeOverlay(O.encodeOverlay(ov)));
check("shrunk disk applied", same(out, shrunk));
const empty = O.diffOverlay(base, new Uint8Array(0));
check("truncated to 0", empty.size === 0 && O.applyOverlay(orig.slice(), O.decodeOverlay(O.encodeOverlay(empty))).length === 0);

throws("bad magic", () => O.decodeOverlay(new Uint8Array(40)), /Not a disk overlay/);
const badVer = enc.slice();
badVer[4] = 2;
throws("unknown version", () => O.decodeOverlay(badVer), /version/);
throws("cut short", () => O.decodeOverlay(enc.subarray(0, enc.length - 1)), /Broken/);
const extra = new Uint8Array(enc.length + 1);
extra.set(enc);
throws("trailing bytes", () => O.decodeOverlay(extra), /Broken/);
const swapped = enc.slice();
const dv = new DataView(swapped.buffer);
dv.setUint32(36, 3, true);
dv.setUint32(40, 0, true);
throws("unsorted page list", () => O.decodeOverlay(swapped), /Broken/);
throws("encode: wrong page size", () => O.encodeOverlay({ pageSize: PS, baseSize: ADF, baseCrc: 1, size: ADF, pages: new Map([[0, new Uint8Array(5)]]) }), /wrong size/);

check("overlay names", O.overlayName("/games/Disk 1.adf") === "games/Disk 1.adf.esov" && O.overlayName("a/../b.adf") === null && O.overlayName("") === null);

// ---------- manager + save sync ----------
// A disk like EJS_LazyFile: null until loaded, version bumps on writes
function lazyDisk(bytes) {
    const d = {
        data: null, ver: 0, sets: 0,
        load() { d.data = bytes.slice(); },
        bytes: () => d.data,
        version: () => d.ver,
        setBytes(b) { d.data = b; d.ver++; d.sets++; },
        write(pos, arr) { d.data.set(arr, pos); d.ver++; }
    };
    return d;
}
const store = new EJS_MemorySaveStore();
const scope = (account = null) => ({ kind: "disk", game: "MK2-0123456789abcd", account });
const d2 = disk(ADF, 22), d3 = disk(ADF, 33);

// Visit 1: disk 1 loaded before start, disk 2 loaded later, disk 3 never
let man = new O.EJS_DiskOverlays();
let a = lazyDisk(orig), b = lazyDisk(d2), c = lazyDisk(d3);
a.load();
man.add("MK2 (Disk 1).adf", a);
man.add("MK2 (Disk 2).adf", b);
man.add("MK2 (Disk 3).adf", c);
let sync = new EJS_SaveSync({ store, scope: scope(), fs: man.fs(), intervalMs: 0 });
let got = await sync.pull();
check("visit 1: nothing stored yet", got.files === 0);
await sync.check();
check("visit 1: untouched disks store nothing", (await store.list(scope())).length === 0);
a.write(1024, new Uint8Array([1, 2, 3]));
b.load();
man.loaded("MK2 (Disk 2).adf");
b.write(PS * 10, new Uint8Array(600).fill(7));
await sync.finish();
let listed = (await store.list(scope())).map((f) => f.path).sort();
check("visit 1: overlays for the written disks only", same(listed, ["MK2 (Disk 1).adf.esov", "MK2 (Disk 2).adf.esov"]), listed);
const ov1 = O.decodeOverlay(await store.get(scope(), "MK2 (Disk 1).adf.esov"));
check("visit 1: disk 1 overlay = one page", same([...ov1.pages.keys()], [0]) && ov1.baseCrc === base.crc);
check("visit 1: account isolation", (await store.list(scope("simon"))).length === 0);

// Visit 2: disk 1 loaded before the pull, disk 2 after it, disk 3 never
const applied = [];
man = new O.EJS_DiskOverlays({ onApplied: (p, n) => applied.push(p + ":" + n) });
a = lazyDisk(orig);
b = lazyDisk(d2);
c = lazyDisk(d3);
a.load();
man.add("MK2 (Disk 1).adf", a);
man.add("MK2 (Disk 2).adf", b);
man.add("MK2 (Disk 3).adf", c);
sync = new EJS_SaveSync({ store, scope: scope(), fs: man.fs(), intervalMs: 0 });
got = await sync.pull();
check("visit 2: two overlays pulled", got.files === 2);
check("visit 2: disk 1 changes back before start", same(Array.from(a.data.subarray(1024, 1027)), [1, 2, 3]) && same(applied, ["MK2 (Disk 1).adf:1"]), applied);
check("visit 2: disk 2 untouched until loaded", b.data === null);
b.load();
man.loaded("MK2 (Disk 2).adf");
check("visit 2: disk 2 changes back on load", b.data[PS * 10] === 7 && b.data[PS * 10 + 599] === 7 && b.data[PS * 10 + 600] === d2[PS * 10 + 600]);
const before = sync.stats.pushed;
await sync.check();
await sync.finish();
check("visit 2: nothing re-pushed when nothing new was written", sync.stats.pushed === before, sync.stats);

// Visit 3: disk 2 never loaded → its overlay must stay in the store; disk 1 written back to the original → removed
man = new O.EJS_DiskOverlays();
a = lazyDisk(orig);
b = lazyDisk(d2);
a.load();
man.add("MK2 (Disk 1).adf", a);
man.add("MK2 (Disk 2).adf", b);
sync = new EJS_SaveSync({ store, scope: scope(), fs: man.fs(), intervalMs: 0 });
await sync.pull();
a.write(1024, orig.subarray(1024, 1027));
await sync.finish();
listed = (await store.list(scope())).map((f) => f.path);
check("visit 3: unloaded disk keeps its overlay, reverted disk's is removed", same(listed, ["MK2 (Disk 2).adf.esov"]), listed);

// Visit 4: disk 2 on the server changed → overlay not applied, kept until the disk is written
const mism = [];
man = new O.EJS_DiskOverlays({ onMismatch: (p, why) => mism.push(p + ": " + why) });
const d2new = d2.slice();
d2new[0] ^= 1;
b = lazyDisk(d2new);
man.add("MK2 (Disk 2).adf", b);
sync = new EJS_SaveSync({ store, scope: scope(), fs: man.fs(), intervalMs: 0 });
await sync.pull();
b.load();
man.loaded("MK2 (Disk 2).adf");
check("visit 4: mismatch reported, disk left as on the server", mism.length === 1 && /different version/.test(mism[0]) && same(b.data, d2new), mism);
await sync.check();
check("visit 4: old overlay kept while the disk is unwritten", (await store.list(scope())).length === 1);
b.write(0, new Uint8Array([0x42]));
await sync.finish();
const ov4 = O.decodeOverlay(await store.get(scope(), "MK2 (Disk 2).adf.esov"));
check("visit 4: replaced by an overlay for the new disk version", ov4.baseCrc === O.diskBase(d2new).crc && same([...ov4.pages.keys()], [0]));

// Broken stored overlay
man = new O.EJS_DiskOverlays({ onMismatch: (p, why) => mism.push(why) });
a = lazyDisk(orig);
a.load();
man.add("x.st", a);
man.fs().write("x.st.esov", new Uint8Array([1, 2, 3]));
check("broken overlay reported, disk untouched", /Not a disk overlay/.test(mism.at(-1)) && same(a.data, orig));

// Whole-file rewrite with a size change (fopen "wb")
man = new O.EJS_DiskOverlays();
a = lazyDisk(orig);
a.load();
man.add("y.msa", a);
const rewritten = disk(400000, 99);
a.data = rewritten;
a.ver++;
const f = man.fs().list();
const ovy = O.decodeOverlay(man.fs().read("y.msa.esov"));
check("rewrite with new size listed + encoded", f.length === 1 && ovy.size === 400000 && same(O.applyOverlay(orig.slice(), ovy), rewritten));
check("status", JSON.stringify(man.status()) === JSON.stringify([{ path: "y.msa", loaded: true, applied: false, changed: true, overlayBytes: f[0].size }]), man.status());

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
