#!/usr/bin/env node
// Unit tests for the Disks menu helpers (data/src/discmenu.js).
// node tools/emulatorstream/test-discmenu.mjs
import {
    discWord, shortDiscNames, parseM3u, parseCmd, parsePlaylist, PLAYLIST_RE, discLabels, formatMB, discFileState, stepIndex, EJS_DriveTracker, EJS_DiscMenu,
    DRIVE_CORES, NEXT_DISC_CONTROL, PREV_DISC_CONTROL, CONTROL_COUNT
} from "../../data/src/discmenu.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// disc / disk word
check("word chd", discWord(["a.chd", "b.chd"]) === "Disc");
check("word cue", discWord(["a (Disc 1).cue"]) === "Disc");
check("word adf", discWord(["a.adf", "b.ADF"]) === "Disk");
check("word dim", discWord(["x/Game (Disk A).dim"]) === "Disk");
check("word st", discWord(["a.st", "b.msa"]) === "Disk");
check("word mixed = Disc", discWord(["a.adf", "b.iso"]) === "Disc");
check("word img = Disc", discWord(["a.img"]) === "Disc");
check("word empty = Disc", discWord([]) === "Disc");

// short names
const cnc = ["Command & Conquer (USA) (Disc 1) (GDI).chd", "Command & Conquer (USA) (Disc 2) (NOD).chd"];
check("cnc", eq(shortDiscNames(cnc), ["Disc 1 (GDI)", "Disc 2 (NOD)"]), shortDiscNames(cnc));
const ff7 = ["Final Fantasy VII (USA) (Disc 1).chd", "Final Fantasy VII (USA) (Disc 2).chd", "Final Fantasy VII (USA) (Disc 3).chd"];
check("ff7", eq(shortDiscNames(ff7), ["Disc 1", "Disc 2", "Disc 3"]), shortDiscNames(ff7));
const mk2 = ["Mortal Kombat II (Disk 1 of 4).adf", "Mortal Kombat II (Disk 2 of 4).adf"];
check("disk N of M", eq(shortDiscNames(mk2, "Disk"), ["Disk 1", "Disk 2"]), shortDiscNames(mk2, "Disk"));
const x68 = ["games/Tricorn (Disk A).dim", "games/Tricorn (Disk B).dim"];
check("letters", eq(shortDiscNames(x68, "Disk"), ["Disk A", "Disk B"]), shortDiscNames(x68, "Disk"));
const tricorn = ["Tricorn Final (19xx)(Xain)(Disk 1 of 4)(Disk A).dim", "Tricorn Final (19xx)(Xain)(Disk 2 of 4)(Disk B).dim"];
check("letter tag wins", eq(shortDiscNames(tricorn, "Disk"), ["Disk A", "Disk B"]), shortDiscNames(tricorn, "Disk"));
const sides = ["Game (Side A).d64", "Game (Side B).d64"];
check("sides", eq(shortDiscNames(sides, "Disk"), ["Side A", "Side B"]), shortDiscNames(sides, "Disk"));
const plain = ["dir/Intro.cue", "dir/Main game.cue"];
check("no tag keeps name", eq(shortDiscNames(plain), ["Intro", "Main game"]), shortDiscNames(plain));
const cd = ["Myst (CD 1) (Europe).iso", "Myst (CD 2) (Europe).iso"];
check("CD tag", eq(shortDiscNames(cd), ["Disc 1", "Disc 2"]), shortDiscNames(cd));
const rev = ["G (Disc 1) (Rev 1).chd", "G (Disc 2).chd"];
check("differing tag kept", eq(shortDiscNames(rev), ["Disc 1 (Rev 1)", "Disc 2"]), shortDiscNames(rev));
const brackets = ["G (Disc 1)[cr].adf", "G (Disc 2)[cr].adf"];
check("bracket tags dropped", eq(shortDiscNames(brackets, "Disk"), ["Disk 1", "Disk 2"]), shortDiscNames(brackets, "Disk"));
check("windows path", eq(shortDiscNames(["C:\\x\\A (Disc 1).cue"]), ["Disc 1"]));

// m3u
check("m3u lines", eq(parseM3u("a.cue\r\n# comment\n\nb.cue|Second disc\n"), [{ path: "a.cue", label: "" }, { path: "b.cue", label: "Second disc" }]));
check("m3u empty", eq(parseM3u(""), []));
check("m3u null", eq(parseM3u(null), []));
check("cmd quoted + bare", eq(parseCmd('np2kai "Arcus (Disk A).hdm" "Arcus (Disk B).hdm"\r\n'), [{ path: "Arcus (Disk A).hdm", label: "" }, { path: "Arcus (Disk B).hdm", label: "" }]));
check("cmd bare words + options skipped", eq(parseCmd("np2kai -x a.hdm b.fdi"), [{ path: "a.hdm", label: "" }, { path: "b.fdi", label: "" }]));
check("cmd empty", eq(parseCmd(""), []) && eq(parseCmd(null), []));
check("playlist by extension", parsePlaylist("x.CMD", 'np2kai "a.hdm"').length === 1 && parsePlaylist("x.m3u", "a.hdm\nb.hdm").length === 2);
check("playlist regex", PLAYLIST_RE.test("Game.cmd") && PLAYLIST_RE.test("Game.M3U") && !PLAYLIST_RE.test("Game.hdm"));

// labels
check("manifest names win", eq(discLabels({ count: 2, discs: [{ name: "Allied", path: cnc[0] }, { name: "Soviet", path: cnc[1] }] }), ["Allied", "Soviet"]));
check("manifest path short", eq(discLabels({ count: 2, discs: [{ path: cnc[0] }, { path: cnc[1] }] }), ["Disc 1 (GDI)", "Disc 2 (NOD)"]));
check("m3u label > file", eq(discLabels({ count: 2, m3u: [{ path: cnc[0], label: "" }, { path: cnc[1], label: "Brotherhood" }] }), ["Disc 1 (GDI)", "Brotherhood"]));
check("no info = Disc N", eq(discLabels({ count: 3 }), ["Disc 1", "Disc 2", "Disc 3"]));
check("no info word Disk", eq(discLabels({ count: 2, word: "Disk" }), ["Disk 1", "Disk 2"]));
check("floppy word from paths", eq(discLabels({ count: 2, m3u: [{ path: "a.adf", label: "" }, { path: "b.adf", label: "" }] }), ["a", "b"]));
check("missing path falls back", eq(discLabels({ count: 2, discs: [{ path: cnc[0] }] }), ["Disc 1", "Disc 2"]));
check("blank manifest name ignored", eq(discLabels({ count: 2, discs: [{ name: " ", path: cnc[0] }, { path: cnc[1] }] }), ["Disc 1 (GDI)", "Disc 2 (NOD)"]));
check("duplicates numbered", eq(discLabels({ count: 2, discs: [{ name: "Game" }, { name: "Game" }] }), ["Game (1)", "Game (2)"]));
check("count 0", eq(discLabels({ count: 0 }), []));

// sizes
check("MB 0", formatMB(0) === "0 MB");
check("MB small", formatMB(2306867) === "2.20 MB", formatMB(2306867));
check("MB mid", formatMB(15 * 1048576) === "15.0 MB");
check("MB big", formatMB(261 * 1048576) === "261 MB");

// file state
check("null remote", discFileState(null).state === "memory");
check("null local", discFileState(null, false).text === "");
const lazy = (o) => Object.assign({ bytes: null, pending: null, error: null, length: 1000, fetch() {} }, o);
check("lazy idle", discFileState(lazy()).text === "Not fetched yet");
check("lazy ready", discFileState(lazy({ bytes: new Uint8Array(1) })).state === "ready");
const f45 = discFileState(lazy({ pending: Promise.resolve(), pendingBytes: 450 }));
check("lazy fetching 45%", f45.state === "fetching" && f45.pct === 45 && f45.text === "Fetching 45%", f45);
check("lazy fetching caps 99", discFileState(lazy({ pending: Promise.resolve(), pendingBytes: 5000 })).pct === 99);
check("lazy no bytes yet 0%", discFileState(lazy({ pending: Promise.resolve() })).pct === 0);
check("lazy error", discFileState(lazy({ error: new Error("x") })).state === "error");
const stream = (o) => Object.assign({ error: null, stats: { syncBytes: 0, aheadBytes: 0 } }, o);
check("stream idle", discFileState(stream()).text === "Streams when used");
const s2 = discFileState(stream({ stats: { syncBytes: 1048576, aheadBytes: 1258291 } }));
check("stream read", s2.state === "streaming" && s2.text === "Streaming, 2.20 MB read", s2);
check("stream preloaded", discFileState(stream({ preloadDone: true })).text === "In memory");
check("stream error", discFileState(stream({ error: {} })).state === "error");

// stepping
check("next", stepIndex(0, 3, 1) === 1);
check("next wraps", stepIndex(2, 3, 1) === 0);
check("prev", stepIndex(1, 3, -1) === 0);
check("prev wraps", stepIndex(0, 3, -1) === 2);
check("empty next = first", stepIndex(-1, 3, 1) === 0);
check("empty prev = last", stepIndex(null, 3, -1) === 2);
check("removed index next", stepIndex(3, 3, 1) === 0);
check("no discs", stepIndex(0, 0, 1) === -1);

// control slots
check("controls", NEXT_DISC_CONTROL === 30 && PREV_DISC_CONTROL === 31 && CONTROL_COUNT === 32);

// drive tracker (px68k)
const spec = DRIVE_CORES.px68k;
check("px68k spec", spec.option === "px68k_disk_drive" && eq(spec.drives, ["FDD0", "FDD1"]) && spec.fallback === "FDD1");
const tr = new EJS_DriveTracker(spec, 5);
check("boot contents", eq(tr.contents, [0, 1]));
check("driveIndex FDD0", tr.driveIndex("FDD0") === 0);
check("driveIndex junk = fallback", tr.driveIndex("x") === 1);
tr.insert(1, 3);
check("insert drive 1", tr.inDrive(1) === 3 && tr.inDrive(0) === 0);
check("drivesOf", eq(tr.drivesOf(3), ["Drive 1"]) && eq(tr.drivesOf(0), ["Drive 0"]) && eq(tr.drivesOf(2), []));
tr.insert(0, 3);
check("same disk both drives", eq(tr.drivesOf(3), ["Drive 0", "Drive 1"]));
tr.eject(0);
check("eject", tr.inDrive(0) === null);
tr.insert(5, 2);
check("bad drive ignored", eq(tr.contents, [null, 3]));
check("one disk set", eq(new EJS_DriveTracker(spec, 1).contents, [0, null]));

// menu with a tiny fake DOM
class El {
    constructor(tag) {
        this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.innerText = ""; this.isConnected = true; this.type = "";
        const set = new Set();
        this.classList = { add: (...c) => c.forEach((x) => set.add(x)), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => (on ? set.add(c) : set.delete(c)) };
    }
    set innerHTML(v) { this.children = []; }
    appendChild(c) { this.children.push(c); return c; }
    setAttribute(k, v) { this.attrs[k] = v; }
}
let info = {
    count: 3, word: "Disc", current: 0, canRemove: true, drives: null,
    discs: [
        { label: "Disc 1 (GDI)", current: true, drives: [], state: { state: "streaming", text: "Streaming, 2.20 MB read" } },
        { label: "Disc 2 (NOD)", current: false, drives: [], state: { state: "idle", text: "Streams when used" } },
        { label: "Disc 3", current: false, drives: [], state: { state: "fetching", text: "Fetching 10%", pct: 10 } }
    ]
};
const calls = [];
const handlers = [];
const emu = {
    createElement: (t) => new El(t),
    addEventListener: (el, ev, fn) => handlers.push({ el, fn }),
    frontend: { localization: (s) => s },
    discInfo: () => info,
    insertDisc: (i) => calls.push(["insert", i]),
    removeDisc: () => calls.push(["remove"]),
    selectDrive: (d) => calls.push(["drive", d])
};
const box = new El("div");
const menu = new EJS_DiscMenu(emu, box);
const root = box.children[0];
check("menu root", root && root.classList.contains("ejs_disc_menu"));
check("rows + remove", root.children.length === 4, root.children.length);
check("row 1 name", menu.rows[0].name.innerText === "Disc 1 (GDI)");
check("row 1 selected", menu.rows[0].button.classList.contains("ejs_option_row_selected") && menu.rows[0].button.attrs["aria-pressed"] === "true");
check("row 1 state", menu.rows[0].state.innerText === "In drive · Streaming, 2.20 MB read", menu.rows[0].state.innerText);
check("row 2 state", menu.rows[1].state.innerText === "Streams when used");
check("row 3 data-state", menu.rows[2].button.dataset.state === "fetching");
check("remove label", menu.removeRow.children[0].innerText === "Remove disc");
check("timer while fetching", menu.timer !== null);
handlers.find((h) => h.el === menu.rows[1].button).fn();
check("click inserts", eq(calls.pop(), ["insert", 1]));
handlers.find((h) => h.el === menu.removeRow).fn();
check("click removes", eq(calls.pop(), ["remove"]));
info = { ...info, current: 1, discs: info.discs.map((d, i) => ({ ...d, current: i === 1, state: { state: "idle", text: "x" } })) };
menu.refresh();
check("refresh moves tick", !menu.rows[0].button.classList.contains("ejs_option_row_selected") && menu.rows[1].button.classList.contains("ejs_option_row_selected"));
check("timer stops", menu.timer === null);
info = { ...info, current: null, discs: info.discs.map((d) => ({ ...d, current: false })) };
menu.refresh();
check("empty drive ticks remove", menu.removeRow.classList.contains("ejs_option_row_selected"));

// two drives
info = {
    count: 2, word: "Disk", current: 1, canRemove: true, drives: { labels: ["Drive 0", "Drive 1"], selected: 1 },
    discs: [
        { label: "Disk A", current: false, drives: ["Drive 0"], state: { state: "ready", text: "Ready" } },
        { label: "Disk B", current: true, drives: ["Drive 1"], state: { state: "ready", text: "Ready" } }
    ]
};
const box2 = new El("div");
const menu2 = new EJS_DiscMenu(emu, box2);
const root2 = box2.children[0];
check("drive bar first", root2.children[0].classList.contains("ejs_disc_drives") && root2.children[0].children.length === 2);
check("drive 1 selected", menu2.driveButtons[1].classList.contains("ejs_disc_drive_selected") && menu2.driveButtons[1].attrs["aria-checked"] === "true" && !menu2.driveButtons[0].classList.contains("ejs_disc_drive_selected"));
check("drive shown on rows", menu2.rows[0].state.innerText === "Drive 0 · Ready" && menu2.rows[1].state.innerText === "Drive 1 · Ready", [menu2.rows[0].state.innerText, menu2.rows[1].state.innerText]);
check("remove disk label", menu2.removeRow.children[0].innerText === "Remove disk");
handlers.find((h) => h.el === menu2.driveButtons[0]).fn();
check("drive click", eq(calls.pop(), ["drive", 0]));

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
