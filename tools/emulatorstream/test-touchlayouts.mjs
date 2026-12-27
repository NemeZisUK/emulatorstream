#!/usr/bin/env node
// Unit tests for the on-screen touch pads (data/src/touchlayouts.js).
// node tools/emulatorstream/test-touchlayouts.mjs
import { TOUCH_LAYOUTS, touchLayoutFor } from "../../data/src/touchlayouts.js";
import { LAYOUTS } from "../../data/src/controllayouts.js";
import { cores } from "../../data/src/consts.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

check("unknown scheme = null", touchLayoutFor("snes") === null && touchLayoutFor(undefined) === null);
const a = touchLayoutFor("psx");
a[0].text = "changed";
check("returns a copy", TOUCH_LAYOUTS.psx[0].text !== "changed");
check("core entry wins", touchLayoutFor("segaSaturn", "yabasanshiro").find(b => b.id === "c").input_value === 10);
check("unknown core = scheme entry", touchLayoutFor("segaSaturn", "nope").find(b => b.id === "c").input_value === 11);
check("no core = scheme entry", touchLayoutFor("amiga").length === TOUCH_LAYOUTS.amiga.length);

// A layout name matches the button text whole, one " / " part of it, or its last word ("BUTTON 1" = "1")
const nameMatches = (label, b) => {
    const want = (b.label || b.text).toUpperCase();
    return label === want || label.split(" / ").includes(want) || label.endsWith(" " + want);
};

for (const [scheme, list] of Object.entries(TOUCH_LAYOUTS)) {
    const ids = list.map(b => b.id);
    check(scheme + " unique ids", new Set(ids).size === ids.length, ids);
    check(scheme + " has a D-pad, no stick zone", list.some(b => b.type === "dpad") && !list.some(b => b.type === "zone"));
    const inputs = list.filter(b => b.type === "button").map(b => b.input_value);
    check(scheme + " one button per input", new Set(inputs).size === inputs.length, inputs);
    for (const b of list) {
        if (b.type === "dpad") check(scheme + " dpad inputs", JSON.stringify(b.inputValues) === "[4,5,6,7]");
        else check(scheme + " " + b.id + " complete", b.location && b.text && Number.isInteger(b.input_value), b);
        if (b.color !== undefined) check(scheme + " " + b.id + " colour is hex", /^#[0-9a-f]{3,8}$/i.test(b.color), b.color);
    }
    // Each touch button carries the same name as the keyboard/pad layout for that RetroPad id
    const names = new Map(LAYOUTS[scheme].map(([id, label]) => [id, label.toUpperCase()]));
    for (const b of list) {
        if (b.type !== "button") continue;
        const label = names.get(b.input_value);
        check(scheme + " " + b.id + " name matches layout", label !== undefined && nameMatches(label, b), [b.text, b.label, label]);
    }
}

// Every system with a pad layout of its own now has a touch pad too, except those upstream already covers well
const upstreamPads = ["gba", "gb", "nes", "n64", "nds", "snes", "segaMD", "segaCD", "sega32x", "segaMS", "segaGG", "atari2600",
    "atari7800", "lynx", "jaguar", "vb", "3do", "pce", "ngp", "ws", "coleco", "pcfx"];
const generic = ["pet", "intv", "atari5200", "3ds"];
for (const system of Object.keys(cores)) {
    if (system === "sega") continue;
    check(system + " has a touch pad", upstreamPads.includes(system) || generic.includes(system) || !!touchLayoutFor(system), system);
}

const ps = TOUCH_LAYOUTS.psx;
const at = (t) => ps.find(b => b.text === t);
check("psx cross bottom", at("ｘ").top === 80 && at("ｘ").input_value === 0);
check("psx triangle top", at("△").top === undefined && at("△").input_value === 9);
check("psx L2/R2 present", at("L2").input_value === 12 && at("R2").input_value === 13);

// Saturn: A B C bottom row left to right, same RetroPad ids as controllayouts.js for each core
for (const core of ["yabause", "yabasanshiro"]) {
    const pad = touchLayoutFor("segaSaturn", core);
    const layout = new Map(LAYOUTS["segaSaturn:" + core].map(([id, label]) => [label, id]));
    for (const l of ["A", "B", "C", "X", "Y", "Z", "L", "R"]) {
        check("saturn " + core + " " + l, pad.find(b => b.text === l).input_value === layout.get(l));
    }
    const row = ["A", "B", "C"].map(l => pad.find(b => b.text === l));
    check("saturn " + core + " bottom row order", row.every(b => b.top === 70) && row[0].right > row[1].right && row[1].right > row[2].right);
}

const am = TOUCH_LAYOUTS.amiga;
check("amiga red = fire (B)", am.find(b => b.id === "red").input_value === 0 && am.find(b => b.id === "red").top === 80);
check("amiga keys on Select", am.find(b => b.id === "keys").input_value === 2);
check("c64 fire + keys", TOUCH_LAYOUTS.c64.find(b => b.id === "fire").input_value === 0 && TOUCH_LAYOUTS.c64.find(b => b.id === "keys").input_value === 2);
check("atarist keys on X", TOUCH_LAYOUTS.atarist.find(b => b.id === "keys").input_value === 9);
check("dos menu on L3", TOUCH_LAYOUTS.dos.find(b => b.id === "menu").input_value === 14);
check("arcade coin on Select", TOUCH_LAYOUTS.arcade.find(b => b.id === "coin").input_value === 2);
check("mame = arcade", touchLayoutFor("mame").length === TOUCH_LAYOUTS.arcade.length);

console.log((fail ? "FAILED" : "OK") + " test-touchlayouts: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
