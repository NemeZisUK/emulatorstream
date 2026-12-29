#!/usr/bin/env node
// Unit tests for the load rules (data/src/streampolicy.js): one table row per case, pinning today's choices.
// node tools/emulatorstream/test-streampolicy.mjs
import * as P from "../../data/src/streampolicy.js";

let pass = 0, fail = 0;
function ok(cond, name) {
    if (cond) pass++;
    else { fail++; console.error("FAIL", name); }
}
function eq(got, want, name) {
    ok(JSON.stringify(got) === JSON.stringify(want), name + " (got " + JSON.stringify(got) + ", want " + JSON.stringify(want) + ")");
}

const MiB = 1024 * 1024;
const dir = (name) => ({ name, method: 0, dataOffset: 0, csize: 0, size: 0 });
const ent = (name, size, method = 8, extra = {}) => Object.assign({ name, method, dataOffset: 100, csize: size, size }, extra);
const file = (path, size, extra = {}) => Object.assign({ path, size, role: "rom", stream: P.defaultStreamFlag(size), zip: null }, extra);

// ---- limits ----
eq([P.WHOLE_FILE_LIMIT, P.BIG_MEMBER, P.HEAD_MIN_SIZE], [8 * MiB, 8 * MiB, 8 * MiB], "8 MiB limits");
eq([P.defaultStreamFlag(8 * MiB - 1), P.defaultStreamFlag(8 * MiB)], [false, true], "manifest default stream flag at 8 MiB");
eq([P.urlWorthStreaming(206, 8 * MiB), P.urlWorthStreaming(200, 100 * MiB), P.urlWorthStreaming(206, 8 * MiB - 1), P.urlWorthStreaming(206, undefined)],
    [true, false, false, false], "plain URL streamed only with 206 and >= 8 MiB");
eq([P.isArchive("a/b.ZIP"), P.isArchive("x.7z"), P.isArchive("x.rar"), P.isArchive("x.chd"), P.isZip("x.7z")], [true, true, true, false, false], "archive names");
eq([P.isMemberArchive("a.ZIP"), P.isMemberArchive("b.7z"), P.isMemberArchive("c.RAR"), P.isMemberArchive("d.iso")], [true, true, true, false], "member archive names");
{
    const stored = { entries: [{ name: "Game.iso", method: 0, dataOffset: 32, csize: 9e6, size: 9e6 }] };
    const packed = { entries: [{ name: "Game.iso", method: "lzma2", dataOffset: null, csize: null, size: 9e6 }] };
    const f = (p, zip) => ({ path: p, size: 9e6 + 100, stream: true, zip });
    eq([P.zipMembersMode(f("g.7z", stored), true), P.zipMembersMode(f("g.rar", stored), true), P.zipMembersMode(f("g.7z", packed), true)], [true, true, false], "members mode: stored 7z/RAR yes, compressed 7z no");
}

// ---- core lists ----
eq([P.coreMountsZip("dosbox_pure"), P.coreMountsZip("puae")], [true, false], "only dosbox_pure mounts zips");
const arcade = ["arcade", "fbneo", "same_cdi", "dosbox_pure"];
eq([P.dontExtract("fbneo", arcade), P.dontExtract("pcsx_rearmed", arcade), P.dontExtract("pcsx_rearmed", arcade, { dontExtractRom: true }), P.dontExtract("x", undefined)],
    [true, false, true, false], "dontExtract from list or host flag");

// ---- zip helpers ----
eq([
    P.zipWorthMembers(null),
    P.zipWorthMembers({ entries: [ent("game.gba", 16 * MiB)] }),
    P.zipWorthMembers({ entries: [dir("x/"), ent("x/game.n64", 64 * MiB)] }),
    P.zipWorthMembers({ entries: [ent("Game.ISO", 600 * MiB)] }),
    P.zipWorthMembers({ entries: [ent("a.bin", 1), ent("b.bin", 1)] }),
    P.zipWorthMembers({ entries: [ent("game.m3u", 50)] })
], [false, false, false, true, true, true], "zipWorthMembers: cartridge zips no, disc / multi-file yes");
eq([
    P.zipIndexUsable({ entries: [ent("a.iso", 10), dir("d/")] }),
    P.zipIndexUsable({ entries: [] }),
    P.zipIndexUsable({ entries: [ent("a.iso", 10, 12)] }),
    P.zipIndexUsable({ entries: [ent("a.iso", 10, 8, { dataOffset: undefined })] }),
    P.zipIndexUsable(null)
], [true, false, false, false, false], "zip index usable: stored/Deflate with offsets only");
eq([P.needsSeekIndex({ entries: [ent("a.iso", 8 * MiB)] }), P.needsSeekIndex({ entries: [ent("a.iso", 8 * MiB - 1)] }), P.needsSeekIndex({ entries: [ent("a.iso", 600 * MiB, 0)] })],
    [true, false, false], "seek index only for big Deflate members");

// ---- memberMode ----
const mm = (e, pts) => { const m = P.memberMode(e, pts); return m.mode + (m.big ? "+big" : ""); };
eq([
    mm(ent("t.iso", 600 * MiB, 0), false),
    mm(ent("t.iso", 600 * MiB), true),
    mm(ent("t.iso", 600 * MiB), false),
    mm(ent("t.wav", 1 * MiB), false),
    mm(ent("t.wav", 1 * MiB), true)
], ["stream", "stream", "ondemand+big", "ondemand", "ondemand"], "member modes");

// ---- urlPlan ----
const up = (o) => { const p = P.urlPlan(Object.assign({ core: "pcsx_rearmed", dontExtract: false, url: "http://h/g.zip", zipUrl: true }, o)); return [p.probe, p.zipIndex]; };
const table = [
    ["host off", { streamGameUrl: false }, [false, false]],
    ["not a URL", { url: undefined, zipUrl: false }, [false, false]],
    ["blob URL", { url: "blob:http://h/1", zipUrl: false }, [false, false]],
    ["data URL", { url: "data:x", zipUrl: false }, [false, false]],
    ["zip, extracting core", {}, [true, true]],
    ["zip, members off", { zipMembers: false }, [false, false]],
    ["zip, dontExtract core", { core: "fbneo", dontExtract: true }, [false, false]],
    ["zip, dosbox_pure", { core: "dosbox_pure", dontExtract: true }, [true, false]],
    ["chd, auto", { url: "http://h/g.chd", zipUrl: false, discUrl: true }, [true, false]],
    ["cartridge URL, auto", { url: "http://h/g.sfc", zipUrl: false }, [false, false]],
    ["chd, host off", { url: "http://h/g.chd", zipUrl: false, discUrl: true, streamGameUrl: false }, [false, false]],
    ["chd, host on", { url: "http://h/g.chd", zipUrl: false, streamGameUrl: true }, [true, false]],
    ["zip, host on", { streamGameUrl: true }, [true, true]],
    ["zip, host on, arcade", { core: "fbneo", dontExtract: true, streamGameUrl: true }, [true, false]]
];
for (const [name, o, want] of table) eq(up(o), want, "urlPlan " + name);
ok(typeof P.urlPlan({ streamGameUrl: false }).reason === "string", "urlPlan gives a reason");

// ---- planFiles ----
const plan = (files, boot, opts = {}) => P.planFiles({ files, boot, discs: opts.discs || [] }, { dontExtract: !!opts.dontExtract, config: opts.config || {} });
const modes = (files, boot, opts) => plan(files, boot, opts).map((d) => d.mode + (d.extract ? "+x" : "") + (d.firstDisc && d.mode === "ondemand" ? "+1st" : ""));
const isoZip = { entries: [ent("game.cue", 200), ent("game.iso", 600 * MiB), ent("t02.wav", 30 * MiB)] };
const rows = [
    ["PS1 CHD", [file("g.chd", 300 * MiB)], "g.chd", {}, ["stream"]],
    ["bin/cue, small track", [file("g.cue", 500), file("g (Track 1).bin", 200 * MiB), file("g (Track 2).bin", 4 * MiB)], "g.cue", {}, ["whole", "stream", "stream"]],
    ["bin/cue, small track stream:false", [file("g.cue", 500), file("g (Track 1).bin", 200 * MiB), file("g (Track 2).bin", 4 * MiB, { stream: false, streamSet: true })], "g.cue", {}, ["whole", "stream", "whole"]],
    ["gdi + wav/raw tracks", [file("g.gdi", 90), file("track01.bin", 1 * MiB), file("track02.raw", 2 * MiB), file("t03.wav", 3 * MiB)], "g.gdi", {}, ["whole", "stream", "stream", "stream"]],
    ["small bin, no cue sheet", [file("g.bin", 4 * MiB)], "g.bin", {}, ["whole"]],
    ["cue set, BIOS stays whole", [file("g.cue", 500), file("g.bin", 4 * MiB), file("bios.bin", 512 * 1024, { role: "bios" })], "g.cue", {}, ["whole", "stream", "whole"]],
    ["manifest stream:false", [file("g.chd", 300 * MiB, { stream: false })], "g.chd", {}, ["whole"]],
    ["manifest stream:true small", [file("g.bin", 1 * MiB, { stream: true })], "g.bin", {}, ["stream"]],
    ["empty file", [file("g.chd", 0, { stream: true })], "g.chd", {}, ["whole"]],
    ["CD32 zip + index", [file("sk.zip", 625 * MiB, { zip: isoZip }), file("sk.zip.esidx", 40 * MiB)], "sk.zip", {}, ["members", "skip"]],
    ["CD32 zip, members off", [file("sk.zip", 625 * MiB, { zip: isoZip }), file("sk.zip.esidx", 40 * MiB)], "sk.zip", { config: { zipMembers: false } }, ["whole+x", "stream"]],
    ["zip, no zip index", [file("sk.zip", 625 * MiB)], "sk.zip", {}, ["whole+x"]],
    ["small cartridge zip", [file("s.zip", 1 * MiB, { zip: { entries: [ent("s.md", 2 * MiB)] } })], "s.zip", {}, ["whole+x"]],
    ["7z boot", [file("j.7z", 20 * MiB)], "j.7z", {}, ["whole+x"]],
    ["rar boot", [file("j.rar", 20 * MiB)], "j.rar", {}, ["whole+x"]],
    ["dosbox_pure zip", [file("ft.zip", 405 * MiB, { zip: isoZip }), file("ft.zip.esidx", 20 * MiB)], "ft.zip", { dontExtract: true }, ["stream", "stream"]],
    ["dosbox_pure small zip", [file("k4.zip", 1 * MiB)], "k4.zip", { dontExtract: true }, ["whole"]],
    ["ADF set", [file("mk2-1.adf", 901120), file("mk2-2.adf", 901120), file("mk2.m3u", 40)], "mk2.m3u",
        { discs: [{ path: "mk2-1.adf" }, { path: "mk2-2.adf" }] }, ["ondemand+1st", "ondemand", "whole"]],
    ["ADF set, lazy off", [file("mk2-1.adf", 901120), file("mk2-2.adf", 901120), file("mk2.m3u", 40)], "mk2.m3u",
        { discs: [{ path: "mk2-1.adf" }, { path: "mk2-2.adf" }], config: { lazyDiscs: false } }, ["whole", "whole", "whole"]],
    ["one-disc set", [file("a.adf", 901120)], "a.adf", { discs: [{ path: "a.adf" }] }, ["whole"]],
    ["CHD disc set", [file("d1.chd", 300 * MiB), file("d2.chd", 300 * MiB)], "g.m3u",
        { discs: [{ path: "d1.chd" }, { path: "d2.chd" }] }, ["stream", "stream"]],
    ["zipped ST disks", [file("mi-1.zip", 400000), file("mi-2.zip", 400000)], "mi.m3u",
        { discs: [{ path: "mi-1.zip" }, { path: "mi-2.zip" }] }, ["ondemand+1st", "ondemand"]],
    ["BIOS in a set", [file("d1.adf", 901120), file("d2.adf", 901120), file("kick.rom", 524288, { role: "bios" })], "d1.adf",
        { discs: [{ path: "d1.adf" }, { path: "d2.adf" }] }, ["ondemand+1st", "ondemand", "whole"]]
];
for (const [name, files, boot, opts, want] of rows) eq(modes(files, boot, opts), want, "plan " + name);
ok(plan([file("g.chd", 300 * MiB)], "g.chd").every((d) => typeof d.reason === "string" && d.reason.length > 0), "every decision has a reason");
ok(plan(rows.find((r) => r[0] === "manifest stream:false")[1], "g.chd")[0].reason.includes("stream: false"), "stream:false reason");
ok(plan(rows[1][1], "g.cue")[2].reason.includes("CD track"), "CD track reason");
ok(plan(rows[1][1], "g.cue")[0].reason.includes("small"), "small file reason");

// ---- RAM budget ----
const GiB = 1024 * MiB;
const mb = (env) => P.memoryBudget(env).bytes;
eq([mb({ deviceMemory: 8 }), mb({ deviceMemory: 4 }), mb({ deviceMemory: 2 }), mb({ deviceMemory: 0.5 }), mb({ deviceMemory: 16 })],
    [2 * GiB, 1 * GiB, 512 * MiB, 256 * MiB, 2 * GiB], "budget = RAM / 4, 256 MiB..2 GiB");
eq([mb({}), mb({ mobile: true }), mb({ deviceMemory: undefined, mobile: false })], [1 * GiB, 512 * MiB, 1 * GiB], "budget defaults: desktop 4 GB, phone 2 GB");
eq([mb({ deviceMemory: 8, overrideMB: 300 }), mb({ deviceMemory: 8, overrideMB: 0 }), mb({ deviceMemory: 8, overrideMB: "x" })], [300 * MiB, 2 * GiB, 2 * GiB], "host budget override");
ok(/host/.test(P.memoryBudget({ overrideMB: 300 }).reason) && /phone/.test(P.memoryBudget({ mobile: true }).reason), "budget reasons");
const b = (bytes) => ({ bytes, reason: "t" });
eq([P.cacheBytes(b(2 * GiB)), P.cacheBytes(b(1 * GiB)), P.cacheBytes(b(512 * MiB)), P.cacheBytes(b(256 * MiB)), P.cacheBytes(b(2 * GiB), 16), P.cacheBytes(b(2 * GiB), 2)],
    [128 * MiB, 64 * MiB, 32 * MiB, 32 * MiB, 16 * MiB, 128 * MiB], "cache = budget / 16, 32..128 MiB, host size >= 4 MB wins");
eq([P.wholeLoadBytes(100, false), P.wholeLoadBytes(100, true)], [100, 200], "archives count twice");
eq([P.formatBytes(1.9 * GiB), P.formatBytes(300 * MiB), P.formatBytes(10)], ["1.9 GB", "300 MB", "1 MB"], "formatBytes");
ok(P.tooBigMessage(1.9 * GiB, b(1 * GiB)).includes("1.9 GB") && P.tooBigMessage(1.9 * GiB, b(1 * GiB)).includes("Range"), "too-big message names size + Range");

// ---- urlWholeCheck ----
const uw = (r, x, bytes) => P.urlWholeCheck(r, x, b(bytes)) !== null;
eq([
    uw(null, false, 1 * GiB),
    uw({ status: 200, size: null, length: 1.9 * GiB }, false, 1 * GiB),
    uw({ status: 200, size: null, length: 900 * MiB }, false, 1 * GiB),
    uw({ status: 200, size: null, length: 600 * MiB }, true, 1 * GiB),
    uw({ status: 206, size: 4 * MiB, length: 1 }, false, 1 * GiB),
    uw({ status: 206, size: 700 * MiB, length: 1 }, true, 1 * GiB),
    uw({ status: 200, size: null, length: null }, false, 1 * GiB)
], [false, true, false, true, false, true, false], "plain URL whole load vs budget");

// ---- planCheck ----
const pl = (files, boot, opts) => plan(files, boot, opts);
eq(P.startWholeBytes(pl([file("g.cue", 500), file("g.bin", 400 * MiB)], "g.cue")), 500, "streamed track costs nothing up front");
eq(P.startWholeBytes(pl([file("mk2-1.adf", 901120), file("mk2-2.adf", 901120)], "mk2-1.adf", { discs: [{ path: "mk2-1.adf" }, { path: "mk2-2.adf" }] })), 901120, "only disk 1 of a set up front");
eq(P.startWholeBytes(pl([file("sk.zip", 625 * MiB)], "sk.zip")), 1250 * MiB, "boot zip loaded whole counts twice");
eq([
    P.planCheck(pl([file("g.chd", 2 * GiB, { stream: false })], "g.chd"), b(1 * GiB)) !== null,
    P.planCheck(pl([file("g.chd", 2 * GiB)], "g.chd"), b(256 * MiB)) !== null,
    P.planCheck(pl([file("sk.zip", 625 * MiB)], "sk.zip"), b(1 * GiB)) !== null,
    P.planCheck(pl([file("sk.zip", 625 * MiB)], "sk.zip"), b(2 * GiB)) !== null
], [true, false, true, false], "plan too big for RAM only when whole loads exceed the budget");

// ---- link speed ----
eq([P.linkNeedMbit("genesis_plus_gx"), P.linkNeedMbit("pcsx_rearmed"), P.linkNeedMbit("ppsspp"), P.linkNeedMbit("unknown")], [5.6, 11.3, 22.6, 11.3], "link need = drive x 1.41 x 4");
eq([P.slowLink(4, "mednafen_pce"), P.slowLink(8, "mednafen_pce"), P.slowLink(8, "mednafen_psx_hw"), P.slowLink(0, "pcsx_rearmed"), P.slowLink(20, "ppsspp")],
    [true, false, true, false, true], "slow link per drive speed");

// ---- singleImageMember ----
const zf = (entries) => file("d1.zip", 400000, { zip: { entries } });
const sim = (f, files = [f], de = false) => { const m = P.singleImageMember(f, files, de); return m && m.path; };
eq([
    sim(zf([ent("Disk 1.st", 737280)])),
    sim(zf([dir("x/"), ent("x/d.MSA", 400000, 0)])),
    sim(zf([ent("a.st", 1), ent("b.st", 1)])),
    sim(zf([ent("a.st", 1, 12)])),
    sim(zf([ent("noext", 1)])),
    sim(zf([ent("a.st", 1)]), [zf([ent("a.st", 1)]), file("d1.st", 1)]),
    sim(zf([ent("a.st", 1)]), undefined, true),
    sim(file("d1.st", 737280))
], ["d1.st", "d1.MSA", null, null, null, null, null, null], "single-image zipped disk renamed");

// ---- diskPromptDetector ----
const dp = (core, cfg, n) => P.diskPromptDetector(core, cfg, n).on;
eq([dp("puae", {}, 4), dp("hatari", {}, 3), dp("px68k", {}, 5), dp("puae", { autoDiscSwap: false }, 4), dp("puae", {}, 1)],
    [true, false, false, false, false], "disk prompt detector");

// ---- settings: player wins unless the host locks it ----
const ss = (host, player) => { const s = P.streamSettings(host, player); return [s.mode, s.cacheMB, s.preload, s.autoDiscSwap]; };
eq(ss({}, {}), ["auto", null, false, true], "settings defaults: auto, cache auto, preload off, auto swap on");
eq(ss({ streamMode: "whole", streamCacheSize: 48, streamPreload: true, autoDiscSwap: false }, {}), ["whole", 48, true, false], "host values when the player chose nothing");
eq(ss({ streamMode: "whole", streamCacheSize: 48, streamPreload: true, autoDiscSwap: false }, { mode: "stream", cacheSize: "auto", preload: "disabled", autoDiscSwap: "enabled" }),
    ["stream", null, false, true], "player wins over host");
eq(ss({ streamMode: "whole", streamPreload: true, streamLock: true }, { mode: "stream", cacheSize: "256", preload: "disabled", autoDiscSwap: "disabled" }),
    ["whole", null, true, true], "lock=true: host/default for every setting");
eq(ss({ streamMode: "whole", streamLock: ["mode"] }, { mode: "stream", preload: "enabled" }), ["whole", null, true, true], "lock list: only mode locked");
eq(ss({ streamMode: "whole", streamLock: "preload, mode" }, { mode: "stream", preload: "enabled" }), ["whole", null, false, true], "lock as comma string");
eq(ss({ streamMode: "fast", streamCacheSize: 2 }, { mode: "bogus", cacheSize: "99", preload: "yes" }), ["auto", null, false, true], "invalid values ignored");
eq(ss({}, { cacheSize: "128" }), ["auto", 128, false, true], "player cache size");
eq(P.streamSettings({ streamLock: ["mode", "nope"] }, {}).locked, ["mode"], "unknown lock names dropped");
eq(P.streamSettings({ streamMode: "stream" }, { preload: "enabled" }).source, { mode: "host", cacheSize: "default", preload: "player", autoDiscSwap: "default", badge: "default", indexWait: "default" }, "source of each setting");
eq([P.streamSettings({}, {}).indexWait, P.streamSettings({ streamIndexWait: true }, {}).indexWait, P.streamSettings({ streamIndexWait: true }, { indexWait: "disabled" }).indexWait,
    P.streamSettings({ streamIndexWait: true, streamLock: "indexWait" }, { indexWait: "disabled" }).indexWait], [false, true, false, true], "indexWait: default off, host, player, host lock");
eq([P.lockedSettings(undefined).size, P.lockedSettings(false).size, P.lockedSettings(true).size], [0, 0, 6], "lockedSettings");

// ---- modeConfig ----
const mc = (mode, host = {}) => { const c = P.modeConfig(host, P.streamSettings(Object.assign({ streamMode: mode }, host), {})); return [c.streamMode, c.streamGameUrl, c.zipMembers, c.lazyDiscs]; };
eq(mc("auto", { streamGameUrl: false }), ["auto", false, undefined, undefined], "auto keeps host flags");
eq(mc("stream", { streamGameUrl: false, zipMembers: false }), ["stream", true, true, true], "stream mode turns streaming flags on");
eq(mc("whole"), ["whole", undefined, false, false], "whole mode: no members, no lazy disks");
eq(P.modeConfig({ streamCacheSize: 48 }, P.streamSettings({ streamCacheSize: 48 }, { cacheSize: "auto", autoDiscSwap: "disabled" })).streamCacheSize, null, "player cache auto overrides host size");

// ---- whole mode: URL plan, manifest plan, message ----
const upw = (o) => { const p = P.urlPlan(Object.assign({ core: "pcsx_rearmed", url: "http://h/g.chd", discUrl: true, mode: "whole" }, o)); return [p.probe, p.zipIndex, !!p.sizeOnly]; };
eq([upw({}), upw({ streamGameUrl: false }), upw({ url: "blob:x" }), upw({ core: "dosbox_pure", url: "http://h/g.zip", zipUrl: true })],
    [[true, false, true], [true, false, true], [false, false, false], [true, false, true]], "whole mode: size probe only");
const wholeCfg = { streamMode: "whole", lazyDiscs: false, zipMembers: false };
const wp = plan([file("g.chd", 300 * MiB), file("g.cue", 200)], "g.chd", { config: wholeCfg });
eq(wp.map((d) => d.mode), ["whole", "whole"], "whole mode: big CHD loaded whole");
const wz = plan([file("sk.zip", 625 * MiB, { zip: { entries: [ent("sk.iso", 700 * MiB)] } }), file("sk.zip.esidx", 40 * MiB)], "sk.zip", { config: wholeCfg });
eq(wz.map((d) => [d.mode, d.extract]), [["whole", true], ["skip", false]], "whole mode: boot zip unpacked, seek index skipped");
const disks = [file("d1.adf", 901120), file("d2.adf", 901120), file("d3.adf", 901120)];
const wd = plan(disks, "d1.adf", { config: wholeCfg, discs: disks.map((d) => ({ path: d.path })) });
eq(wd.map((d) => [d.mode, !!d.beforeStart]), [["ondemand", true], ["ondemand", true], ["ondemand", true]], "whole mode: every disk of a set before start");
eq(P.startWholeBytes(wd), 3 * 901120, "whole mode: start bytes count every disk");
const wDos = plan([file("game.zip", 400 * MiB)], "game.zip", { dontExtract: true, config: wholeCfg });
eq(wDos.map((d) => [d.mode, d.extract]), [["whole", false]], "whole mode: DOSBox zip given to the core whole");
ok(P.planCheck(wp, b(256 * MiB), "whole").includes("Streaming mode to Auto"), "whole mode too-big message points at the setting");
ok(P.urlWholeCheck({ status: 206, size: 1 * GiB }, false, b(256 * MiB), "whole").includes("Auto"), "whole mode URL too-big message");
ok(!P.urlWholeCheck({ status: 206, size: 1 * GiB }, false, b(256 * MiB)).includes("Auto"), "auto mode message unchanged");

// ---- preloadPlan ----
const pp = (sizes, budget, used) => { const r = P.preloadPlan(sizes.map((n, i) => ({ path: "f" + i, bytes: n })), b(budget), used); return [r.take, r.skip, r.bytes, r.room]; };
eq(pp([100, 200], 1000, 0), [["f0", "f1"], [], 300, 1000], "preload: everything fits");
eq(pp([600, 500, 300], 1000, 0), [["f0", "f2"], ["f1"], 900, 1000], "preload: skips what doesn't fit, keeps going");
eq(pp([100, 0], 1000, 950), [[], ["f0"], 0, 50], "preload: room after whole loads, 0-byte files ignored");
eq(pp([100], 1000, 2000), [[], ["f0"], 0, 0], "preload: no room");

// ---- RAR5 groups ----
{
    const r5 = (name, size, solid, extra = {}) => ent(name, size, "rar5", Object.assign({ solid, dictSize: 32 * MiB, version: 0 }, extra));
    const solidRar = { kind: "rar5", entries: [r5("g.cue", 200, false), r5("g.bin", 600 * MiB, true), r5("t02.wav", 30 * MiB, true)] };
    const mixed = { kind: "rar5", entries: [r5("g.cue", 200, false), r5("g.bin", 600 * MiB, false), ent("readme.txt", 10, 0), r5("small.dat", 5 * MiB, false)] };
    eq(P.rarGroupsOf(solidRar).map((g) => [g.first, g.entries.length, g.size]), [[0, 3, 630 * MiB + 200]], "RAR5: one solid group");
    eq([P.zipIndexUsable(solidRar), P.rarBigGroups(solidRar), P.archiveBigStreams(solidRar), P.needsSeekIndex(solidRar)], [true, [0], 1, true], "RAR5 solid: usable, big group needs the index");
    eq([P.zipIndexUsable(mixed), P.rarBigGroups(mixed)], [true, [1]], "RAR5 non-solid: one group per file, only the big one needs the index");
    const enc = { kind: "rar5", entries: [r5("g.bin", 600 * MiB, false), ent("x.bin", 100, "rar5-encrypted", { solid: false })] };
    eq(P.zipIndexUsable(enc), false, "RAR5 with an encrypted member: not usable");
    const broken = { kind: "rar5", entries: [r5("a.bin", 100, false), ent("b.bin", 100, "rar5-encrypted", { solid: true }), r5("c.bin", 100, true)] };
    eq([P.rarGroupsOf(broken).length, P.zipIndexUsable(broken)], [0, false], "RAR5 solid run broken by an encrypted member: not usable");
    eq([mm(r5("g.bin", 600 * MiB, false), true), mm(r5("g.cue", 200, false), false)], ["stream", "ondemand"], "RAR5 member modes");
    eq(P.zipIndexUsable({ kind: "7z", entries: [r5("g.bin", 100, false)] }), false, "rar5 method only counts in a RAR");
}

console.log(`test-streampolicy: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
