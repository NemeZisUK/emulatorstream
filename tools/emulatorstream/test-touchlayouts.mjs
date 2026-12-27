#!/usr/bin/env node
// Unit tests for the on-screen touch pads (data/src/touchlayouts.js).
// node tools/emulatorstream/test-touchlayouts.mjs
import { TOUCH_LAYOUTS, touchLayoutFor } from "../../data/src/touchlayouts.js";
import { LAYOUTS } from "../../data/src/controllayouts.js";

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

for (const [scheme, list] of Object.entries(TOUCH_LAYOUTS)) {
    const ids = list.map(b => b.id);
    check(scheme + " unique ids", new Set(ids).size === ids.length, ids);
    check(scheme + " has a D-pad, no stick zone", list.some(b => b.type === "dpad") && !list.some(b => b.type === "zone"));
    for (const b of list) {
        if (b.type === "dpad") check(scheme + " dpad inputs", JSON.stringify(b.inputValues) === "[4,5,6,7]");
        else check(scheme + " " + b.id + " complete", b.location && b.text && Number.isInteger(b.input_value), b);
    }
    // Each touch button carries the same name as the keyboard/pad layout for that RetroPad id
    const names = new Map(LAYOUTS[scheme].map(([id, label]) => [id, label.toUpperCase()]));
    for (const b of list) {
        if (b.type !== "button") continue;
        check(scheme + " " + b.id + " name matches layout", names.get(b.input_value) === b.text.toUpperCase(), [b.text, names.get(b.input_value)]);
    }
}

const ps = TOUCH_LAYOUTS.psx;
const at = (t) => ps.find(b => b.text === t);
check("psx cross bottom", at("ｘ").top === 80 && at("ｘ").input_value === 0);
check("psx triangle top", at("△").top === undefined && at("△").input_value === 9);
check("psx L2/R2 present", at("L2").input_value === 12 && at("R2").input_value === 13);

console.log((fail ? "FAILED" : "OK") + " test-touchlayouts: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
