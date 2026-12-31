// Unit tests for the per-system controller layouts (data/src/controllayouts.js).
// node tools/emulatorstream/test-controllayouts.mjs
import { LAYOUTS, LAYOUT_VERSION, UPSTREAM_DEFAULT, layoutFor, buildDefaults, isUpstreamDefault, migrateControls, layoutVersion } from "../../data/src/controllayouts.js";
import { cores } from "../../data/src/consts.js";

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else { fail++; console.log("FAIL", name); } };

// Key names → codes, as emulator.keyLookup does for the keys used here
const CODES = {
    "": 0, "enter": 13, "shift": 16, "tab": 9, "up arrow": 38, "down arrow": 40, "left arrow": 37, "right arrow": 39,
    "ctrl": 17, "space": 32, "caps lock": 20, "comma": 188, "period": 190
};
const toCode = (v) => {
    if (typeof v === "number") return v;
    v = String(v === undefined ? "" : v).toLowerCase();
    if (v in CODES) return CODES[v];
    if (v.length === 1) return v.toUpperCase().charCodeAt(0);
    return -1;
};
const pad = (scheme, core, label) => { const b = layoutFor(scheme, core).buttons.find(x => x.label === label); return b && b.pad; };
const id = (scheme, core, label) => { const b = layoutFor(scheme, core).buttons.find(x => x.label === label); return b && b.id; };
const keyOf = (scheme, core, label) => { const b = layoutFor(scheme, core).buttons.find(x => x.label === label); return b && b.key; };

// Every layout: valid ids, no duplicate ids, no keyboard key used twice, labels present
const VALID_PADS = /^(BUTTON_[1-4]|(LEFT|RIGHT)_(TOP|BOTTOM)_SHOULDER|START|SELECT|(LEFT|RIGHT)_STICK|DPAD_(UP|DOWN|LEFT|RIGHT)|(LEFT|RIGHT)_STICK_[XY]:[+-]1)$/;
for (const name of Object.keys(LAYOUTS)) {
    const [scheme, core] = name.split(":");
    const l = layoutFor(scheme, core);
    const ids = l.buttons.map(b => b.id);
    check(name + " ids unique", new Set(ids).size === ids.length);
    check(name + " ids in range", ids.every(i => Number.isInteger(i) && i >= 0 && i <= 23));
    const keys = l.buttons.map(b => b.key).filter(Boolean);
    check(name + " keys unique", new Set(keys).size === keys.length);
    check(name + " no quick-state keys", !keys.some(k => ["1", "2", "3"].includes(k)));
    check(name + " keys known", keys.every(k => toCode(k) > 0));
    const pads = l.buttons.map(b => b.pad).filter(Boolean);
    check(name + " pads valid", pads.every(p => VALID_PADS.test(p)));
    check(name + " pads unique", new Set(pads).size === pads.length);
    check(name + " labels", l.buttons.every(b => typeof b.label === "string" && b.label.length));
}

// Lookup
check("unknown scheme", layoutFor("coleco", "gearcoleco") === null);
check("no scheme", layoutFor(undefined, "x") === null);
check("core-specific key", layoutFor("segaSaturn", "yabasanshiro").key === "segaSaturn:yabasanshiro");
check("scheme fallback", layoutFor("segaSaturn", "other").key === "segaSaturn");
check("nestopia", layoutFor("nes", "nestopia").buttons.length === layoutFor("nes", "fceumm").buttons.length - 1);
// Every shipped system except coleco has a layout
const missing = Object.keys(cores).filter(s => s !== "coleco" && s !== "sega" && !LAYOUTS[s]);
check("all systems covered (" + missing.join(",") + ")", missing.length === 0);

// Simon's Mega Drive rule: A,B,C = X,A,B (left, bottom, right); X = RB, Y = Y, Z = RT; Mode = Back
for (const s of ["segaMD", "segaCD", "sega32x"]) {
    check(s + " A left", pad(s, "genesis_plus_gx", "A") === "BUTTON_3");
    check(s + " B bottom", pad(s, "genesis_plus_gx", "B") === "BUTTON_1");
    check(s + " C right", pad(s, "genesis_plus_gx", "C") === "BUTTON_2");
    check(s + " X RB", pad(s, "genesis_plus_gx", "X") === "RIGHT_TOP_SHOULDER");
    check(s + " Y top", pad(s, "genesis_plus_gx", "Y") === "BUTTON_4");
    check(s + " Z RT", pad(s, "genesis_plus_gx", "Z") === "RIGHT_BOTTOM_SHOULDER");
    check(s + " Mode select", pad(s, "genesis_plus_gx", "MODE") === "SELECT");
}
// gpgx/picodrive input descriptors: Y=A, B=B, A=C, L=X, X=Y, R=Z
check("MD ids", id("segaMD", "", "A") === 1 && id("segaMD", "", "B") === 0 && id("segaMD", "", "C") === 8 &&
    id("segaMD", "", "X") === 10 && id("segaMD", "", "Y") === 9 && id("segaMD", "", "Z") === 11);
check("MD keys z x c / a s d", ["A", "B", "C", "X", "Y", "Z"].map(l => keyOf("segaMD", "", l)).join("") === "zxcasd");

// Saturn: yabause B=A A=B R=C Y=X X=Y L=Z L2=L R2=R; yabasanshiro L=C R=Z
check("yabause ids", id("segaSaturn", "yabause", "A") === 0 && id("segaSaturn", "yabause", "B") === 8 &&
    id("segaSaturn", "yabause", "C") === 11 && id("segaSaturn", "yabause", "X") === 1 && id("segaSaturn", "yabause", "Y") === 9 &&
    id("segaSaturn", "yabause", "Z") === 10 && id("segaSaturn", "yabause", "L") === 12 && id("segaSaturn", "yabause", "R") === 13);
check("yabasanshiro C/Z", id("segaSaturn", "yabasanshiro", "C") === 10 && id("segaSaturn", "yabasanshiro", "Z") === 11);
check("Saturn positions", pad("segaSaturn", "yabause", "A") === "BUTTON_3" && pad("segaSaturn", "yabause", "B") === "BUTTON_1" &&
    pad("segaSaturn", "yabause", "C") === "BUTTON_2" && pad("segaSaturn", "yabause", "X") === "LEFT_TOP_SHOULDER" &&
    pad("segaSaturn", "yabause", "Y") === "BUTTON_4" && pad("segaSaturn", "yabause", "Z") === "RIGHT_TOP_SHOULDER" &&
    pad("segaSaturn", "yabause", "L") === "LEFT_BOTTOM_SHOULDER" && pad("segaSaturn", "yabause", "R") === "RIGHT_BOTTOM_SHOULDER");
check("yabasanshiro same positions", pad("segaSaturn", "yabasanshiro", "C") === "BUTTON_2" && pad("segaSaturn", "yabasanshiro", "Z") === "RIGHT_TOP_SHOULDER");

// PlayStation: ✕ bottom (RetroPad B), ○ right (A), □ left (Y), △ top (X)
for (const s of ["psx", "psp"]) {
    check(s + " cross", pad(s, "", "ｘ") === "BUTTON_1" && id(s, "", "ｘ") === 0);
    check(s + " circle", pad(s, "", "○") === "BUTTON_2" && id(s, "", "○") === 8);
    check(s + " square", pad(s, "", "□") === "BUTTON_3" && id(s, "", "□") === 1);
    check(s + " triangle", pad(s, "", "△") === "BUTTON_4" && id(s, "", "△") === 9);
}
check("psx L2 R2 triggers", pad("psx", "", "L2") === "LEFT_BOTTOM_SHOULDER" && pad("psx", "", "R2") === "RIGHT_BOTTOM_SHOULDER");

// PC Engine II left of I; PC-FX rows; 3DO A B C; Neo Geo A=A B=B C=X D=Y; Jaguar C B A
check("pce II bottom", pad("pce", "", "II") === "BUTTON_1" && id("pce", "", "II") === 0);
check("pce I right", pad("pce", "", "I") === "BUTTON_2" && id("pce", "", "I") === 8);
check("pce RUN", pad("pce", "", "RUN") === "START" && keyOf("pce", "", "RUN") === "enter");
check("pcfx ids", id("pcfx", "", "I") === 8 && id("pcfx", "", "II") === 0 && id("pcfx", "", "III") === 9 &&
    id("pcfx", "", "IV") === 1 && id("pcfx", "", "V") === 10 && id("pcfx", "", "VI") === 11);
check("pcfx rows", pad("pcfx", "", "III") === "BUTTON_3" && pad("pcfx", "", "II") === "BUTTON_1" && pad("pcfx", "", "I") === "BUTTON_2");
check("3do", pad("3do", "", "A") === "BUTTON_3" && id("3do", "", "A") === 1 && pad("3do", "", "C") === "BUTTON_2" && id("3do", "", "C") === 8);
check("neocd", pad("neogeocd", "neocd", "A") === "BUTTON_1" && id("neogeocd", "neocd", "A") === 0 &&
    pad("neogeocd", "neocd", "B") === "BUTTON_2" && id("neogeocd", "neocd", "B") === 8 &&
    pad("neogeocd", "neocd", "C") === "BUTTON_3" && id("neogeocd", "neocd", "C") === 1 &&
    pad("neogeocd", "neocd", "D") === "BUTTON_4" && id("neogeocd", "neocd", "D") === 9);
check("jaguar", pad("jaguar", "", "C") === "BUTTON_3" && pad("jaguar", "", "B") === "BUTTON_1" && pad("jaguar", "", "A") === "BUTTON_2" &&
    id("jaguar", "", "C") === 1 && id("jaguar", "", "A") === 8);

// Arcade 6-button: B bottom, A right, R RT; Y left, X top, L RB
for (const s of ["arcade", "mame"]) {
    check(s + " B bottom", pad(s, "fbneo", "B") === "BUTTON_1");
    check(s + " A right", pad(s, "fbneo", "A") === "BUTTON_2");
    check(s + " R RT", pad(s, "fbneo", "R") === "RIGHT_BOTTOM_SHOULDER");
    check(s + " Y left", pad(s, "fbneo", "Y") === "BUTTON_3");
    check(s + " X top", pad(s, "fbneo", "X") === "BUTTON_4");
    check(s + " L RB", pad(s, "fbneo", "L") === "RIGHT_TOP_SHOULDER");
    check(s + " coin", pad(s, "fbneo", "INSERT COIN") === "SELECT");
}

// Nintendo keeps upstream's pad buttons; keyboard positional
for (const s of ["snes", "nes", "gb", "gba", "nds", "vb", "3ds"]) {
    const l = layoutFor(s, "");
    check(s + " pads = upstream", l.buttons.every(b => b.pad === (UPSTREAM_DEFAULT[b.id] && UPSTREAM_DEFAULT[b.id].value2)));
}
check("snes keys", keyOf("snes", "", "Y") === "z" && keyOf("snes", "", "B") === "x" && keyOf("snes", "", "A") === "c" && keyOf("snes", "", "X") === "s");
check("n64 A bottom", pad("n64", "", "A") === "BUTTON_1" && id("n64", "", "A") === 0);
check("n64 B on pad B", pad("n64", "", "B") === "BUTTON_2" && id("n64", "", "B") === 1);
check("n64 C right stick", pad("n64", "", "C-PAD UP") === "RIGHT_STICK_Y:-1");

// Computers: RetroPad by position, system labels
check("amiga fire bottom", pad("amiga", "puae", "FIRE / RED") === "BUTTON_1" && id("amiga", "puae", "FIRE / RED") === 0);
check("amiga 2nd fire right", pad("amiga", "puae", "2ND FIRE / BLUE") === "BUTTON_2");
check("atarist fire", pad("atarist", "hatari", "FIRE") === "BUTTON_1");
check("msx button 1 bottom", pad("msx", "bluemsx", "BUTTON 1") === "BUTTON_1" && id("msx", "bluemsx", "BUTTON 1") === 8);
check("msx button 2 right", pad("msx", "bluemsx", "BUTTON 2") === "BUTTON_2" && id("msx", "bluemsx", "BUTTON 2") === 0);
check("msx menu order", layoutFor("msx", "bluemsx").buttons[0].label === "BUTTON 1");
check("x68000 A bottom", pad("x68000", "px68k", "A") === "BUTTON_1" && id("x68000", "px68k", "A") === 8);
check("dos retropad", pad("dos", "dosbox_pure", "B") === "BUTTON_1" && pad("dos", "dosbox_pure", "A") === "BUTTON_2");
// Doom keeps the PC game's keys: Shift runs, Tab shows the map
check("doom fire RT = R2", pad("doom", "prboom", "FIRE") === "RIGHT_BOTTOM_SHOULDER" && keyOf("doom", "prboom", "FIRE") === "ctrl" && id("doom", "prboom", "FIRE") === 13);
check("doom run LT = L2", pad("doom", "prboom", "RUN") === "LEFT_BOTTOM_SHOULDER" && id("doom", "prboom", "RUN") === 12);
check("doom use bottom = B", pad("doom", "prboom", "USE / OK") === "BUTTON_1" && id("doom", "prboom", "USE / OK") === 0);
check("doom map tab", keyOf("doom", "prboom", "MAP") === "tab" && keyOf("doom", "prboom", "RUN") === "shift");
check("doom left stick wasd", keyOf("doom", "prboom", "MOVE FORWARD") === "w" && pad("doom", "prboom", "MOVE FORWARD") === "LEFT_STICK_Y:-1");
check("doom no vertical look", !layoutFor("doom", "prboom").buttons.some(b => /^RIGHT_STICK_Y/.test(b.pad || "") || b.id === 22 || b.id === 23));
check("doom right stick turns", pad("doom", "prboom", "TURN RIGHT (STICK)") === "RIGHT_STICK_X:+1");
check("uzdoom own layout", layoutFor("doom", "uzdoom").key === "doom:uzdoom");
check("uzdoom fire RT, alt fire LT", pad("doom", "uzdoom", "FIRE") === "RIGHT_BOTTOM_SHOULDER" && pad("doom", "uzdoom", "ALT FIRE") === "LEFT_BOTTOM_SHOULDER");
check("uzdoom looks up and down", pad("doom", "uzdoom", "LOOK UP") === "RIGHT_STICK_Y:-1" && id("doom", "uzdoom", "LOOK DOWN") === 22);
check("uzdoom jump top, crouch right", pad("doom", "uzdoom", "JUMP") === "BUTTON_4" && pad("doom", "uzdoom", "CROUCH / BACK") === "BUTTON_2");
{
    // A saved map equal to the first doom default moves to the new layout; a remapped one stays
    const docs = buildDefaults(layoutFor("doom", "prboom"));
    const old = { 0: { 0: { value: "z", value2: "BUTTON_2" }, 1: { value: "shift", value2: "LEFT_BOTTOM_SHOULDER" }, 2: { value: "tab", value2: "SELECT" },
        3: { value: "enter", value2: "START" }, 4: { value: "up arrow", value2: "DPAD_UP" }, 5: { value: "down arrow", value2: "DPAD_DOWN" },
        6: { value: "left arrow", value2: "DPAD_LEFT" }, 7: { value: "right arrow", value2: "DPAD_RIGHT" }, 8: { value: "space", value2: "BUTTON_1" },
        9: { value: "ctrl", value2: "RIGHT_BOTTOM_SHOULDER" }, 10: { value: "comma", value2: "LEFT_TOP_SHOULDER" }, 11: { value: "period", value2: "RIGHT_TOP_SHOULDER" },
        12: { value: "q", value2: "BUTTON_3" }, 13: { value: "e", value2: "BUTTON_4" }, 14: { value: "caps lock", value2: "LEFT_STICK" }, 15: { value: "x", value2: "RIGHT_STICK" },
        16: { value: "d", value2: "LEFT_STICK_X:+1" }, 17: { value: "a", value2: "LEFT_STICK_X:-1" }, 18: { value: "s", value2: "LEFT_STICK_Y:+1" }, 19: { value: "w", value2: "LEFT_STICK_Y:-1" },
        20: { value: "l", value2: "RIGHT_STICK_X:+1" }, 21: { value: "j", value2: "RIGHT_STICK_X:-1" }, 22: { value: "k", value2: "RIGHT_STICK_Y:+1" }, 23: { value: "i", value2: "RIGHT_STICK_Y:-1" },
        24: { value: "1" }, 25: { value: "2" }, 26: { value: "3" }, 27: {}, 28: {}, 29: {}, 30: {}, 31: {} }, 1: {}, 2: {}, 3: {} };
    const r1 = migrateControls({ controlSettings: old, controlLayout: 1 }, docs, true, toCode, "doom");
    check("doom old default migrates", r1.migrated && r1.controls[0][13].value2 === "RIGHT_BOTTOM_SHOULDER" && r1.controls[0][9].value2 === "BUTTON_4");
    const remapped = JSON.parse(JSON.stringify(old)); remapped[0][9].value = "f";
    const r2 = migrateControls({ controlSettings: remapped, controlLayout: 1 }, docs, true, toCode, "doom");
    check("doom remap kept", !r2.migrated && r2.controls[0][9].value === "f");
    const r3 = migrateControls({ controlSettings: docs, controlLayout: 2 }, docs, true, toCode, "doom");
    check("doom v2 saved kept", !r3.migrated);
    check("doom version 2", layoutVersion("doom") === 2 && layoutVersion("segaMD") === LAYOUT_VERSION);
}
check("select shift everywhere", Object.keys(LAYOUTS).filter(n => !n.startsWith("doom")).every(n => { const b = layoutFor(...n.split(":")).buttons.find(x => x.pad === "SELECT"); return !b || b.key === "shift" || b.key === ""; }));
check("start enter everywhere", Object.keys(LAYOUTS).every(n => { const b = layoutFor(...n.split(":")).buttons.find(x => x.pad === "START"); return !b || b.key === "enter"; }));

// buildDefaults
const d = buildDefaults(layoutFor("segaMD", "genesis_plus_gx"));
check("defaults A", d[0][1].value === "z" && d[0][1].value2 === "BUTTON_3");
check("defaults quick keys", d[0][24].value === "1" && d[0][25].value === "2" && d[0][26].value === "3");
check("defaults 27-31 empty", [27, 28, 29, 30, 31].every(i => d[0][i] && Object.keys(d[0][i]).length === 0));
check("defaults players", Object.keys(d[1]).length === 0 && Object.keys(d[2]).length === 0 && Object.keys(d[3]).length === 0);
check("defaults L3 no key", buildDefaults(layoutFor("psx", ""))[0][14].value === "" && buildDefaults(layoutFor("psx", ""))[0][14].value2 === "LEFT_STICK");

// Saved-map check (values saved as key codes after setupKeys)
const savedOld = (ids) => {
    const p0 = {};
    for (const i of ids) {
        const e = UPSTREAM_DEFAULT[i];
        p0[i] = { ...e };
        if ("value" in e) p0[i].value = toCode(e.value);
    }
    return { 0: p0, 1: {}, 2: {}, 3: {} };
};
const mdIds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 24, 25, 26, 27, 28, 29, 30, 31];
check("untouched old default", isUpstreamDefault(savedOld(mdIds), toCode));
check("untouched with names", isUpstreamDefault({ 0: { 0: { value: "x", value2: "BUTTON_2" }, 8: { value: "z", value2: "BUTTON_1" } } }, toCode));
const remapKey = savedOld(mdIds); remapKey[0][1].value = toCode("k");
check("key remap kept", !isUpstreamDefault(remapKey, toCode));
const remapPad = savedOld(mdIds); remapPad[0][8].value2 = "BUTTON_3";
check("pad remap kept", !isUpstreamDefault(remapPad, toCode));
const auto = savedOld(mdIds); auto[0][0].autofire = true;
check("autofire kept", !isUpstreamDefault(auto, toCode));
const p2 = savedOld(mdIds); p2[1][0] = { value: toCode("m") };
check("player 2 map kept", !isUpstreamDefault(p2, toCode));
const p2empty = savedOld(mdIds); p2empty[1][0] = {};
check("player 2 empty entries ok", isUpstreamDefault(p2empty, toCode));
check("cleared map kept", !isUpstreamDefault({ 0: {}, 1: {}, 2: {}, 3: {} }, toCode));
const cleared1 = savedOld(mdIds); cleared1[0][0] = {};
check("one cleared button kept", !isUpstreamDefault(cleared1, toCode));
const disc = savedOld(mdIds); disc[0][30] = { value: toCode("n") };
check("next-disc binding kept", !isUpstreamDefault(disc, toCode));
check("junk", !isUpstreamDefault(null, toCode) && !isUpstreamDefault("x", toCode) && !isUpstreamDefault({ 0: 5 }, toCode));

const newDefaults = buildDefaults(layoutFor("segaMD", "genesis_plus_gx"));
let m = migrateControls({ controlSettings: savedOld(mdIds) }, newDefaults, true, toCode);
check("migrate old default", m.migrated && m.controls[0][1].value2 === "BUTTON_3" && m.controls !== newDefaults);
m = migrateControls({ controlSettings: remapKey }, newDefaults, true, toCode);
check("migrate keeps remap", !m.migrated && m.controls === remapKey);
m = migrateControls({ controlSettings: savedOld(mdIds), controlLayout: LAYOUT_VERSION }, newDefaults, true, toCode);
check("versioned map kept", !m.migrated);
m = migrateControls({ controlSettings: savedOld(mdIds) }, newDefaults, false, toCode);
check("layouts off keeps saved", !m.migrated);

console.log(`test-controllayouts: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
