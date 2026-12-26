#!/usr/bin/env node
// Unit tests for keyboard/gamepad menu navigation helpers (data/src/menunav.js).
// node tools/emulatorstream/test-menunav.mjs
import * as N from "../../data/src/menunav.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// parseKeySpec
check("spec default", eq(N.parseKeySpec(undefined), { key: "f1", ctrl: false, alt: false, shift: false, meta: false }));
check("spec true", N.parseKeySpec(true).key === "f1");
check("spec off false", N.parseKeySpec(false) === null);
check("spec off empty", N.parseKeySpec("") === null);
check("spec off null", N.parseKeySpec(null) === null);
check("spec ctrl+m", eq(N.parseKeySpec("Ctrl+M"), { key: "m", ctrl: true, alt: false, shift: false, meta: false }));
check("spec shift+esc", eq(N.parseKeySpec("Shift + Esc"), { key: "escape", ctrl: false, alt: false, shift: true, meta: false }));
check("spec space", N.parseKeySpec("Alt+Space").key === " ");
check("spec only mods", N.parseKeySpec("Ctrl+Shift") === null);
check("spec number", N.parseKeySpec(5) === null);
check("spec cmd", N.parseKeySpec("Cmd+K").meta === true);

// matchesKey
const k = (key, mods = {}) => ({ key, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta });
check("match F1", N.matchesKey(k("F1"), N.parseKeySpec("F1")));
check("match F1 case", N.matchesKey(k("f1"), N.parseKeySpec("F1")));
check("no match ctrl+F1", !N.matchesKey(k("F1", { ctrl: true }), N.parseKeySpec("F1")));
check("match ctrl+m", N.matchesKey(k("m", { ctrl: true }), N.parseKeySpec("Ctrl+M")));
check("match ctrl+M shifted", !N.matchesKey(k("M", { ctrl: true, shift: true }), N.parseKeySpec("Ctrl+M")));
check("match null spec", !N.matchesKey(k("F1"), null));
check("match no key", !N.matchesKey({}, N.parseKeySpec("F1")));

// keySpecText
check("text F1", N.keySpecText(N.parseKeySpec("F1")) === "F1");
check("text ctrl+m", N.keySpecText(N.parseKeySpec("ctrl+m")) === "Ctrl+M");
check("text escape", N.keySpecText(N.parseKeySpec("shift+esc")) === "Shift+Escape");
check("text space", N.keySpecText(N.parseKeySpec("Alt+Space")) === "Alt+Space");
check("text null", N.keySpecText(null) === "");

// keyAction
check("key up", N.keyAction("ArrowUp") === "up");
check("key down", N.keyAction("ArrowDown") === "down");
check("key left", N.keyAction("ArrowLeft") === "left");
check("key right", N.keyAction("ArrowRight") === "right");
check("key enter", N.keyAction("Enter") === "activate");
check("key space", N.keyAction(" ") === "activate");
check("key esc", N.keyAction("Escape") === "back");
check("key backspace", N.keyAction("Backspace") === "back");
check("key home", N.keyAction("Home") === "first");
check("key end", N.keyAction("End") === "last");
check("key other", N.keyAction("a") === null);

// padAction
check("pad dpad up", N.padAction("DPAD_UP") === "up");
check("pad dpad down", N.padAction("DPAD_DOWN") === "down");
check("pad dpad left", N.padAction("DPAD_LEFT") === "left");
check("pad dpad right", N.padAction("DPAD_RIGHT") === "right");
check("pad stick up", N.padAction("LEFT_STICK_Y:-1") === "up");
check("pad stick down", N.padAction("LEFT_STICK_Y:+1") === "down");
check("pad stick left", N.padAction("LEFT_STICK_X:-1") === "left");
check("pad stick right", N.padAction("LEFT_STICK_X:+1") === "right");
check("pad A", N.padAction("BUTTON_1") === "activate");
check("pad B", N.padAction("BUTTON_2") === "back");
check("pad start", N.padAction("START") === "close");
check("pad guide", N.padAction("GAMEPAD_16") === "close");
check("pad LB", N.padAction("LEFT_TOP_SHOULDER") === "first");
check("pad RB", N.padAction("RIGHT_TOP_SHOULDER") === "last");
check("pad X none", N.padAction("BUTTON_3") === null);
check("pad right stick none", N.padAction("RIGHT_STICK_X:+1") === null);
check("pad null", N.padAction(null) === null);

// PadMenuCombo
let c = new N.PadMenuCombo(600);
check("combo guide", c.feed("buttondown", "GAMEPAD_16", 0) === true);
c = new N.PadMenuCombo(600);
check("combo select only", c.feed("buttondown", "SELECT", 0) === false && !c.holding());
check("combo both start", c.feed("buttondown", "START", 100) === false && c.holding());
check("combo poll early", c.poll(500) === false);
check("combo poll fires", c.poll(700) === true);
check("combo fires once", c.poll(900) === false && !c.holding());
check("combo release", c.feed("buttonup", "START", 1000) === false && !c.holding());
check("combo again", c.feed("buttondown", "START", 1100) === false && c.holding() && c.poll(1750) === true);
c = new N.PadMenuCombo(600);
c.feed("buttondown", "START", 0);
c.feed("buttondown", "SELECT", 10);
check("combo let go early", c.feed("buttonup", "SELECT", 300) === false && c.poll(700) === false);
c = new N.PadMenuCombo(600);
c.feed("buttondown", "SELECT", 0);
check("combo fires from feed", c.feed("buttondown", "START", 0) === false && c.feed("buttondown", "BUTTON_1", 650) === true);
c.reset();
check("combo reset", !c.holding() && c.down.size === 0);

// pickInDirection: a 3-button row and a vertical list
const R = (left, top, width = 40, height = 20) => ({ left, top, width, height });
const row = [R(0, 0), R(50, 0), R(100, 0)];
check("row right", N.pickInDirection(row[0], [null, row[1], row[2]], "right") === 1);
check("row left", N.pickInDirection(row[2], [row[0], row[1], null], "left") === 1);
check("row no up", N.pickInDirection(row[1], [row[0], null, row[2]], "up") === -1);
check("row end", N.pickInDirection(row[2], [row[0], row[1], null], "right") === -1);
const list = [R(0, 0, 200), R(0, 30, 200), R(0, 60, 200)];
check("list down", N.pickInDirection(list[0], [null, list[1], list[2]], "down") === 1);
check("list up", N.pickInDirection(list[2], [list[0], list[1], null], "up") === 1);
check("list no right", N.pickInDirection(list[1], [list[0], null, list[2]], "right") === -1);
// Grid: prefer the card straight below over a nearer diagonal one
const grid = [R(0, 0, 80, 60), R(90, 0, 80, 60), R(0, 70, 80, 60), R(90, 70, 80, 60)];
check("grid down straight", N.pickInDirection(grid[1], [grid[0], null, grid[2], grid[3]], "down") === 3);
check("grid left", N.pickInDirection(grid[3], [grid[0], grid[1], grid[2], null], "left") === 2);
check("grid up", N.pickInDirection(grid[2], [grid[0], grid[1], null, grid[3]], "up") === 0);
// In line beats closer but off-line
const off = [R(0, 0), R(300, 0), R(60, 200)];
check("in line preferred", N.pickInDirection(off[0], [null, off[1], off[2]], "right") === 1);
check("zero size skipped", N.pickInDirection(R(0, 0), [{ left: 50, top: 0, width: 0, height: 0 }], "right") === -1);

// trapIndex
check("trap next", N.trapIndex(0, 3, false) === 1);
check("trap wrap", N.trapIndex(2, 3, false) === 0);
check("trap back", N.trapIndex(0, 3, true) === 2);
check("trap none forward", N.trapIndex(-1, 3, false) === 0);
check("trap none back", N.trapIndex(-1, 3, true) === 2);
check("trap empty", N.trapIndex(0, 0, false) === -1);

// selectors
check("focusable has settings rows", N.FOCUSABLE.includes(".ejs_settings_main_bar"));
check("clickable fix", N.CLICKABLE_FIX.includes("a:not([href])"));

console.log(`menunav: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
