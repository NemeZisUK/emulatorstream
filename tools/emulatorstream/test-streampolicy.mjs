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
    ["chd, auto", { url: "http://h/g.chd", zipUrl: false }, [false, false]],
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
    ["bin/cue, small track", [file("g.cue", 500), file("g (Track 1).bin", 200 * MiB), file("g (Track 2).bin", 4 * MiB)], "g.cue", {}, ["whole", "stream", "whole"]],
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
ok(plan(rows[2][1], "g.chd")[0].reason.includes("stream: false"), "stream:false reason");
ok(plan(rows[1][1], "g.cue")[2].reason.includes("small"), "small file reason");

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

console.log(`test-streampolicy: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
