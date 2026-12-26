#!/usr/bin/env node
// Unit tests for the BIOS panel helpers (data/src/biospanel.js) and bios.js slotDumps().
// node tools/emulatorstream/test-biospanel.mjs
import * as B from "../../data/src/bios.js";
import * as P from "../../data/src/biospanel.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const regions = (n) => [...P.gameRegions(n)].sort().join("");
const file = (path, md5) => ({ path, md5, ...(B.KNOWN.get(md5) ? { ...B.KNOWN.get(md5), known: true } : { known: false }) });
const status = (core, files, ctx) => ({ core, ...B.planBios(core, files, ctx || {}), files });

const PS_U = "490f666e1afb15b7362b406ed1cea246"; // scph5501 USA
const PS_E = "32736f17079d0b2b7024407c39bd3050"; // scph5502 Europe
const PS_J = "8dd7d5296a650fac7319bce665a6a53c"; // scph5500 Japan
const MCD_U = "2efd74e3232ff260e371b99f84024f7f";
const MCD_E = "e66fa1dc5820d254611fdcdba0662372";

// gameRegions
check("region Europe", regions("Gran Turismo (Europe).chd") === "E");
check("region USA", regions("Crash Bandicoot (USA).cue") === "U");
check("region Japan", regions("Ridge Racer (Japan) (Rev 1).chd") === "J");
check("region USA, Europe", regions("Tetris (USA, Europe).zip") === "EU");
check("region World", regions("Sonic (World).md") === "EJU");
check("region GoodTools (E)", regions("Sonic CD (E) [!].iso") === "E");
check("region GoodTools (JUE)", regions("Game (JUE).bin") === "EJU");
check("region UK/Germany", regions("A (UK).cue") === "E" && regions("B (Germany).cue") === "E");
check("region Korea", regions("C (Korea).chd") === "J");
check("region none", regions("Doom.zip") === "");
check("region Disc tag ignored", regions("FF7 (Disc 1).chd") === "");
check("region language tag ignored", regions("Game (En,Fr,De).chd") === "");
check("region url-encoded", regions("https://x/roms/psx/Game%20(Europe).chd?x=(Japan)") === "E");
check("region bad encoding", regions("Game%E0 (USA).cue") === "U");
check("region path dirs", regions("/roms/psx/Final Fantasy VII (Europe) (Disc 1).chd") === "E");
check("region empty", regions(null) === "" && regions(undefined) === "");

// slotDumps / describeSlot unchanged
const sd = B.slotDumps("pcsx_rearmed", "scph5502.bin");
check("slotDumps E first is scph5502", sd[0] && sd[0].name === "scph5502.bin" && sd[0].md5 === PS_E, sd[0]);
check("slotDumps E only Europe", sd.every((d) => d.region.includes("E")), sd.map((d) => d.region));
check("slotDumps unknown slot", B.slotDumps("pcsx_rearmed", "nope.bin").length === 0);
check("slotDumps unknown core", B.slotDumps("nope", "x").length === 0);
check("describeSlot", B.describeSlot("pcsx_rearmed", "scph5501.bin") === "scph5501.bin (md5 " + PS_U + ")");
check("describeSlot no dumps", B.describeSlot("puae", "kick99999.A500") === "kick99999.A500");

// HLE switch
check("hle pcsx", eq(P.hleSwitch("pcsx_rearmed"), { key: "pcsx_rearmed_bios", real: "auto", hle: "HLE" }));
check("hle yabause", P.hleSwitch("yabause").key === "yabause_force_hle_bios" && P.hleSwitch("yabause").hle === "enabled");
check("hle mgba", P.hleSwitch("mgba").key === "mgba_use_bios" && P.hleSwitch("mgba").hle === "OFF");
check("hle none for mednafen_psx_hw", P.hleSwitch("mednafen_psx_hw") === null);
check("hle none for yabasanshiro", P.hleSwitch("yabasanshiro") === null);

// forceBuiltin
{
    const s = status("pcsx_rearmed", [file("scph5501.bin", PS_U)]);
    check("real before force", s.status === "real", s.status);
    const f = P.forceBuiltin(s);
    check("force -> builtin", f.status === "builtin" && f.forced === true && f.used.length === 0 && f.ignored.length === s.used.length && s.used.length > 0);
    check("force keeps input", s.status === "real" && s.used.length > 0);
    const m = { status: "missing", used: [] };
    check("force leaves missing", P.forceBuiltin(m) === m);
    check("force null", P.forceBuiltin(null) === null);
}

// regionCheck: PS1
{
    const s = status("pcsx_rearmed", [file("scph5501.bin", PS_U)]);
    const r = P.regionCheck("pcsx_rearmed", s, P.gameRegions("Game (Europe).chd"), { disc: true });
    check("ps1 E game with US BIOS warns", r && r.kind === "psx" && eq(r.game, ["E"]) && r.want === "scph5502.bin", r);
    check("ps1 warn text", r && /European game/.test(r.text) && /scph5502\.bin/.test(r.text) && /USA/.test(r.text), r && r.text);
    check("ps1 warn have one file", r && r.have.length === 1 && r.have[0].from === "scph5501.bin", r && r.have);
    check("ps1 US game with US BIOS ok", P.regionCheck("pcsx_rearmed", s, new Set(["U"]), { disc: true }) === null);
    check("ps1 USA,Europe game with US BIOS ok", P.regionCheck("pcsx_rearmed", s, new Set(["U", "E"]), { disc: true }) === null);
    check("ps1 no region tag ok", P.regionCheck("pcsx_rearmed", s, new Set(), { disc: true }) === null);
    const all = status("pcsx_rearmed", [file("a.bin", PS_U), file("b.bin", PS_E), file("c.bin", PS_J)]);
    check("ps1 all regions ok for E", P.regionCheck("pcsx_rearmed", all, new Set(["E"]), {}) === null);
    check("ps1 all regions ok for J", P.regionCheck("pcsx_rearmed", all, new Set(["J"]), {}) === null);
    const hle = status("pcsx_rearmed", []);
    check("ps1 HLE no warn", P.regionCheck("pcsx_rearmed", hle, new Set(["E"]), {}) === null);
    check("ps1 forced no warn", P.regionCheck("pcsx_rearmed", P.forceBuiltin(s), new Set(["E"]), {}) === null);
    const jp = status("mednafen_psx_hw", [file("scph5500.bin", PS_J)]);
    const rj = P.regionCheck("mednafen_psx_hw", jp, new Set(["U"]), {});
    check("mednafen U game with J BIOS warns", rj && rj.want === "scph5501.bin" && /US game/.test(rj.text), rj);
}
// regionCheck: Mega CD only for discs
{
    const s = status("genesis_plus_gx", [file("bios_CD_U.bin", MCD_U)], { disc: true });
    const r = P.regionCheck("genesis_plus_gx", s, new Set(["E"]), { disc: true });
    check("megacd E disc with U BIOS warns", r && r.kind === "megacd" && r.want === "bios_CD_E.bin", r);
    check("megacd cartridge no warn", P.regionCheck("genesis_plus_gx", s, new Set(["E"]), { disc: false }) === null);
    const both = status("genesis_plus_gx", [file("x.bin", MCD_U), file("y.bin", MCD_E)], { disc: true });
    check("megacd E+U BIOS ok", P.regionCheck("genesis_plus_gx", both, new Set(["E"]), { disc: true }) === null);
    check("picodrive E disc warns", P.regionCheck("picodrive", status("picodrive", [file("bios_CD_U.bin", MCD_U)], { disc: true }), new Set(["E"]), { disc: true }) !== null);
}
check("regionCheck unknown core", P.regionCheck("nope", { used: [] }, new Set(["E"]), {}) === null);
check("regionCheck core without region slots", P.regionCheck("hatari", status("hatari", []), new Set(["E"]), {}) === null);
check("regionCheck array regions", P.regionCheck("pcsx_rearmed", status("pcsx_rearmed", [file("s.bin", PS_U)]), ["E"], {}) !== null);

// missingFiles / copy text
{
    const s = status("mednafen_psx_hw", []);
    check("psx_hw missing", s.status === "missing");
    const m = P.missingFiles("mednafen_psx_hw", s);
    check("missing files 3", m.length === 3 && eq(m.map((x) => x.file), ["scph5500.bin", "scph5501.bin", "scph5502.bin"]), m.map((x) => x.file));
    check("missing has md5", m[1].dumps[0].md5 === PS_U);
    const t = P.missingCopyText("mednafen_psx_hw", s);
    check("copy text one of", /PlayStation: needs ONE of/.test(t), t);
    check("copy text has md5", t.includes("scph5501.bin  md5 " + PS_U));
    const ys = status("yabasanshiro", []);
    const yt = P.missingCopyText("yabasanshiro", ys);
    check("copy text all", /needs these BIOS files/.test(yt) && /saturn_bios\.bin/.test(yt), yt);
    check("missingFiles none", P.missingFiles("x", { missing: null }).length === 0 && P.missingFiles("x", null).length === 0);
    const x68 = status("px68k", []);
    const xm = P.missingFiles("px68k", x68);
    check("px68k missing keropi names", eq(xm.map((x) => x.file), ["iplrom.dat", "cgrom.dat"]) && xm[0].slot === "keropi/iplrom.dat", xm);
}

// biosSummary
{
    check("summary null", P.biosSummary(null).tone === "info");
    const real = status("pcsx_rearmed", [file("scph5501.bin", PS_U)]);
    const sr = P.biosSummary(real);
    check("summary real (stand-ins not counted)", sr.tone === "ok" && sr.text === "Real BIOS: PS1 BIOS v3.0 (USA)", sr);
    const two = status("pcsx_rearmed", [file("a.bin", PS_U), file("b.bin", PS_E)]);
    check("summary real +more", /\(\+1 more\)/.test(P.biosSummary(two).text), P.biosSummary(two).text);
    const un = status("hatari", [{ path: "mytos.img", md5: "abc", known: false }]);
    const su = P.biosSummary(un);
    check("summary unverified", un.status === "unverified" && su.tone === "warn" && /mytos\.img/.test(su.text), su);
    const free = status("hatari", [file("tos.img", "f187a26efd62d040b93e468a21b67b61")]);
    check("summary free", free.status === "free" && P.biosSummary(free).text === "Free BIOS: EmuTOS 1.4", P.biosSummary(free));
    const bi = status("pcsx_rearmed", []);
    check("summary builtin", P.biosSummary(bi).text === "Built-in: HLE BIOS (no BIOS given)", P.biosSummary(bi));
    check("summary forced", P.biosSummary(P.forceBuiltin(real)).text === "Built-in: HLE BIOS (chosen in settings)");
    check("summary none", P.biosSummary(status("snes9x", [])).text === "No BIOS needed");
    check("summary missing", P.biosSummary(status("mednafen_psx_hw", [])).tone === "error");
    const msx = status("bluemsx", [], { ext: "rom" });
    check("summary msx c-bios", /C-BIOS/.test(P.biosSummary(msx).text), P.biosSummary(msx));
}

// biosPanelRows
{
    check("rows null", P.biosPanelRows(null).length === 1);
    const real = status("pcsx_rearmed", [file("PSX-US.BIN", PS_U)]);
    const rows = P.biosPanelRows(real);
    const by = (l) => rows.find((r) => r.label === l);
    check("rows system", by("System").value === "PlayStation");
    check("rows emulator", by("Emulator").value === "pcsx_rearmed");
    check("rows in use", by("BIOS in use").tone === "ok");
    const r1 = rows.find((r) => r.label === "scph5501.bin");
    check("rows used file", r1 && /verified/.test(r1.value) && /from PSX-US\.BIN/.test(r1.sub) && r1.sub.includes(PS_U), r1);
    const standIn = rows.filter((r) => /stand-in/.test(r.value));
    check("rows stand-ins warn", standIn.length === 2 && standIn.every((r) => r.tone === "warn"), standIn);
    const named = P.biosPanelRows(status("pcsx_rearmed", [file("scph5501.bin", PS_U)]));
    check("rows same name no 'from'", !/from/.test(named.find((r) => r.label === "scph5501.bin").sub));
    const rg = P.biosPanelRows(real, { region: { text: "R!" } });
    check("rows region", rg.some((r) => r.label === "Region" && r.value === "R!" && r.tone === "warn"));
    const hle = P.biosPanelRows(real, { hle: { option: P.hleSwitch("pcsx_rearmed"), value: "auto" } });
    check("rows choice real", hle.find((r) => r.label === "BIOS choice").value === "Real BIOS when given");
    const hle2 = P.biosPanelRows(real, { hle: { option: P.hleSwitch("pcsx_rearmed"), value: "HLE" } });
    check("rows choice hle", hle2.find((r) => r.label === "BIOS choice").value === "Built-in (HLE)");
    const forced = P.biosPanelRows(P.forceBuiltin(real));
    check("rows forced ignored", forced.some((r) => /not used: built-in chosen/.test(r.value)), forced);
    check("rows forced no extra not-used", forced.filter((r) => r.label === "Not used").length === 0, forced);
    const bi = P.biosPanelRows(status("pcsx_rearmed", []));
    check("rows builtin hint", bi.some((r) => /real BIOS for the best/.test(r.value)));
    const miss = P.biosPanelRows(status("mednafen_psx_hw", []));
    check("rows missing needed", miss.some((r) => r.label === "Needed" && r.value === "one of these files"));
    check("rows missing 3 files", miss.filter((r) => r.tone === "error" && /^scph/.test(r.label)).length === 3);
    check("rows missing md5", miss.find((r) => r.label === "scph5501.bin").sub.includes(PS_U));
    const yab = P.biosPanelRows(status("yabasanshiro", []));
    check("rows yabasanshiro all", yab.some((r) => r.label === "Needed" && r.value === "all of these files"));
    const extra = status("hatari", [file("tos.img", "f187a26efd62d040b93e468a21b67b61"), { path: "other.bin", md5: "zz", known: false }]);
    const ex = P.biosPanelRows(extra);
    check("rows unused file", ex.some((r) => r.label === "Not used" && r.value === "other.bin" && r.sub === "md5 zz"), ex);
    check("rows free how", ex.some((r) => r.label === "tos.img" && /free replacement/.test(r.value)), ex);
}
check("howText", P.howText("verified") === "verified" && P.howText("x") === "x" && P.howText() === "");

console.log((fail ? "FAILED " : "OK ") + pass + "/" + (pass + fail));
process.exit(fail ? 1 : 0);
