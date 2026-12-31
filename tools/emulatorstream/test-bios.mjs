#!/usr/bin/env node
// Unit tests for the BIOS table + planner (data/src/bios.js, data/src/md5.js).
// node tools/emulatorstream/test-bios.mjs
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { md5 } from "../../data/src/md5.js";
import * as B from "../../data/src/bios.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const nodeMd5 = (b) => createHash("md5").update(b).digest("hex");

// md5
check("md5 empty", md5(new Uint8Array(0)) === "d41d8cd98f00b204e9800998ecf8427e", md5(new Uint8Array(0)));
check("md5 abc", md5(new TextEncoder().encode("abc")) === "900150983cd24fb0d6963f7d28e17f72");
for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 4096, 65537, 524288]) {
    const b = randomBytes(n);
    check("md5 len " + n, md5(new Uint8Array(b)) === nodeMd5(b));
}
check("md5 ArrayBuffer", md5(new Uint8Array([1, 2, 3]).buffer) === nodeMd5(Buffer.from([1, 2, 3])));

// table sanity
for (const [hash, d] of B.KNOWN) check("md5 format " + d.name, /^[0-9a-f]{32}$/.test(hash));
for (const [core, t] of Object.entries(B.CORES)) {
    const slots = new Set(t.slots.map((s) => s.as));
    for (const r of t.need || []) for (const n of (r.all || r.one)) check(core + " need slot exists " + n, slots.has(n));
    if (t.unknownAs) check(core + " unknownAs slot", slots.has(t.unknownAs));
    for (const s of t.slots) check(core + " slot has a known dump or name " + s.as, s.kinds.length > 0);
}

// helpers
const dump = (name, path) => {
    const e = [...B.KNOWN].find(([, d]) => d.name === name);
    return { path: path || name, md5: e[0], ...e[1], known: true };
};
const unknown = (path) => ({ path, md5: "0".repeat(32), known: false });
const moved = (p, from, to) => p.moves.some((m) => m.from === from && m.to === to);
const copied = (p, from, to) => p.copies.some((m) => m.from === from && m.to === to);
const slotOf = (p, as) => p.used.find((u) => u.slot === as);

// unknown core
check("unknown core → null", B.planBios("nope", [], {}) === null);

// PC-98: the IDE BIOS is only used for hard disk images
const np2 = () => [dump("bios.rom", "np2kai/bios.rom"), dump("d8000.rom", "np2kai/d8000.rom")];
let p = B.planBios("np2kai", np2(), { ext: "hdm" });
check("np2kai floppy drops d8000", p.drop.length === 1 && p.drop[0] === "np2kai/d8000.rom" && !slotOf(p, "np2kai/d8000.rom"), p.drop);
check("np2kai floppy keeps bios.rom", !!slotOf(p, "np2kai/bios.rom") && p.status === "real" && !p.unused.length);
p = B.planBios("np2kai", np2(), { ext: "m3u" });
check("np2kai m3u drops d8000", p.drop.length === 1, p.drop);
p = B.planBios("np2kai", np2(), { ext: "hdi" });
check("np2kai hdi keeps d8000", !p.drop.length && !!slotOf(p, "np2kai/d8000.rom"), p.drop);
p = B.planBios("np2kai", [dump("d8000.rom", "ide.bin")], { ext: "fdi" });
check("np2kai renamed IDE BIOS dropped too", p.drop[0] === "ide.bin" && !p.moves.length, p);

// PS1: Simon's scph1000 (J) + scph7502 (E)
p = B.planBios("mednafen_psx_hw", [dump("scph1000.bin"), dump("scph7502.bin")], { disc: true });
check("psx J moved", moved(p, "scph1000.bin", "scph5500.bin"), p.moves);
check("psx E moved", moved(p, "scph7502.bin", "scph5502.bin"), p.moves);
check("psx U stand-in copy", p.copies.length === 1 && p.copies[0].to === "scph5501.bin", p.copies);
check("psx U stand-in how", slotOf(p, "scph5501.bin").how === "stand-in");
check("psx status real", p.status === "real", p.status);
check("psx no missing", p.missing === null);
p = B.planBios("mednafen_psx_hw", [], { disc: true });
check("beetle no bios → missing", p.status === "missing" && p.missing.length === 3, p);
check("beetle missing text", B.missingText("mednafen_psx_hw", p) === "PlayStation needs one of: scph5500.bin, scph5501.bin, scph5502.bin");
check("describe slot", B.describeSlot("mednafen_psx_hw", "scph5501.bin") === "scph5501.bin (md5 490f666e1afb15b7362b406ed1cea246)");
p = B.planBios("pcsx_rearmed", [], { disc: true });
check("pcsx no bios → builtin", p.status === "builtin" && p.builtin === "HLE BIOS", p);
// file named like a slot but really another region
p = B.planBios("pcsx_rearmed", [dump("scph7502.bin", "scph5501.bin")], {});
check("misnamed E → 5502", moved(p, "scph5501.bin", "scph5502.bin"), p.moves);
check("misnamed: 5501 stand-in from new path", copied(p, "scph5502.bin", "scph5501.bin"), p.copies);
// right name, right file → no move
p = B.planBios("pcsx_rearmed", [dump("scph5501.bin")], {});
check("exact name no move", p.moves.length === 0 && slotOf(p, "scph5501.bin").how === "verified");
// case-insensitive name
p = B.planBios("pcsx_rearmed", [unknown("SCPH5501.BIN")], {});
check("unknown with slot name kept", p.moves.length === 0 && p.status === "unverified", p);
// unknown name + unknown hash: left alone (core may scan)
p = B.planBios("pcsx_rearmed", [unknown("mybios.rom")], {});
check("pcsx unknown → scph5501", moved(p, "mybios.rom", "scph5501.bin") && p.status === "unverified", p);
p = B.planBios("genesis_plus_gx", [unknown("mybios.rom")], { disc: true });
check("gpgx unknown left alone", p.moves.length === 0 && p.unused[0] === "mybios.rom" && p.status === "missing", p);

// Mega CD
p = B.planBios("genesis_plus_gx", [dump("bios_CD_E.bin", "eu_mcd1_9210.bin")], { disc: true });
check("megacd E renamed", moved(p, "eu_mcd1_9210.bin", "bios_CD_E.bin"), p.moves);
check("megacd no cross-region stand-in", p.copies.length === 0);
p = B.planBios("genesis_plus_gx", [], { disc: false, ext: "md" });
check("md cart no bios needed", p.status === "none", p.status);
p = B.planBios("genesis_plus_gx", [], { disc: true });
check("megacd disc no bios → missing", p.status === "missing", p.status);
p = B.planBios("genesis_plus_gx", [dump("bios_E.sms", "sms.bin")], {});
check("sms E/U dump fills E then U stand-in? (no fallback)", moved(p, "sms.bin", "bios_E.sms") && p.copies.length === 0, p);

// PCE CD: only a v2 card → stand-in for syscard3
p = B.planBios("mednafen_pce", [dump("syscard2.pce", "cd2.pce")], { disc: true });
check("pce v2 moved", moved(p, "cd2.pce", "syscard2.pce"), p.moves);
check("pce v3 stand-in", copied(p, "syscard2.pce", "syscard3.pce"), p.copies);
check("pce ok", p.status === "real", p.status);
p = B.planBios("mednafen_pce", [dump("syscard3.pce", "syscard3u.pce")].map((f) => ({ ...f, region: "U" })), { disc: true });
check("pce US card → syscard3", moved(p, "syscard3u.pce", "syscard3.pce"), p.moves);
p = B.planBios("mednafen_pce", [], { disc: false, ext: "pce" });
check("pce hucard no bios", p.status === "none");

// PC-FX unknown dump
p = B.planBios("mednafen_pcfx", [unknown("bios.bin")], { disc: true });
check("pcfx unknown → pcfx.rom", moved(p, "bios.bin", "pcfx.rom") && p.status === "unverified", p);

// Saturn: real names to saturn_bios.bin
p = B.planBios("yabause", [dump("mpr-17933.bin")], { disc: true });
check("saturn renamed", moved(p, "mpr-17933.bin", "saturn_bios.bin"), p.moves);
p = B.planBios("yabause", [], { disc: true });
check("saturn HLE", p.status === "builtin");
p = B.planBios("yabasanshiro", [], { disc: true });
check("yabasanshiro no bios → missing", p.status === "missing" && p.missing.join() === "saturn_bios.bin", p);
check("yabasanshiro missing text", B.missingText("yabasanshiro", p) === "Sega Saturn needs: saturn_bios.bin", B.missingText("yabasanshiro", p));
p = B.planBios("yabasanshiro", [dump("mpr-17933.bin")], { disc: true });
check("yabasanshiro renamed", moved(p, "mpr-17933.bin", "saturn_bios.bin") && p.status === "real", p.moves);

// Neo Geo CD subfolder
p = B.planBios("neocd", [dump("neocd_z.rom", "neocd/neocd_z.rom")], { disc: true });
check("neocd exact", p.moves.length === 0 && p.status === "real", p);
p = B.planBios("neocd", [dump("neocd_z.rom", "neocd/cdz.bin")], { disc: true });
check("neocd renamed in subdir", moved(p, "neocd/cdz.bin", "neocd/neocd_z.rom"), p.moves);
p = B.planBios("neocd", [dump("ng-lo.rom", "neocd/ng-lo.rom")], { disc: true });
check("neocd y-zoom only → missing", p.status === "missing", p);

// CD-i zip by name / unknown
p = B.planBios("same_cdi", [unknown("cdimono1.zip")], { disc: true });
check("cdi zip by name", p.moves.length === 0 && p.status === "unverified");
p = B.planBios("same_cdi", [unknown("cdi-bios.zip")], { disc: true });
check("cdi unknown zip → cdimono1.zip", moved(p, "cdi-bios.zip", "cdimono1.zip"));

// Amiga
p = B.planBios("puae", [], { disc: false, ext: "lha" });
check("amiga floppy → AROS", p.status === "builtin" && p.builtin === "AROS Kickstart");
p = B.planBios("puae", [dump("kick40060.CD32", "amiga-os-310-cd32.rom")], { disc: true });
check("cd32 missing ext", p.status === "missing" && p.missing.join() === "kick40060.CD32.ext", p.missing);
p = B.planBios("puae", [dump("kick40060.CD32", "a.rom"), dump("kick40060.CD32.ext", "b.rom")], { disc: true });
check("cd32 both renamed", moved(p, "a.rom", "kick40060.CD32") && moved(p, "b.rom", "kick40060.CD32.ext") && p.status === "real", p);
p = B.planBios("puae", [dump("kick34005.A500"), dump("kick34005.CDTV")], { disc: true, cdtv: true });
check("cdtv ok", p.status === "real", p);
p = B.planBios("puae", [dump("kick40060.CD32"), dump("kick40060.CD32.ext")], { disc: true, cdtv: true });
check("cdtv with cd32 roms → missing", p.status === "missing", p.missing);

// X68000
p = B.planBios("px68k", [dump("iplrom.dat", "keropi/iplrom.dat"), dump("cgrom.dat", "keropi/cgrom.dat")], {});
check("x68k ok", p.status === "real" && p.moves.length === 0, p);
p = B.planBios("px68k", [dump("cgrom.dat", "keropi/cgrom.dat")], {});
check("x68k missing ipl", p.status === "missing" && p.missing[0] === "keropi/iplrom.dat");
p = B.planBios("px68k", [dump("iplromxv.dat", "keropi/iplromxv.dat"), dump("cgrom.dat", "keropi/cgrom.dat")], {});
check("x68k XVI ipl stand-in", copied(p, "keropi/iplromxv.dat", "keropi/iplrom.dat") || moved(p, "keropi/iplromxv.dat", "keropi/iplrom.dat"), p);
check("x68k XVI ok", p.status === "real", p.status);

// Atari ST: TOS sniffed
const tos = new Uint8Array(262144);
tos[0] = 0x60; tos[1] = 0x2e; tos[2] = 0x02; tos[3] = 0x06;
const id = B.identify(tos);
check("sniff TOS 2.06", id.kind === "tos" && /TOS 2\.06/.test(id.desc) && !id.known, id);
check("sniff not TOS", B.identify(new Uint8Array(262144)).kind === undefined);
p = B.planBios("hatari", [{ path: "tos206.img", ...id }], {});
check("hatari tos renamed", moved(p, "tos206.img", "tos.img") && p.status === "real", p);
p = B.planBios("hatari", [], {});
check("hatari no tos → missing", p.status === "missing");

// Free BIOS set: shipped file matches its pin, is known as free, real BIOS wins
for (const [core, f] of Object.entries(B.FREE)) {
    check(core + " free in CORES", !!B.CORES[core]);
    check(core + " free slot exists", B.CORES[core].slots.some((s) => s.as === f.as));
    const bytes = fs.readFileSync(new URL("../../data/" + f.file, import.meta.url));
    check(core + " free file size", bytes.length === f.size, bytes.length);
    check(core + " free file md5", nodeMd5(bytes) === f.md5);
    const fid = B.identify(new Uint8Array(bytes));
    check(core + " free identified", fid.known && fid.free && B.isFreeBios(fid.md5), fid);
    p = B.planBios(core, [{ path: f.as, ...fid }], {});
    check(core + " free → status free", p.status === "free" && p.freeBios === f.name && slotOf(p, f.as).how === "free", p);
    p = B.planBios(core, [{ path: "x/" + f.file.split("/").pop(), ...fid }], {});
    check(core + " free renamed", p.status === "free" && moved(p, "x/" + f.file.split("/").pop(), f.as), p.moves);
}
p = B.planBios("hatari", [{ path: "tos206.img", ...id }], {});
check("hatari real tos → not free", p.status === "real" && p.freeBios === "EmuTOS 1.4");
check("free md5 not real", !B.isFreeBios(dump("tos.img").md5));
check("no free for mednafen_pcfx", !B.FREE.mednafen_pcfx && B.planBios("mednafen_pcfx", [], {}).freeBios === null);

// FDS + 64DD by extension
check("fds needs disksys", B.planBios("fceumm", [], { ext: "fds" }).status === "missing");
check("nes cart ok", B.planBios("fceumm", [], { ext: "nes" }).status === "none");
check("64dd needs ipl", B.planBios("mupen64plus_next", [], { ext: "ndd" }).missing[0] === "Mupen64plus/IPL.n64");
p = B.planBios("mupen64plus_next", [dump("IPL.n64", "64DD_IPL.bin")], { ext: "ndd" });
check("64dd ipl moved to subdir", moved(p, "64DD_IPL.bin", "Mupen64plus/IPL.n64"), p.moves);

// MSX: C-BIOS in the core for carts/tapes, real MSX2+ set for disks
const SR = "Machines/Shared Roms/";
const msx2p = ["MSX2P.rom", "MSX2PEXT.rom", "MSX2PMUS.rom", "KANJI.rom", "MSXKANJI.rom", "PANASONICDISK.rom", "XBASIC2.rom", "MOONSOUND.rom"];
p = B.planBios("bluemsx", [], { ext: "rom" });
check("msx cart no bios → builtin C-BIOS", p.status === "builtin" && /C-BIOS/.test(p.builtin), p);
check("msx cas no bios → builtin", B.planBios("bluemsx", [], { ext: "cas" }).status === "builtin");
p = B.planBios("bluemsx", [], { ext: "dsk" });
check("msx disk no bios → missing 8", p.status === "missing" && p.missing.length === 8, p.missing);
check("msx disk missing text", B.missingText("bluemsx", p).startsWith("MSX needs: MSX2P.rom, MSX2PEXT.rom"));
check("msx m3u no bios → missing", B.planBios("bluemsx", [], { ext: "m3u" }).status === "missing");
const loose = msx2p.map((n) => dump(n, n.toUpperCase()));
p = B.planBios("bluemsx", loose, { ext: "dsk" });
check("msx loose uppercase names → Shared Roms", p.status === "real" && msx2p.every((n) => moved(p, n.toUpperCase(), SR + n)), p.moves);
p = B.planBios("bluemsx", msx2p.map((n) => dump(n, SR + n)), { ext: "dsk" });
check("msx tree in place → no moves", p.status === "real" && p.moves.length === 0, p.moves);
p = B.planBios("bluemsx", [dump("MSX2P.rom", "x/a.bin"), dump("MSX.rom", "b.rom")], { ext: "rom" });
check("msx renamed by md5", moved(p, "x/a.bin", SR + "MSX2P.rom") && moved(p, "b.rom", SR + "MSX.rom"), p.moves);
p = B.planBios("bluemsx", loose.slice(1), { ext: "dsk" });
check("msx disk one missing", p.status === "missing" && p.missing.length === 1 && p.missing[0] === SR + "MSX2P.rom", p.missing);

// identify known
const scph = B.identify(new Uint8Array(0));
check("identify unknown", scph.known === false && scph.md5 === "d41d8cd98f00b204e9800998ecf8427e");
check("isDiscName", B.isDiscName("x.CHD?sig=1") && !B.isDiscName("x.zip"));

// unneededBios: what a host's whole-platform firmware list adds beyond the game's rule
{
    const known = (name, path) => {
        const e = [...B.KNOWN].find(([, d]) => d.name === name);
        return e ? { path: path || name, md5: e[0], ...e[1], known: true } : null;
    };
    const ncd = ["front-sp1.bin", "top-sp1.bin", "neocd_z.rom", "uni-bioscd.rom", "ng-lo.rom"].map((n) => known(n, "neocd/" + n)).filter(Boolean);
    check("unneeded neocd fixtures", ncd.length >= 4, ncd.map((f) => f.path));
    const drop = B.unneededBios("neocd", ncd.concat([{ path: "neocd/readmecd.txt", md5: "x", known: false }]), { disc: true });
    check("unneeded neocd keeps CDZ", !drop.includes("neocd/neocd_z.rom") && drop.includes("neocd/front-sp1.bin") && drop.includes("neocd/readmecd.txt"), drop);
    check("unneeded neocd drops all others", drop.length === ncd.length, drop);
    const x68 = ["iplrom.dat", "cgrom.dat", "iplrom30.dat", "iplromxv.dat"].map((n) => known(n, "keropi/" + n)).filter(Boolean);
    const dx = B.unneededBios("px68k", x68, {});
    check("unneeded px68k keeps ipl+cg", !dx.includes("keropi/iplrom.dat") && !dx.includes("keropi/cgrom.dat") && dx.includes("keropi/iplrom30.dat"), dx);
    check("unneeded no rule -> none", B.unneededBios("gambatte", [{ path: "gb_bios.bin", known: false }], {}).length === 0);
    check("unneeded nothing usable -> keep all", B.unneededBios("px68k", [{ path: "keropi/x.dat", md5: "y", known: false }], {}).length === 0);
}

// Doom IWADs: told apart by their lumps, renamed to the name prboom looks for
{
    const wad = (magic, lumps) => {
        const dir = 12, b = new Uint8Array(dir + lumps.length * 16);
        b.set(new TextEncoder().encode(magic), 0);
        const v = new DataView(b.buffer);
        v.setInt32(4, lumps.length, true);
        v.setInt32(8, dir, true);
        lumps.forEach((n, i) => b.set(new TextEncoder().encode(n), dir + i * 16 + 8));
        return b;
    };
    const d2 = B.identify(wad("IWAD", ["PLAYPAL", "MAP01", "D_RUNNIN"]));
    check("iwad doom2", d2.kind === "doom2-iwad" && d2.name === "doom2.wad" && !d2.known, d2);
    check("iwad doom", B.identify(wad("IWAD", ["E1M1", "D_E1M1"])).kind === "doom-iwad");
    check("iwad heretic", B.identify(wad("IWAD", ["E1M1", "MUS_E1M1"])).kind === "heretic-iwad");
    check("pwad not an iwad", B.identify(wad("PWAD", ["MAP01", "D_RUNNIN"])).kind === undefined);
    check("broken dir not an iwad", B.sniffIwad(new Uint8Array([73, 87, 65, 68, 5, 0, 0, 0, 255, 255, 0, 0])) === null);
    const f = (path, bytes) => ({ path, ...B.identify(bytes) });
    let p = B.planBios("prboom", [f("prboom/MyDoom2.WAD", wad("IWAD", ["MAP01", "D_RUNNIN"]))], {});
    check("prboom sniffed doom2 renamed", moved(p, "prboom/MyDoom2.WAD", "prboom/doom2.wad") && slotOf(p, "prboom/doom2.wad").how === "recognised", p);
    p = B.planBios("prboom", [f("prboom/TNT.WAD", wad("IWAD", ["MAP01", "D_RUNNIN"]))], {});
    check("prboom tnt keeps its name", p.moves.length === 0 && slotOf(p, "prboom/tnt.wad"), p);
    p = B.planBios("prboom", [f("prboom/DOOM.WAD", wad("IWAD", ["E1M1", "D_E1M1"]))], {});
    check("prboom DOOM.WAD in place", p.moves.length === 0 && slotOf(p, "prboom/doom.wad"), p);
    check("prboom nothing = builtin, nothing missing", B.planBios("prboom", [], {}).status === "builtin" && !B.planBios("prboom", [], {}).missing);
    p = B.planBios("uzdoom", [f("prboom/MyHexen.WAD", wad("IWAD", ["MAP01", "BEHAVIOR"]))], {});
    check("uzdoom sniffed hexen renamed", moved(p, "prboom/MyHexen.WAD", "prboom/hexen.wad") && slotOf(p, "prboom/hexen.wad").how === "recognised", p);
    p = B.planBios("uzdoom", [f("prboom/s.wad", wad("IWAD", ["MAP01", "SCRIPT00", "ENDSTRF"]))], {});
    check("uzdoom sniffed strife renamed", moved(p, "prboom/s.wad", "prboom/strife1.wad"), p);
    check("uzdoom nothing = builtin", B.planBios("uzdoom", [], {}).status === "builtin");
}

console.log((fail ? "FAILED " : "OK ") + pass + "/" + (pass + fail));
process.exit(fail ? 1 : 0);
