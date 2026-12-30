#!/usr/bin/env node
// Unit tests for the Doom add-on IWAD detection (data/src/wadinfo.js), with synthetic WADs only.
// node tools/emulatorstream/test-wadinfo.mjs
import * as W from "../../data/src/wadinfo.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// ---- tiny WAD builder
const enc = new TextEncoder();
function n8(s) {
    const b = new Uint8Array(8);
    b.set(enc.encode(s).subarray(0, 8));
    return b;
}
function wad(type, lumps) {
    let size = 12;
    for (const l of lumps) size += l.data.length;
    const dir = size;
    const out = new Uint8Array(size + lumps.length * 16);
    const v = new DataView(out.buffer);
    out.set(enc.encode(type), 0);
    v.setInt32(4, lumps.length, true);
    v.setInt32(8, dir, true);
    let at = 12;
    lumps.forEach((l, i) => {
        out.set(l.data, at);
        const e = dir + i * 16;
        v.setInt32(e, at, true);
        v.setInt32(e + 4, l.data.length, true);
        out.set(n8(l.name), e + 8);
        at += l.data.length;
    });
    return out;
}
const L = (name, data) => ({ name, data: data || new Uint8Array(0) });
function things(types, hexen) {
    const sz = hexen ? 20 : 10, at = hexen ? 10 : 6;
    const b = new Uint8Array(types.length * sz), v = new DataView(b.buffer);
    types.forEach((t, i) => v.setUint16(i * sz + at, t, true));
    return b;
}
function sidedefs(texs) {
    const b = new Uint8Array(texs.length * 30);
    texs.forEach((t, i) => { b.set(n8(t[0] || "-"), i * 30 + 4); b.set(n8(t[1] || "-"), i * 30 + 12); b.set(n8(t[2] || "-"), i * 30 + 20); });
    return b;
}
function sectors(flats) {
    const b = new Uint8Array(flats.length * 26);
    flats.forEach((f, i) => { b.set(n8(f[0]), i * 26 + 4); b.set(n8(f[1]), i * 26 + 12); });
    return b;
}
function texture1(names) {
    // count, offsets, then minimal 22-byte maptexture_t entries (name + header, 0 patches)
    const head = 4 + names.length * 4;
    const b = new Uint8Array(head + names.length * 22), v = new DataView(b.buffer);
    v.setInt32(0, names.length, true);
    names.forEach((n, i) => { const off = head + i * 22; v.setInt32(4 + i * 4, off, true); b.set(n8(n), off); });
    return b;
}
function map(name, { t = [], tex = [], flats = [["FLOOR4_8", "CEIL3_5"]], hexen = false } = {}) {
    const ls = [L(name), L("THINGS", things(t, hexen)), L("LINEDEFS"), L("SIDEDEFS", sidedefs(tex)), L("VERTEXES"), L("SEGS"),
        L("SSECTORS"), L("NODES"), L("SECTORS", sectors(flats)), L("REJECT"), L("BLOCKMAP")];
    if (hexen) ls.push(L("BEHAVIOR", new Uint8Array(16)));
    return ls;
}
const txt = (s) => enc.encode(s);
function iwad(kindLumps, texNames, flatNames) {
    return wad("IWAD", [L("PLAYPAL", new Uint8Array(768)), ...kindLumps.map((n) => L(n, new Uint8Array(1))),
        L("TEXTURE1", texture1(texNames)), L("F_START"), ...flatNames.map((f) => L(f, new Uint8Array(4096))), L("F_END")]);
}

// ---- readWad / listMaps
{
    const w = W.readWad(wad("PWAD", [...map("MAP01", { t: [1, 3001] }), ...map("MAP02")]));
    check("readWad type", w && w.type === "PWAD");
    check("readWad lumps", w.lumps.length === 22, w.lumps.length);
    const maps = W.listMaps(w);
    check("listMaps 2", maps.length === 2 && maps[0].name === "MAP01" && maps[1].name === "MAP02", maps.map((m) => m.name));
    check("map lumps", maps[0].lumps.SECTORS && maps[0].format === "doom");
    check("readWad junk", W.readWad(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])) === null);
    check("readWad short", W.readWad(new Uint8Array(4)) === null);
    const bad = wad("PWAD", [L("A")]);
    new DataView(bad.buffer).setInt32(4, 9999, true);
    check("readWad bad count", W.readWad(bad) === null);
    const hx = W.listMaps(W.readWad(wad("PWAD", map("MAP01", { hexen: true }))));
    check("hexen format", hx[0].format === "hexen");
    const ud = W.listMaps(W.readWad(wad("PWAD", [L("MAP07"), L("TEXTMAP", txt('thing{type=3001;}')), L("ENDMAP")])));
    check("udmf map", ud.length === 1 && ud[0].format === "udmf" && ud[0].name === "MAP07", ud);
}

// ---- names
check("kind doom2.wad", W.kindFromName("DOOM2.WAD") === "doom2");
check("kind Doom II", W.kindFromName("Doom II") === "doom2");
check("kind Doom 2 (Boom)", W.kindFromName("Doom 2 (Boom compatible)") === "doom2");
check("kind TNT", W.kindFromName("TNT") === "tnt");
check("kind Evilution", W.kindFromName("TNT: Evilution") === "tnt");
check("kind Plutonia", W.kindFromName("PLUTONIA.WAD") === "plutonia");
check("kind Final Doom", W.kindFromName("Final Doom") === "final");
check("kind Doom2/Final Doom", W.kindFromName("Doom 2 / Final Doom") === "doom2");
check("kind Ultimate", W.kindFromName("Ultimate Doom") === "doom");
check("kind DOOM", W.kindFromName("DOOM") === "doom");
check("kind Heretic", W.kindFromName("Heretic") === "heretic");
check("kind Hexen", W.kindFromName("HEXEN.WAD") === "hexen");
check("kind freedoom2", W.kindFromName("freedoom2.wad") === "doom2");
check("kind freedoom1", W.kindFromName("freedoom1.wad") === "doom");
check("kind Any", W.kindFromName("Any") === null);

// ---- GAMEINFO / idgames txt
{
    const g = W.parseGameinfo('// comment\nIWAD = "doom2.wad"\nLOAD = "psxdoom.pk3", "mods\\\\x.pk3"\nSTARTUPTITLE = "x"\n');
    check("gameinfo iwad", g.iwad === "doom2.wad", g);
    check("gameinfo load", g.load.length === 2 && g.load[0] === "psxdoom.pk3", g.load);
    check("txt Game", W.parseIdgamesTxt("Title : X\nGame                    : DOOM2\n").kind === "doom2");
    check("txt IWAD Needed", W.parseIdgamesTxt("IWAD Needed : DOOM2.WAD\n").kind === "doom2");
    check("txt Plutonia", W.parseIdgamesTxt("Game : Plutonia\n").kind === "plutonia");
    check("txt Final Doom", W.parseIdgamesTxt("Game : Final Doom\n").kind === "final");
    check("txt free text ignored", W.parseIdgamesTxt("This game, make use of the new doom2 stuff\n") === null);
    check("txt IWAD beats Game", W.parseIdgamesTxt("Game : Doom\nIWAD Needed : plutonia.wad\n").kind === "plutonia");
    check("txt none", W.parseIdgamesTxt("") === null);
}

// ---- detection by maps / things
const det = (lumps, opts, extra) => W.detectIwad([{ name: "addon.wad", bytes: wad("PWAD", lumps) }, ...(extra || [])], opts);
{
    let r = det(map("MAP01", { t: [1, 3001] }));
    check("MAPxx -> doom2", r.kind === "doom2" && r.confidence === "maps", r);
    check("MAPxx alts", r.alts.join() === "plutonia,tnt", r.alts);
    r = det(map("E1M1", { t: [1, 3004] }));
    check("E1 -> doom", r.kind === "doom" && !r.ultimate, r);
    r = det(map("E4M1", { t: [1, 3001] }));
    check("E4 -> doom ultimate", r.kind === "doom" && r.ultimate, r);
    r = det(map("E5M3", { t: [1] }));
    check("E5 (SIGIL style) -> doom ultimate", r.kind === "doom" && r.ultimate, r);
    r = det(map("E2M1", { t: [1, 66, 68, 90] }));
    check("ExMy heretic things -> heretic", r.kind === "heretic", r);
    r = det(map("E1M1", { t: [1, 66, 3001] }));
    check("ExMy mixed with doom-only -> doom", r.kind === "doom", r);
    r = det(map("MAP08", { t: [1, 10030, 107], hexen: true }));
    check("hexen maps -> hexen", r.kind === "hexen", r);
    r = det(map("MAP01", { t: [1, 3001, 9], hexen: true }));
    check("hexen-format doom map (ZDoom) -> doom2", r.kind === "doom2", r);
    r = det([L("MAP01"), L("TEXTMAP", txt('namespace="zdoom";\nthing // 0\n{\ntype = 3001;\n}\nsidedef{texturemiddle="STARTAN3";}\nsector{texturefloor="FLAT1";textureceiling="F_SKY1";}')), L("ENDMAP")]);
    check("udmf -> doom2", r.kind === "doom2", r);
    r = det([L("DEMO1", new Uint8Array(10))]);
    check("no maps -> ambiguous", r.kind === null && r.ambiguous, r);
}

// ---- explicit hints
{
    let r = det([L("GAMEINFO", txt('IWAD = "plutonia.wad"')), ...map("MAP01")]);
    check("GAMEINFO lump wins", r.kind === "plutonia" && r.confidence === "explicit", r);
    r = det(map("MAP01"), {}, [{ name: "addon.txt", bytes: txt("Game : TNT\n") }]);
    check("txt TNT", r.kind === "tnt" && r.confidence === "explicit", r);
    r = det(map("MAP01"), {}, [{ name: "GAMEINFO.txt", bytes: txt('IWAD = "tnt.wad"') }]);
    check("GAMEINFO file", r.kind === "tnt", r);
    r = det(map("MAP01"), { hint: "plutonia" }, [{ name: "a.txt", bytes: txt("Game : TNT\n") }]);
    check("host hint beats txt", r.kind === "plutonia", r);
    r = det(map("MAP01"), {}, [{ name: "a.txt", bytes: txt("Game : Doom\n") }]);
    check("txt 'Doom' on MAPxx -> doom2", r.kind === "doom2", r);
    r = det(map("MAP01", { t: [10030], hexen: true }), {}, [{ name: "a.txt", bytes: txt("Game : Doom2\n") }]);
    check("hexen maps beat a wrong doom2 txt", r.kind === "hexen", r);
    r = det(map("MAP01"), {}, [{ name: "a.txt", bytes: txt("Game : Final Doom\n") }]);
    check("Final Doom without IWADs -> ambiguous", r.ambiguous && ["tnt", "plutonia"].includes(r.kind), r);
}

// ---- textures vs host IWADs
{
    const common = ["STARTAN3", "BROWN1"], commonF = ["FLOOR4_8", "CEIL3_5", "F_SKY1"];
    const inv = {
        doom2: W.iwadInventory(iwad(["MAP01", "D_RUNNIN"], common, commonF)),
        tnt: W.iwadInventory(iwad(["MAP01", "D_RUNNIN"], [...common, "BTNTMETL"], commonF), "tnt"),
        plutonia: W.iwadInventory(iwad(["MAP01", "D_RUNNIN"], [...common, "A-BRICK1"], [...commonF, "RROCK20"]), "plutonia"),
    };
    check("inventory kind doom2", inv.doom2.kind === "doom2");
    check("inventory kind hint", inv.tnt.kind === "tnt");
    check("inventory textures", inv.tnt.textures.has("BTNTMETL") && inv.tnt.flats.has("F_SKY1"));
    let r = det(map("MAP01", { tex: [["STARTAN3"]] }), { inventories: inv });
    check("plain textures -> doom2 (tie)", r.kind === "doom2", r);
    r = det(map("MAP01", { tex: [["BTNTMETL", "BROWN1"]] }), { inventories: inv });
    check("TNT texture -> tnt", r.kind === "tnt" && r.confidence === "textures", r);
    r = det(map("MAP01", { tex: [["BROWN1"]], flats: [["RROCK20", "F_SKY1"]] }), { inventories: inv });
    check("Plutonia flat -> plutonia", r.kind === "plutonia", r);
    r = det(map("MAP01", { tex: [["BTNTMETL"]] }), { inventories: inv }, [{ name: "a.txt", bytes: txt("Game : Final Doom\n") }]);
    check("Final Doom + TNT texture -> tnt, not ambiguous", r.kind === "tnt" && !r.ambiguous, r);
    r = det(map("MAP01", { tex: [["STARTAN3"]] }), { inventories: inv }, [{ name: "a.txt", bytes: txt("Game : Final Doom\n") }]);
    check("Final Doom + plain textures -> ambiguous", r.ambiguous, r);
    r = det(map("MAP01", { tex: [["BTNTMETL"]] }), { inventories: inv }, [{ name: "a.txt", bytes: txt("Game : Plutonia\n") }]);
    check("explicit txt beats textures", r.kind === "plutonia", r);
    // PWAD defines its own texture -> not counted
    r = det([L("TEXTURE1", texture1(["MYTEX"])), ...map("MAP01", { tex: [["MYTEX", "STARTAN3"]] })], { inventories: inv });
    const allFound = (x) => x.reasons.some((s) => s.startsWith("textures: all found"));
    check("own TEXTURE1 not needed", r.kind === "doom2" && allFound(r), r);
    // texture defined in a 2nd PWAD of the set
    r = W.detectIwad([
        { name: "maps.wad", bytes: wad("PWAD", map("MAP01", { tex: [["NEWTEX"]] })) },
        { name: "tex.wad", bytes: wad("PWAD", [L("TEXTURE1", texture1(["NEWTEX"]))]) },
    ], { inventories: inv });
    check("texture from sibling PWAD", r.kind === "doom2" && allFound(r) && r.pwads.length === 2, r);
    r = W.detectIwad([{ name: "maps.wad", bytes: wad("PWAD", map("MAP01", { tex: [["NEWTEX"]] })) }], { inventories: inv });
    check("unknown texture without sibling -> not all found", !allFound(r), r);
    const info = W.inspectPwad(wad("PWAD", map("MAP01", { tex: [["BTNTMETL"]] })));
    const s = W.scoreIwads(info, inv);
    check("scoreIwads order", s[0].kind === "tnt" && s[0].missing === 0 && s[1].missing > 0, s);
}

// ---- archive sets: bundled IWAD, deh, order, standalone
{
    const tnt = wad("IWAD", [L("PLAYPAL", new Uint8Array(768)), L("MAP01"), L("THINGS"), L("D_RUNNIN", new Uint8Array(1))]);
    let r = W.detectIwad([{ name: "TNT.WAD", bytes: tnt }, { name: "TNT31.WAD", bytes: wad("PWAD", map("MAP31")) }]);
    check("bundled IWAD found", r.bundledIwad && r.bundledIwad.name === "TNT.WAD" && r.bundledIwad.kind === "tnt", r.bundledIwad);
    check("bundled pwad listed", r.pwads.join() === "TNT31.WAD", r.pwads);
    r = W.detectIwad([{ name: "doom.wad", bytes: wad("IWAD", [L("PLAYPAL"), L("E1M1"), L("THINGS"), L("D_E1M1")]) }]);
    check("IWAD alone -> bundled, no pwads", r.bundledIwad && r.pwads.length === 0, r);
    r = W.detectIwad([
        { name: "b.wad", bytes: wad("PWAD", map("MAP01")) },
        { name: "a.wad", bytes: wad("PWAD", map("MAP02")) },
        { name: "x.deh", bytes: txt("Patch File for DeHackEd") },
        { name: "readme.doc", bytes: txt("hi") },
    ]);
    check("archive order kept", r.pwads.join() === "b.wad,a.wad", r.pwads);
    check("deh listed", r.dehs.join() === "x.deh");
    check("others listed", r.others.join() === "readme.doc");
    r = W.detectIwad([{ name: "pal.wad", bytes: wad("PWAD", [L("PLAYPAL", new Uint8Array(768)), ...map("MAP01")]) }]);
    check("palette swap only -> not standalone", !r.standalone && r.kind === "doom2", r);
    r = W.detectIwad([{ name: "tc.wad", bytes: wad("PWAD", [L("PLAYPAL", new Uint8Array(768)), L("COLORMAP", new Uint8Array(8704)),
        L("PNAMES", new Uint8Array(4)), L("TEXTURE1", texture1(["T1"])), L("F_START"), L("FL1", new Uint8Array(4096)), L("F_END"), ...map("MAP01")]) }]);
    check("full TC -> standalone flag", r.standalone && r.kind === "doom2", r);
    r = W.detectIwad([
        { name: "mod.pk3/maps/map01.wad", bytes: wad("PWAD", map("MAP01", { hexen: true, t: [3001] })) },
        { name: "z.wad", bytes: wad("PWAD", [L("ZSCRIPT", txt("version 4")), L("DECORATE", txt("actor")), L("UMAPINFO", txt("map MAP01 {}"))]) },
        { name: "p.deh", bytes: txt("Patch") },
    ]);
    for (const f of ["pk3", "zscript", "decorate", "umapinfo", "hexen-maps", "dehacked"]) check("feature " + f, r.features.includes(f), r.features);
    r = det([L("MAP01"), L("TEXTMAP", txt("thing{type=1;}")), L("ENDMAP")]);
    check("feature udmf", r.features.includes("udmf") && !r.features.includes("pk3"), r.features);
}

// ---- pickIwad / buildM3u
{
    const iwads = { doom2: "/i/DOOM2.WAD", "PLUTONIA.WAD": "/i/PLUTONIA.WAD", tnt: "/i/TNT.WAD" };
    check("pick doom2", W.pickIwad({ kind: "doom2", alts: ["plutonia", "tnt"] }, iwads).url === "/i/DOOM2.WAD");
    check("pick by file-name key", W.pickIwad({ kind: "plutonia", alts: [] }, iwads).url === "/i/PLUTONIA.WAD");
    check("pick doom2 falls back to plutonia", W.pickIwad({ kind: "doom2", alts: [] }, { plutonia: "/p" }).url === "/p");
    check("pick tnt never doom2", W.pickIwad({ kind: "tnt", alts: [] }, { doom2: "/d" }) === null);
    check("pick none", W.pickIwad({ kind: "heretic", alts: [] }, iwads) === null);
    check("pick null", W.pickIwad(null, iwads) === null);
    const m = W.buildM3u("/home/web_user/retroarch/system/prboom/DOOM2.WAD", ["b.wad", "a.wad"], ["x.deh"]);
    const lines = m.trim().split("\n");
    check("m3u order", lines[1].endsWith("DOOM2.WAD") && lines[2] === "b.wad" && lines[3] === "a.wad" && lines[4] === "x.deh", lines);
    check("m3u comment", lines[0].startsWith("#"));
    check("kindTitle", W.kindTitle("plutonia") === "Final Doom: The Plutonia Experiment" && W.kindTitle(null) === "an IWAD");
}

console.log(`wadinfo: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
