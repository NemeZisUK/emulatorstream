#!/usr/bin/env node
// Unit tests for the mouse helpers (data/src/mousemode.js).
// node tools/emulatorstream/test-mousemode.mjs
import {
    MOUSE_CORES, mouseSupport, readMouseSettings, MOUSE_DEFAULTS, padEventIsMouse, stickAxes, stickDelta, dpadDelta,
    DeltaAccumulator, TrackpadGestures, mouseMenuRows, TAP_MS, HOLD_MS, CLICK_MS, CLICK_BUTTONS, TOGGLE_BUTTONS
} from "../../data/src/mousemode.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

// Which cores
for (const c of ["puae", "hatari", "px68k", "dosbox_pure"]) check("mouse core " + c, mouseSupport(c) && mouseSupport(c).core === c);
for (const c of ["snes9x", "melonds", "desmume", "bluemsx", "pcsx_rearmed", "", undefined, null, "toString", "__proto__"]) {
    check("not a mouse core " + String(c), mouseSupport(c) === null);
}
check("amiga system", mouseSupport("puae").system === "amiga");
check("7 mouse cores", Object.keys(MOUSE_CORES).length === 7);
check("doom system", mouseSupport("prboom").system === "doom");
check("uzdoom doom system", mouseSupport("uzdoom").system === "doom");
check("pc98 system", mouseSupport("np2kai").system === "pc98");

// Settings
const def = readMouseSettings(() => undefined);
check("default pad off", def.padMouse === "off");
check("default touch trackpad", def.touch === "trackpad");
check("default clicks RT / LT", def.padLeft === "RIGHT_BOTTOM_SHOULDER" && def.padRight === "LEFT_BOTTOM_SHOULDER");
check("default no toggle", def.padToggle === "none");
check("default speeds", def.padSpeed === "normal" && def.touchSpeed === "normal");
const bad = readMouseSettings(() => "nonsense");
check("bad values fall back", bad.padMouse === "off" && bad.padSpeed === "normal" && bad.padLeft === "RIGHT_BOTTOM_SHOULDER" && bad.padToggle === "none" && bad.touch === "trackpad");
const set = readMouseSettings((id) => ({ "mouse-pad": "right", "mouse-pad-speed": "fast", "mouse-pad-left": "BUTTON_1", "mouse-pad-right": "none", "mouse-pad-toggle": "SELECT", "mouse-touch": "off", "mouse-touch-speed": "slow" })[id]);
check("stored values read", set.padMouse === "right" && set.padSpeed === "fast" && set.padLeft === "BUTTON_1" && set.padRight === "none" && set.padToggle === "SELECT" && set.touch === "off" && set.touchSpeed === "slow");
check("non-string ignored", readMouseSettings(() => 5).padMouse === "off");
check("defaults table complete", Object.keys(MOUSE_DEFAULTS).length === 7);

// Axes
check("left stick axes", JSON.stringify(stickAxes("left")) === "[0,1]");
check("right stick axes", JSON.stringify(stickAxes("right")) === "[2,3]");
check("dpad has no axes", stickAxes("dpad") === null && stickAxes("off") === null);

// Which pad events the mouse takes
const cfg = { padMouse: "right", padLeft: "RIGHT_BOTTOM_SHOULDER", padRight: "LEFT_BOTTOM_SHOULDER", padToggle: "none" };
const ax = (axis) => ({ type: "axischanged", axis, value: 0.8 });
const bt = (label, type = "buttondown") => ({ type, label });
check("right stick taken", padEventIsMouse(ax("RIGHT_STICK_X"), cfg, true) && padEventIsMouse(ax("RIGHT_STICK_Y"), cfg, true));
check("left stick passes", !padEventIsMouse(ax("LEFT_STICK_X"), cfg, true));
check("click buttons taken", padEventIsMouse(bt("RIGHT_BOTTOM_SHOULDER"), cfg, true) && padEventIsMouse(bt("LEFT_BOTTOM_SHOULDER", "buttonup"), cfg, true));
check("fire passes", !padEventIsMouse(bt("BUTTON_1"), cfg, true));
check("dpad passes in stick mode", !padEventIsMouse(bt("DPAD_UP"), cfg, true));
check("nothing taken when inactive", !padEventIsMouse(ax("RIGHT_STICK_X"), cfg, false) && !padEventIsMouse(bt("RIGHT_BOTTOM_SHOULDER"), cfg, false));
check("nothing taken when off", !padEventIsMouse(bt("RIGHT_BOTTOM_SHOULDER"), { ...cfg, padMouse: "off" }, true));
check("nothing for junk", !padEventIsMouse(null, cfg, true) && !padEventIsMouse({ type: "connected" }, cfg, true) && !padEventIsMouse(bt("X"), null, true));
const tog = { ...cfg, padToggle: "SELECT" };
check("toggle taken even when inactive", padEventIsMouse(bt("SELECT"), tog, false) && padEventIsMouse(bt("SELECT", "buttonup"), tog, true));
check("select passes without toggle", !padEventIsMouse(bt("SELECT"), cfg, true));
const dp = { ...cfg, padMouse: "dpad" };
check("dpad mode takes dpad", ["DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"].every((l) => padEventIsMouse(bt(l), dp, true)));
check("dpad mode leaves sticks", !padEventIsMouse(ax("LEFT_STICK_X"), dp, true) && !padEventIsMouse(ax("RIGHT_STICK_X"), dp, true));
check("none click is not a button", !padEventIsMouse(bt("none"), { ...cfg, padLeft: "none" }, true));

// Stick movement
check("dead zone", near(stickDelta(0.1, 0.1, "normal", 16.67).dx, 0) && near(stickDelta(0, 0, "normal", 16.67).dy, 0));
const full = stickDelta(1, 0, "normal", 1000 / 60);
check("full right = 8 per frame", near(full.dx, 8, 1e-9) && near(full.dy, 0), full);
check("full up negative", stickDelta(0, -1, "fast", 1000 / 60).dy < -13.9);
check("speed order", stickDelta(1, 0, "slow", 16).dx < stickDelta(1, 0, "normal", 16).dx && stickDelta(1, 0, "normal", 16).dx < stickDelta(1, 0, "fast", 16).dx);
check("half tilt slower than half speed", stickDelta(0.5, 0, "normal", 1000 / 60).dx < 4);
check("scales with time", near(stickDelta(1, 0, "normal", 2000 / 60).dx, 16, 1e-9));
const diag = stickDelta(1, 1, "normal", 1000 / 60);
check("diagonal capped", near(Math.hypot(diag.dx, diag.dy), 8, 1e-9), diag);
check("junk input safe", near(stickDelta("x", undefined, "nope", 16).dx, 0));

// D-pad movement
check("dpad idle", dpadDelta(false, false, false, false, "normal", 16).dx === 0);
check("dpad right", near(dpadDelta(false, false, false, true, "normal", 1000 / 60).dx, 6));
check("dpad left+right cancel", dpadDelta(false, false, true, true, "normal", 16).dx === 0);
const dd = dpadDelta(true, false, true, false, "normal", 1000 / 60);
check("dpad diagonal same speed", near(Math.hypot(dd.dx, dd.dy), 6, 1e-9) && dd.dx < 0 && dd.dy < 0, dd);

// Fractions carried
const acc = new DeltaAccumulator();
let sx = 0;
for (let i = 0; i < 10; i++) sx += acc.add(0.3, 0).dx;
check("accumulator sums fractions", sx === 3, sx);
const neg = new DeltaAccumulator();
let sn = 0;
for (let i = 0; i < 4; i++) sn += neg.add(-0.6, 0).dx;
check("accumulator negative", sn === -2, sn);
acc.reset();
check("accumulator reset", acc.x === 0 && acc.y === 0);

// Trackpad gestures
const T = (id, x, y) => ({ id, x, y });
let g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
let out = g.end([1], 100);
check("tap = left down", out.length === 1 && out[0].type === "down" && out[0].button === 0, out);
check("up not yet", g.tick(100 + CLICK_MS - 1).length === 0);
out = g.tick(100 + CLICK_MS);
check("tap = left up after CLICK_MS", out.length === 1 && out[0].type === "up" && out[0].button === 0, out);

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
g.start([T(2, 150, 100)], 20);
g.end([2], 80);
out = g.end([1], 90);
check("two-finger tap = right", out.length === 1 && out[0].button === 2, out);
check("right released", g.tick(500).some((a) => a.type === "up" && a.button === 2));

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
out = g.move([T(1, 105, 102)], 30);
check("small wobble no move", out.length === 0, out);
out = g.move([T(1, 130, 110)], 60);
check("drag moves", out.length === 1 && out[0].type === "move" && out[0].dx === 25 && out[0].dy === 8, out);
out = g.move([T(1, 140, 100)], 80);
check("drag keeps moving", out[0].dx === 10 && out[0].dy === -10, out);
out = g.end([1], 120);
check("drag is not a click", out.length === 0 && g.tick(1000).length === 0, out);

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
out = g.end([1], TAP_MS + 50);
check("long press no click", out.length === 0, out);

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
out = g.move([T(1, 130, 100)], HOLD_MS + 10);
check("hold then drag = left down + move", out.length === 2 && out[0].type === "down" && out[0].button === 0 && out[1].type === "move", out);
out = g.move([T(1, 140, 100)], HOLD_MS + 30);
check("dragging moves", out.length === 1 && out[0].dx === 10, out);
out = g.end([1], HOLD_MS + 60);
check("drag release = left up", out.length === 1 && out[0].type === "up" && out[0].button === 0, out);

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
g.start([T(2, 200, 100)], 10);
out = g.move([T(1, 150, 100), T(2, 260, 100)], 50);
check("two-finger drag no pointer move", out.length === 0, out);
g.end([1], 60);
out = g.move([T(2, 280, 100)], 70);
check("remaining finger moves pointer", out.length === 1 && out[0].dx === 20, out);
out = g.end([2], 90);
check("two finger drag not a click", out.length === 0, out);

g = new TrackpadGestures();
g.start([T(1, 100, 100)], 0);
g.move([T(1, 130, 100)], HOLD_MS + 10);
out = g.cancel();
check("cancel releases drag", out.length === 1 && out[0].type === "up", out);
check("cancel resets", g.touches.size === 0 && !g.dragging);
g = new TrackpadGestures();
g.start([T(1, 1, 1)], 0);
g.end([1], 10);
out = g.cancel();
check("cancel flushes pending up", out.length === 1 && out[0].type === "up");
check("unknown touch ignored", new TrackpadGestures().move([T(9, 1, 1)], 0).length === 0);

// Menu rows
check("no rows for non-mouse core", mouseMenuRows(null, true).length === 0);
const desk = mouseMenuRows(mouseSupport("puae"), false);
check("desktop rows = 5 pad rows", desk.length === 5 && desk.every((r) => r.id.startsWith("mouse-pad")), desk.map((r) => r.id));
const touch = mouseMenuRows(mouseSupport("hatari"), true);
check("touch rows add trackpad + speed", touch.length === 7 && touch[5].id === "mouse-touch" && touch[6].id === "mouse-touch-speed");
check("every row default is a value", touch.every((r) => Object.prototype.hasOwnProperty.call(r.values, r.def)));
check("rows have labels", touch.every((r) => typeof r.label === "string" && r.label.length > 3));
check("click table has none", CLICK_BUTTONS.none && TOGGLE_BUTTONS.none);

console.log((fail ? "FAILED" : "OK") + " test-mousemode: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
