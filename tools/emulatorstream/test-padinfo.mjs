// Unit tests for gamepad detection, button names and the pad picture (data/src/padinfo.js).
// node tools/emulatorstream/test-padinfo.mjs
import {
    PAD_FAMILIES, W3C_LABELS, parsePadId, cleanPadName, detectPad, labelToIndex,
    padButtonName, padBindings, padPictureSvg, keyCapName
} from "../../data/src/padinfo.js";
import { layoutFor, buildDefaults, LAYOUTS } from "../../data/src/controllayouts.js";

let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else { fail++; console.log("FAIL", name); } };
const eq = (name, a, b) => check(name + " (" + JSON.stringify(a) + ")", JSON.stringify(a) === JSON.stringify(b));

// Ids as browsers report them
const IDS = {
    chromeX360: "Xbox 360 Controller (XInput STANDARD GAMEPAD)",
    chromeXboxBT: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)",
    chromeDS4: "Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)",
    chromeDualSense: "DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)",
    chromePro: "Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)",
    chrome8bitdo: "8BitDo SN30 Pro (Vendor: 2dc8 Product: 6101)",
    chromeGeneric: "USB Gamepad (Vendor: 0079 Product: 0011)",
    firefoxDS4: "054c-09cc-Wireless Controller",
    firefoxX: "45e-28e-Xbox 360 Wired Controller",
    firefoxXinput: "xinput",
    safari: "DualSense Wireless Controller Extended Gamepad"
};

// parsePadId
eq("chrome vendor/product", parsePadId(IDS.chromeDS4), { vendor: "054c", product: "09cc" });
eq("firefox vendor/product", parsePadId(IDS.firefoxDS4), { vendor: "054c", product: "09cc" });
eq("firefox short hex padded", parsePadId(IDS.firefoxX), { vendor: "045e", product: "028e" });
eq("no ids", parsePadId(IDS.chromeX360), { vendor: null, product: null });
eq("empty", parsePadId(""), { vendor: null, product: null });
eq("undefined", parsePadId(undefined), { vendor: null, product: null });

// cleanPadName
eq("clean chrome", cleanPadName(IDS.chromeGeneric), "USB Gamepad");
eq("clean firefox", cleanPadName(IDS.firefoxDS4), "Wireless Controller");

// detectPad families + names
const fam = (id, m = "standard", o) => detectPad(id, m, o);
eq("x360 family", fam(IDS.chromeX360).family, "xbox");
eq("x360 name", fam(IDS.chromeX360).name, "Xbox 360 Controller");
eq("xbox bt", [fam(IDS.chromeXboxBT).family, fam(IDS.chromeXboxBT).name], ["xbox", "Xbox Series Controller"]);
eq("ds4", [fam(IDS.chromeDS4).family, fam(IDS.chromeDS4).name], ["playstation", "DualShock 4"]);
eq("dualsense", [fam(IDS.chromeDualSense).family, fam(IDS.chromeDualSense).name], ["playstation", "DualSense"]);
eq("switch pro", [fam(IDS.chromePro).family, fam(IDS.chromePro).name], ["nintendo", "Switch Pro Controller"]);
eq("8bitdo", [fam(IDS.chrome8bitdo).family, fam(IDS.chrome8bitdo).name], ["nintendo", "8BitDo SN30 Pro"]);
eq("generic", [fam(IDS.chromeGeneric).family, fam(IDS.chromeGeneric).name], ["generic", "USB Gamepad"]);
eq("firefox ds4", [fam(IDS.firefoxDS4).family, fam(IDS.firefoxDS4).name], ["playstation", "DualShock 4"]);
eq("firefox x360", fam(IDS.firefoxX).name, "Xbox 360 Controller");
eq("firefox xinput", [fam(IDS.firefoxXinput).family, fam(IDS.firefoxXinput).name], ["xbox", "xinput"]);
eq("safari dualsense by name", fam(IDS.safari).family, "playstation");
eq("blank id", [fam("").family, fam("").name], ["generic", "Gamepad"]);
eq("standard gamepad only", fam("Standard Gamepad").name, "Gamepad");
check("standard flag", fam(IDS.chromeDS4, "standard").standard === true);
check("non-standard flag", fam(IDS.chromeDS4, "").standard === false);
check("undefined mapping non-standard", detectPad(IDS.chromeDS4, undefined).standard === false);
eq("override", fam(IDS.chromeDS4, "standard", "xbox").family, "xbox");
eq("override keeps name", fam(IDS.chromeDS4, "standard", "xbox").name, "DualShock 4");
eq("override auto", fam(IDS.chromeDS4, "standard", "auto").family, "playstation");
eq("override bad", fam(IDS.chromeDS4, "standard", "sega").family, "playstation");
for (const f of PAD_FAMILIES) eq("override " + f, fam(IDS.chromeGeneric, "standard", f).family, f);

// labelToIndex
W3C_LABELS.forEach((l, i) => eq("label " + l, labelToIndex(l), i));
eq("GAMEPAD_17", labelToIndex("GAMEPAD_17"), 17);
eq("number", labelToIndex(3), 3);
eq("numeric string", labelToIndex("5"), 5);
eq("axis", labelToIndex("LEFT_STICK_X:+1"), null);
eq("empty", labelToIndex(""), null);
eq("neg", labelToIndex(-1), null);

// padButtonName
eq("ps bottom", padButtonName("playstation", "BUTTON_1"), "✕");
eq("ps right", padButtonName("playstation", "BUTTON_2"), "○");
eq("ps left", padButtonName("playstation", "BUTTON_3"), "□");
eq("ps top", padButtonName("playstation", "BUTTON_4"), "△");
eq("xbox bottom", padButtonName("xbox", "BUTTON_1"), "A");
eq("xbox top", padButtonName("xbox", "BUTTON_4"), "Y");
eq("nintendo bottom", padButtonName("nintendo", "BUTTON_1"), "B");
eq("nintendo right", padButtonName("nintendo", "BUTTON_2"), "A");
eq("nintendo left", padButtonName("nintendo", "BUTTON_3"), "Y");
eq("nintendo top", padButtonName("nintendo", "BUTTON_4"), "X");
eq("generic bottom", padButtonName("generic", "BUTTON_1"), "1");
eq("xbox LB", padButtonName("xbox", "LEFT_TOP_SHOULDER"), "LB");
eq("xbox RT", padButtonName("xbox", "RIGHT_BOTTOM_SHOULDER"), "RT");
eq("ps L2", padButtonName("playstation", "LEFT_BOTTOM_SHOULDER"), "L2");
eq("nin ZR", padButtonName("nintendo", "RIGHT_BOTTOM_SHOULDER"), "ZR");
eq("ps options", padButtonName("playstation", "START"), "Options");
eq("xbox view", padButtonName("xbox", "SELECT"), "View");
eq("dpad", padButtonName("xbox", "DPAD_LEFT"), "←");
eq("axis LS up", padButtonName("xbox", "LEFT_STICK_Y:-1"), "LS ↑");
eq("axis R right", padButtonName("playstation", "RIGHT_STICK_X:+1"), "R →");
eq("axis down", padButtonName("nintendo", "LEFT_STICK_Y:+1"), "LS ↓");
eq("extra axis", padButtonName("xbox", "EXTRA_STICK_5:+1"), "Axis 5 +");
eq("index number", padButtonName("playstation", 0), "✕");
eq("high index", padButtonName("xbox", "GAMEPAD_20"), "Button 21");
eq("unbound", padButtonName("xbox", ""), "");
eq("undefined", padButtonName("xbox", undefined), "");
eq("unknown family", padButtonName("sega", "BUTTON_1"), "1");
eq("unknown label passes through", padButtonName("xbox", "WHATEVER"), "WHATEVER");

// padBindings from real layouts
const segaMD = layoutFor("segaMD", "genesis_plus_gx");
const mdCtl = buildDefaults(segaMD)[0];
const mdB = padBindings(segaMD.buttons, mdCtl);
eq("MD A on left", mdB.buttons[2], ["A"]);
eq("MD B on bottom", mdB.buttons[0], ["B"]);
eq("MD C on right", mdB.buttons[1], ["C"]);
eq("MD X on RB", mdB.buttons[5], ["X"]);
eq("MD Y on top", mdB.buttons[3], ["Y"]);
eq("MD Z on RT", mdB.buttons[7], ["Z"]);
eq("MD dpad up", mdB.buttons[12], ["UP"]);
eq("MD no sticks", mdB.sticks, { LEFT: [], RIGHT: [] });
const psx = layoutFor("psx", "mednafen_psx_hw");
const psB = padBindings(psx.buttons, buildDefaults(psx)[0]);
check("PS cross bottom", psB.buttons[0] && /ｘ|✕|X/.test(psB.buttons[0][0]));
eq("PS L stick 4 axes", psB.sticks.LEFT.length, 4);
eq("PS R stick 4 axes", psB.sticks.RIGHT.length, 4);
eq("bindings ignore unbound", padBindings([{ id: 0, label: "B" }], { 0: { value2: "" } }), { buttons: {}, sticks: { LEFT: [], RIGHT: [] } });
eq("bindings missing control", padBindings([{ id: 0, label: "B" }], {}), { buttons: {}, sticks: { LEFT: [], RIGHT: [] } });
eq("bindings numeric", padBindings([{ id: 0, label: "B" }], { 0: { value2: 1 } }).buttons, { 1: ["B"] });
eq("bindings shared button", padBindings([{ id: 0, label: "B" }, { id: 1, label: "Y" }], { 0: { value2: "BUTTON_1" }, 1: { value2: "BUTTON_1" } }).buttons, { 0: ["B", "Y"] });
eq("bindings null input", padBindings(null, null), { buttons: {}, sticks: { LEFT: [], RIGHT: [] } });

// padPictureSvg
const count = (s, re) => (s.match(re) || []).length;
for (const f of PAD_FAMILIES) {
    const svg = padPictureSvg(f, mdB);
    check(f + " svg root", svg.startsWith("<svg") && svg.endsWith("</svg>"));
    eq(f + " 17 buttons drawn", new Set([...svg.matchAll(/data-pad="(\d+)"/g)].map(m => m[1])).size, 17);
    eq(f + " 2 sticks", count(svg, /data-axis="/g), 2);
    check(f + " MD callouts", ["A", "B", "C", "X", "Y", "Z", "START", "MODE"].every(l => svg.includes(">" + l + "</text>")));
    check(f + " dpad callout", svg.includes(">D-PAD</text>"));
    check(f + " balanced g", count(svg, /<g /g) === count(svg, /<\/g>/g));
    check(f + " callouts = leaders", count(svg, /ejs_pad_callout/g) === count(svg, /ejs_pad_leader/g));
}
check("ps glyphs drawn", padPictureSvg("playstation", mdB).includes(">△</text>"));
check("nintendo letters", padPictureSvg("nintendo", mdB).includes(">ZR</text>"));
check("xbox offset stick", padPictureSvg("xbox", mdB).includes('cx="250" cy="140" r="24"'));
check("ps symmetric stick", padPictureSvg("playstation", mdB).includes('cx="325" cy="210" r="24"'));
check("unknown family falls back", padPictureSvg("sega", mdB).includes(">Mode</text>") || padPictureSvg("sega", mdB).includes(">Select</text>"));
const psSvg = padPictureSvg("playstation", psB);
check("PS stick callout folded", psSvg.includes(">L STICK · L3</text>"));
check("PS R stick callout", psSvg.includes(">R STICK · R3</text>"));
const empty = padPictureSvg("xbox", { buttons: {}, sticks: { LEFT: [], RIGHT: [] } });
eq("empty: no callouts", count(empty, /ejs_pad_callout/g), 0);
eq("empty: nothing bound", count(empty, /ejs_pad_bound/g), 0);
eq("null bindings ok", count(padPictureSvg("xbox", null), /ejs_pad_callout/g), 0);
const nasty = padPictureSvg("xbox", { buttons: { 0: ["<b>&\""] }, sticks: { LEFT: [], RIGHT: [] } });
check("escaped", nasty.includes("&lt;b&gt;&amp;&quot;") && !nasty.includes("<b>"));
// Callouts spread: no two in a column closer than the gap
for (const f of PAD_FAMILIES) {
    const svg = padPictureSvg(f, psB);
    for (const anchor of ["end", "start"]) {
        const ys = [...svg.matchAll(new RegExp('class="ejs_pad_callout" x="[\\d.]+" y="([\\d.]+)" text-anchor="' + anchor + '"', "g"))].map(m => +m[1]).sort((a, b) => a - b);
        check(f + " " + anchor + " spaced", ys.every((y, i) => i === 0 || y - ys[i - 1] >= 18.9));
        check(f + " " + anchor + " inside", ys.every(y => y >= 16 && y <= 330));
    }
}
// Every layout draws without throwing and shows each bound pad button once
for (const name of Object.keys(LAYOUTS)) {
    const [scheme, core] = name.split(":");
    const l = layoutFor(scheme, core);
    const b = padBindings(l.buttons, buildDefaults(l)[0]);
    let ok = true;
    try { padPictureSvg("xbox", b); } catch (e) { ok = false; }
    check(name + " draws", ok);
}
// Custom fallback words
check("dpad word", padPictureSvg("xbox", mdB, { dpadName: "KREUZ" }).includes(">KREUZ</text>"));

// keyCapName
eq("arrow", keyCapName("up arrow"), "↑");
eq("enter", keyCapName("enter"), "Enter");
eq("letter", keyCapName("z"), "Z");
eq("words", keyCapName("page up"), "Page Up");
eq("empty", keyCapName(""), "");
eq("undefined", keyCapName(undefined), "");

console.log(`test-padinfo: ${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
