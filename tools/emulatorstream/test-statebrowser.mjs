#!/usr/bin/env node
// Unit tests for the save state browser helpers (data/src/statebrowser.js).
// node tools/emulatorstream/test-statebrowser.mjs
import * as S from "../../data/src/statebrowser.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// browserAvailable
check("avail ok", S.browserAvailable({ slots: true }).show === true);
check("avail off", S.browserAvailable({ slots: true, setting: false }).reason === "off");
check("avail host", S.browserAvailable({ slots: true, ownSaves: true }).reason === "host");
check("avail netplay", S.browserAvailable({ slots: true, netplay: true }).reason === "netplay");
check("avail no store", S.browserAvailable({}).reason === "no-store");
check("avail setting true", S.browserAvailable({ slots: true, setting: true }).show === true);
check("avail setting undefined", S.browserAvailable({ slots: true, setting: undefined }).show === true);
check("avail off wins over host", S.browserAvailable({ slots: true, ownSaves: true, setting: false }).reason === "off");

// slotLabel
check("label 3", S.slotLabel("3") === "Slot 3");
check("label auto", S.slotLabel("auto") === "Auto");

// browserCards
const list = [
    { slot: "3", time: 3000, size: 100, thumb: "slot-3.webp" },
    { slot: "auto", time: 5000, size: 200, thumb: null },
    { slot: "1", time: 1000, size: 50, thumb: "slot-1.webp" },
    { slot: "3", time: 1, size: 1 },
    { slot: "x", time: 9 },
    null
];
let cards = S.browserCards(list, { current: "3" });
check("cards count 10", cards.length === 10, cards.length);
check("cards order", cards.map((c) => c.slot).join(",") === "1,2,3,4,5,6,7,8,9,auto");
check("card 1 full", !cards[0].empty && cards[0].time === 1000 && cards[0].size === 50 && cards[0].thumb);
check("card 2 empty", cards[1].empty && cards[1].time === 0 && !cards[1].thumb);
check("card 3 first entry wins", cards[2].time === 3000);
check("card 3 current", cards[2].current && !cards[0].current);
check("card auto no thumb", !cards[9].empty && !cards[9].thumb);
check("full canLoad", cards[0].canLoad && !cards[1].canLoad);
check("canSave not auto", cards[0].canSave && cards[1].canSave && !cards[9].canSave);
check("canDelete only full", cards[0].canDelete && !cards[1].canDelete && cards[9].canDelete);
check("canDownload only full", cards[0].canDownload && !cards[1].canDownload);
check("canImport not auto", cards[1].canImport && !cards[9].canImport);
check("canMakeCurrent", cards[0].canMakeCurrent && !cards[2].canMakeCurrent && !cards[9].canMakeCurrent);
check("labels", cards[0].label === "Slot 1" && cards[9].label === "Auto");
cards = S.browserCards(list, { current: "3", hardcore: true });
check("hardcore no load", cards.every((c) => !c.canLoad));
check("hardcore still saves", cards[0].canSave && cards[0].canDelete);
cards = S.browserCards([], {});
check("empty list 10 cards", cards.length === 10 && cards.every((c) => c.empty));
check("default current 1", cards[0].current);
check("bad current → 1", S.browserCards([], { current: "zz" })[0].current);
check("current numeric", S.browserCards([], { current: 4 })[3].current);
check("auto hidden when empty", S.browserCards([], { auto: false }).length === 9);
check("auto kept when full", S.browserCards([{ slot: "auto", time: 1 }], { auto: false }).length === 10);
check("null list", S.browserCards(null).length === 10);

// newestCard
cards = S.browserCards(list, {});
check("newest = auto", S.newestCard(cards).slot === "auto");
check("newest none", S.newestCard(S.browserCards([])) === null);

// relativeTime
const now = 10 * 86400000 + 12 * 3600000;
check("rel none", S.relativeTime(0, now) === "");
check("rel just now", S.relativeTime(now - 10000, now) === "just now");
check("rel future skew", S.relativeTime(now + 5000, now) === "just now");
check("rel 1 min", S.relativeTime(now - 60000, now) === "1 min ago");
check("rel 59 min", S.relativeTime(now - 59 * 60000, now) === "59 min ago");
check("rel 2 h", S.relativeTime(now - 2 * 3600000, now) === "2 h ago");
check("rel 23 h", S.relativeTime(now - 23 * 3600000, now) === "23 h ago");
check("rel yesterday", S.relativeTime(now - 30 * 3600000, now) === "yesterday");
check("rel 3 days", S.relativeTime(now - 3 * 86400000, now) === "3 days ago");
check("rel date", /^\d{4}-\d\d-\d\d$/.test(S.relativeTime(now - 9 * 86400000, now)));
check("fullDate empty", S.fullDate(0) === "");
check("fullDate set", S.fullDate(now).length > 5);

// formatSize
check("size B", S.formatSize(512) === "512 B");
check("size KB", S.formatSize(2048) === "2 KB");
check("size MB small", S.formatSize(1.5 * 1024 * 1024) === "1.5 MB");
check("size MB big", S.formatSize(40 * 1024 * 1024) === "40 MB");
check("size bad", S.formatSize(undefined) === "0 B");

// stateFileName
check("file slot", S.stateFileName("Sonic (World)", "3") === "Sonic (World)-slot3.state");
check("file auto", S.stateFileName("Doom", "auto") === "Doom-auto.state");
check("file unsafe chars", S.stateFileName("a/b:c*?", "1") === "a_b_c_-slot1.state");
check("file empty base", S.stateFileName("", "2") === "game-slot2.state");

// importProblem
check("import none", S.importProblem(null) === "No file");
check("import empty", S.importProblem({ size: 0 }) === "The file is empty");
check("import big", S.importProblem({ size: S.MAX_IMPORT_BYTES + 1 }) === "The file is too big for a save state");
check("import ok", S.importProblem({ size: 1234 }) === null);

// gridMove: 10 cards, 5 per row
check("move right", S.gridMove(0, "right", 5, 10) === 1);
check("move right end", S.gridMove(9, "right", 5, 10) === 9);
check("move left start", S.gridMove(0, "left", 5, 10) === 0);
check("move down", S.gridMove(2, "down", 5, 10) === 7);
check("move down last row stays", S.gridMove(7, "down", 5, 10) === 7);
check("move up", S.gridMove(7, "up", 5, 10) === 2);
check("move up top stays", S.gridMove(2, "up", 5, 10) === 2);
check("move home/end", S.gridMove(4, "home", 5, 10) === 0 && S.gridMove(4, "end", 5, 10) === 9);
// 10 cards, 4 per row: last row has 2
check("move down to short row", S.gridMove(3, "down", 4, 10) === 7 && S.gridMove(7, "down", 4, 10) === 9);
check("move down short row stays", S.gridMove(9, "down", 4, 10) === 9);
check("move 1 col", S.gridMove(3, "down", 1, 10) === 4 && S.gridMove(3, "up", 0, 10) === 2);
check("move none", S.gridMove(0, "down", 5, 0) === -1);
check("move clamps index", S.gridMove(50, "left", 5, 10) === 8);
check("move unknown dir", S.gridMove(4, "spin", 5, 10) === 4);

// navInput
check("nav arrows", S.navInput("ArrowLeft").move === "left" && S.navInput("ArrowDown").move === "down");
check("nav dpad", S.navInput("DPAD_UP").move === "up" && S.navInput("DPAD_RIGHT").move === "right");
check("nav enter", S.navInput("Enter").action === "activate" && S.navInput("BUTTON_1").action === "activate" && S.navInput(" ").action === "activate");
check("nav close", S.navInput("Escape").action === "close" && S.navInput("BUTTON_2").action === "close" && S.navInput("Backspace").action === "close");
check("nav delete", S.navInput("Delete").action === "delete" && S.navInput("BUTTON_3").action === "delete");
check("nav other", S.navInput("a") === null && S.navInput("BUTTON_4") === null);
check("nav home/end", S.navInput("Home").move === "home" && S.navInput("End").move === "end");

// activateAction
cards = S.browserCards(list, {});
check("activate full = load", S.activateAction(cards[0]) === "load");
check("activate empty = save", S.activateAction(cards[1]) === "save");
check("activate hardcore full = none", S.activateAction(S.browserCards(list, { hardcore: true })[0]) === null);
check("activate hardcore empty = save", S.activateAction(S.browserCards(list, { hardcore: true })[1]) === "save");
check("activate empty auto = none", S.activateAction(S.browserCards([])[9]) === null);
check("activate null", S.activateAction(null) === null);

console.log("test-statebrowser: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
