#!/usr/bin/env node
// Unit tests for the Doom boot plan (data/src/doomboot.js), with synthetic WADs only.
// node tools/emulatorstream/test-doomboot.mjs
import * as D from "../../data/src/doomboot.js";
import * as W from "../../data/src/wadinfo.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// ---- tiny WAD builder (same as test-wadinfo.mjs)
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
    const head = 4 + names.length * 4;
    const b = new Uint8Array(head + names.length * 22), v = new DataView(b.buffer);
    v.setInt32(0, names.length, true);
    names.forEach((n, i) => { const off = head + i * 22; v.setInt32(4 + i * 4, off, true); b.set(n8(n), off); });
    return b;
}
function map(name, { tex = [], flats = [["FLOOR4_8", "CEIL3_5"]] } = {}) {
    return [L(name), L("THINGS", new Uint8Array(10)), L("LINEDEFS"), L("SIDEDEFS", sidedefs(tex)), L("VERTEXES"), L("SEGS"),
        L("SSECTORS"), L("NODES"), L("SECTORS", sectors(flats)), L("REJECT"), L("BLOCKMAP")];
}
function iwad(kindLumps, texNames, flatNames) {
    const lumps = kindLumps.flatMap((n) => (/^(E\dM\d|MAP\d\d)$/.test(n) ? map(n) : [L(n, new Uint8Array(1))]));
    return wad("IWAD", [L("PLAYPAL", new Uint8Array(768)), ...lumps,
        L("TEXTURE1", texture1(texNames)), L("F_START"), ...flatNames.map((f) => L(f, new Uint8Array(64))), L("F_END")]);
}
const FLATS = ["FLOOR4_8", "CEIL3_5"];
const DOOM2 = iwad(["MAP01", "D_RUNNIN"], ["STARTAN3", "BIGDOOR1"], FLATS);
const TNT = iwad(["MAP01", "D_RUNNIN"], ["STARTAN3", "BIGDOOR1", "TNTDOOR"], FLATS);
const PLUT = iwad(["MAP01", "D_RUNNIN"], ["STARTAN3", "BIGDOOR1", "PLUTWALL"], FLATS);
const DOOMU = iwad(["E1M1", "D_E1M1", "E4M1"], ["STARTAN3"], FLATS);
const DOOM19 = iwad(["E1M1", "D_E1M1"], ["STARTAN3"], FLATS);
const pwad = (lumps) => wad("PWAD", lumps);
const NERVE = pwad(map("MAP01", { tex: [["STARTAN3"]] }));
const TNTADD = pwad(map("MAP01", { tex: [["TNTDOOR"]] }));
const FINAL = pwad(map("MAP01", { tex: [["STARTAN3"]] }));
const txt = (s) => enc.encode(s);

// ---- nothing to do
{
    check("iwad alone", D.planDoomBoot({ boot: "DOOM2.WAD", files: [{ name: "DOOM2.WAD", bytes: DOOM2 }] }).action === "none");
    check("m3u boot", D.planDoomBoot({ boot: "game.m3u", files: [{ name: "a.wad", bytes: NERVE }] }).action === "none");
    const two = D.planDoomBoot({ boot: "DOOM2.WAD", files: [{ name: "DOOM2.WAD", bytes: DOOM2 }, { name: "TNT.WAD", bytes: TNT }] });
    check("two iwads, no add-ons", two.action === "none", two);
    check("empty boot", D.planDoomBoot({ boot: "", files: [] }).action === "none");
}

// ---- local IWAD (slot / firmware)
{
    const p = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], local: [{ path: "/prboom/DOOM2.WAD", bytes: DOOM2 }] });
    check("nerve local action", p.action === "boot", p.action);
    check("nerve local iwad", p.iwad && p.iwad.path === "/prboom/DOOM2.WAD", p.iwad);
    check("nerve loads", JSON.stringify(p.loads) === '["NERVE.WAD"]', p.loads);
    check("nerve m3u name", p.m3u === "NERVE.m3u", p.m3u);
    check("nerve kind", p.kind === "doom2", p.kind);
    const sub = D.planDoomBoot({ boot: "addons/x.wad", files: [{ name: "addons/x.wad", bytes: NERVE }], local: [{ path: "/DOOM2.WAD", bytes: DOOM2 }] });
    check("m3u keeps folder", sub.m3u === "addons/x.m3u", sub.m3u);
    const pwadOnly = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], local: [{ path: "/prboom/x.wad", bytes: NERVE }] });
    check("local PWAD isn't an IWAD", pwadOnly.action === "missing", pwadOnly.action);
}

// ---- host list
{
    const p = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], host: { doom2: "/iwads/doom2.zip", doom: "/iwads/doom.zip" } });
    check("host doom2 url", p.action === "boot" && p.iwad.url === "/iwads/doom2.zip" && p.iwad.kind === "doom2", p);
    const byName = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], host: { "DOOM2.WAD": "/i/DOOM2.WAD" } });
    check("host keyed by file name", byName.iwad && byName.iwad.url === "/i/DOOM2.WAD", byName);
    const fallback = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], host: { plutonia: "/i/p.zip" } });
    check("doom2 content falls back to plutonia", fallback.iwad && fallback.iwad.kind === "plutonia", fallback);
    const localFirst = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], local: [{ path: "/prboom/DOOM2.WAD", bytes: DOOM2 }], host: { doom2: "/i/d2.zip" } });
    check("local wins over host", localFirst.iwad.path === "/prboom/DOOM2.WAD", localFirst.iwad);
    const missing = D.planDoomBoot({ boot: "NERVE.WAD", files: [{ name: "NERVE.WAD", bytes: NERVE }], host: { heretic: "/i/h.zip" } });
    check("missing doom2", missing.action === "missing" && missing.kind === "doom2" && missing.title === "Doom II", missing);
    const tc = pwad([L("PLAYPAL", new Uint8Array(768)), L("COLORMAP", new Uint8Array(10)), L("PNAMES", new Uint8Array(4)), L("TEXTURE1", texture1(["X"])),
        L("F_START"), L("MYFLAT", new Uint8Array(64)), L("F_END"), ...map("MAP01", { tex: [["X"]], flats: [["MYFLAT", "MYFLAT"]] })]);
    check("standalone TC boots alone", D.planDoomBoot({ boot: "tc.wad", files: [{ name: "tc.wad", bytes: tc }] }).action === "none");
}

// ---- bundled IWAD (Evilution zip: TNT.WAD + TNT31.WAD)
{
    const p = D.planDoomBoot({ boot: "TNT.WAD", files: [{ name: "TNT.WAD", bytes: TNT }, { name: "TNT31.WAD", bytes: pwad(map("MAP31")) }], local: [{ path: "/prboom/DOOM2.WAD", bytes: DOOM2 }] });
    check("evilution bundled", p.action === "boot" && p.iwad.path === "TNT.WAD", p);
    check("evilution kind tnt", p.kind === "tnt", p.kind);
    check("evilution loads TNT31", JSON.stringify(p.loads) === '["TNT31.WAD"]', p.loads);
    check("evilution m3u", p.m3u === "TNT.m3u", p.m3u);
    const other = D.planDoomBoot({ boot: "TNT.WAD", files: [{ name: "TNT.WAD", bytes: TNT }, { name: "DOOM2.WAD", bytes: DOOM2 }, { name: "fix.wad", bytes: NERVE }] });
    check("second IWAD not loaded as add-on", p.action === "boot" && !other.loads.includes("DOOM2.WAD") && other.iwad.path === "TNT.WAD", other);
}

// ---- textures by Range (inventories), ask, remembered, hint
{
    const host = { doom2: "/i/DOOM2.WAD", tnt: "/i/TNT.WAD", plutonia: "/i/PLUTONIA.WAD" };
    const first = D.planDoomBoot({ boot: "t.wad", files: [{ name: "t.wad", bytes: TNTADD }], host });
    check("asks for inventories", first.action === "inventories" && first.kinds.join() === "doom2,plutonia,tnt", first);
    check("inventory urls", first.urls && first.urls.tnt === "/i/TNT.WAD", first.urls);
    const inventories = { doom2: W.iwadInventory(DOOM2, "doom2"), tnt: W.iwadInventory(TNT, "tnt"), plutonia: W.iwadInventory(PLUT, "plutonia") };
    const second = D.planDoomBoot({ boot: "t.wad", files: [{ name: "t.wad", bytes: TNTADD }], host, inventories, inventoriesTried: true });
    check("textures pick tnt", second.action === "boot" && second.iwad.kind === "tnt", second);
    const tried = D.planDoomBoot({ boot: "t.wad", files: [{ name: "t.wad", bytes: TNTADD }], host, inventoriesTried: true });
    check("no loop after a failed read", tried.action === "boot" && tried.iwad.kind === "doom2", tried);
    const zips = D.planDoomBoot({ boot: "t.wad", files: [{ name: "t.wad", bytes: TNTADD }], host: { doom2: "/i/d2.zip", tnt: "/i/tnt.zip" } });
    check("zipped host IWADs: no Range read", zips.action === "boot" && zips.iwad.kind === "doom2", zips);
    const localTex = D.planDoomBoot({ boot: "t.wad", files: [{ name: "t.wad", bytes: TNTADD }], local: [{ path: "/prboom/DOOM2.WAD", bytes: DOOM2 }, { path: "/prboom/TNT.WAD", bytes: TNT }] });
    check("local IWAD textures pick tnt", localTex.iwad && localTex.iwad.path === "/prboom/TNT.WAD", localTex);

    const fd = [{ name: "fd.wad", bytes: FINAL }, { name: "fd.txt", bytes: txt("Title : x\nGame : Final Doom\n") }];
    const ask = D.planDoomBoot({ boot: "fd.wad", files: fd, host, inventories, inventoriesTried: true });
    check("final doom tie asks", ask.action === "ask" && ask.choices.includes("tnt") && ask.choices.includes("plutonia"), ask);
    const remembered = D.planDoomBoot({ boot: "fd.wad", files: fd, host, inventories, inventoriesTried: true, remembered: "plutonia" });
    check("remembered plutonia", remembered.action === "boot" && remembered.iwad.kind === "plutonia", remembered);
    const gone = D.planDoomBoot({ boot: "fd.wad", files: fd, host: { tnt: "/i/TNT.WAD" }, remembered: "plutonia" });
    check("remembered but not offered", gone.action === "boot" && gone.iwad.kind === "tnt", gone);
    const hint = D.planDoomBoot({ boot: "n.wad", files: [{ name: "n.wad", bytes: NERVE }], host, hint: "PLUTONIA.WAD" });
    check("host hint wins", hint.action === "boot" && hint.iwad.kind === "plutonia", hint);
    const gi = D.planDoomBoot({ boot: "n.wad", files: [{ name: "n.wad", bytes: NERVE }, { name: "GAMEINFO.txt", bytes: txt('IWAD = "tnt.wad"') }], host });
    check("GAMEINFO picks tnt, no Range read", gi.action === "boot" && gi.iwad.kind === "tnt", gi);
}

// ---- load order, .deh, pk3, playlist
{
    const files = [{ name: "a.wad", bytes: NERVE }, { name: "b.pk3", bytes: null }, { name: "c.deh", bytes: null }, { name: "readme.txt", bytes: txt("Game : Doom 2\n") }, { name: "x.exe", bytes: null }];
    const p = D.planDoomBoot({ boot: "a.wad", files, local: [{ path: "/prboom/DOOM2.WAD", bytes: DOOM2 }] });
    check("loads wad + pk3 in order", JSON.stringify(p.loads) === '["a.wad","b.pk3"]', p.loads);
    check("dehs", JSON.stringify(p.dehs) === '["c.deh"]', p.dehs);
    const text = D.playlistText("/prboom/DOOM2.WAD", p);
    const lines = text.trim().split("\n").filter((l) => !l.startsWith("#"));
    check("playlist lines", JSON.stringify(lines) === '["/prboom/DOOM2.WAD","/a.wad","/b.pk3","/c.deh"]', lines);
    const dehOnly = D.planDoomBoot({ boot: "DOOM2.WAD", files: [{ name: "DOOM2.WAD", bytes: DOOM2 }, { name: "mod.deh", bytes: null }] });
    check("IWAD + .deh in one zip", dehOnly.action === "boot" && dehOnly.iwad.path === "DOOM2.WAD" && dehOnly.dehs[0] === "mod.deh", dehOnly);
}

// ---- Ultimate Doom warning
{
    const e4 = pwad(map("E4M1", { tex: [["STARTAN3"]] }));
    const w = D.planDoomBoot({ boot: "s.wad", files: [{ name: "s.wad", bytes: e4 }], local: [{ path: "/prboom/DOOM.WAD", bytes: DOOM19 }] });
    check("E4 on 1.9 warns", w.action === "boot" && /Ultimate/.test(w.warning || ""), w);
    const ok = D.planDoomBoot({ boot: "s.wad", files: [{ name: "s.wad", bytes: e4 }], local: [{ path: "/prboom/DOOMU.WAD", bytes: DOOMU }] });
    check("E4 on Ultimate no warning", ok.action === "boot" && !ok.warning, ok);
}

// ---- helpers
{
    check("kindOf kind", D.kindOf("tnt") === "tnt");
    check("kindOf name", D.kindOf("PLUTONIA.WAD") === "plutonia");
    check("kindOf final = null", D.kindOf("Final Doom") === null);
    check("iwadKind by name", D.iwadKind("/x/TNT.WAD", DOOM2) === "tnt");
    check("iwadKind by lumps", D.iwadKind("/x/odd.wad", DOOM2) === "doom2");
    check("rangeReadable", D.rangeReadable("/a/DOOM2.WAD?x=1") && !D.rangeReadable("/a/doom2.zip"));
    check("rememberKey gameId", D.rememberKey({ gameId: 7 }, "a.wad") === "EmulatorStream-doomIwad:7");
    check("rememberKey url", D.rememberKey({ gameUrl: "/g/a.wad" }, "a.wad") === "EmulatorStream-doomIwad:/g/a.wad");
    check("needsBytes", D.needsBytes("a.WAD") && D.needsBytes("x/GAMEINFO") && !D.needsBytes("a.pk3"));
    const head = W.wadHeader(TNT);
    check("wadHeader", head && head.type === "IWAD" && head.count > 3, head);
    const lumps = W.wadDirectory(TNT.subarray(head.dirOffset), head.count);
    check("wadDirectory", lumps.length === head.count && lumps[0].name === "PLAYPAL", lumps[0]);
    const t1 = lumps.find((l) => l.name === "TEXTURE1");
    const inv = W.inventoryFromParts(lumps, { TEXTURE1: TNT.subarray(t1.offset, t1.offset + t1.size) }, "tnt");
    const full = W.iwadInventory(TNT, "tnt");
    check("inventoryFromParts textures", [...full.textures].every((n) => inv.textures.has(n)) && inv.textures.size === full.textures.size, [...inv.textures]);
    check("inventoryFromParts flats", inv.flats.size === full.flats.size && inv.flats.has("FLOOR4_8"), [...inv.flats]);
    check("inventoryFromParts kind", inv.kind === "tnt");
    check("wadHeader junk", W.wadHeader(new Uint8Array(12)) === null);
}

console.log((fail ? "FAILED " : "OK ") + pass + "/" + (pass + fail));
process.exit(fail ? 1 : 0);
