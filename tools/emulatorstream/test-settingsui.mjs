#!/usr/bin/env node
// Unit tests for the settings menu helpers (data/src/settingsui.js).
// node tools/emulatorstream/test-settingsui.mjs
import * as S from "../../data/src/settingsui.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// needsRestart / stripRestart
check("restart id core", S.needsRestart({ id: "retroarch_core" }));
check("restart id threads", S.needsRestart({ id: "ejs_threads" }));
check("restart id stream mode", S.needsRestart({ id: "ejs_stream_mode" }));
check("restart id bios switch", S.needsRestart({ id: "pcsx_rearmed_bios" }));
check("restart title", S.needsRestart({ id: "x", title: "Rewind Enabled (Requires restart)" }));
check("restart title needs", S.needsRestart({ id: "x", title: "Foo (needs restart)" }));
check("restart info requires restart", S.needsRestart({ id: "x", info: "Changing this requires a restart." }));
check("restart info core restart", S.needsRestart({ id: "x", info: "Takes effect after core restart." }));
check("restart info restart the core", S.needsRestart({ id: "x", info: "You must restart the core for this to apply." }));
check("restart info restart content", S.needsRestart({ id: "x", info: "Requires content reload" }));
check("restart info next", S.needsRestart({ id: "x", info: "This takes effect on the next boot." }));
check("no restart plain", !S.needsRestart({ id: "x", title: "Frameskip", info: "Skip frames to improve performance." }));
check("no restart restarted word", !S.needsRestart({ id: "x", info: "Restarts the sound when muted." }));
check("restart explicit false wins", !S.needsRestart({ id: "retroarch_core", restart: false }));
check("restart explicit true", S.needsRestart({ id: "x", restart: true }));
check("restart empty", !S.needsRestart());
check("strip", S.stripRestart("Rewind Enabled (Requires restart)") === "Rewind Enabled");
check("strip middle", S.stripRestart("A (Requires restart) B") === "A B");
check("restart title bare", S.needsRestart({ id: "x", title: "Force HLE BIOS (restart)" }));
check("strip bare", S.stripRestart("Force HLE BIOS (restart)") === "Force HLE BIOS");
check("strip none", S.stripRestart("Shaders") === "Shaders");
check("strip null", S.stripRestart(null) === "");

// groupCoreOptions
const json = {
    options: [
        { key: "g_hw", desc: "System Hardware", desc_categorized: "Hardware", category: "system", info: "Pick a console.", info_categorized: "Console.", current: "auto", default: "auto", visible: true, values: [{ value: "auto", label: "Auto" }, { value: "md", label: "Mega Drive" }] },
        { key: "g_region", desc: "System Region", category: "system", info: "", current: "eu", default: "auto", visible: true, values: [{ value: "auto", label: "Auto" }, { value: "eu", label: "PAL" }] },
        { key: "g_hidden", desc: "Hidden", category: "system", current: "a", default: "a", visible: false, values: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { key: "g_one", desc: "One value", category: "video", current: "a", default: "a", visible: true, values: [{ value: "a", label: "A" }] },
        { key: "g_loose", desc: "Loose", category: "", current: "x", default: "x", visible: true, values: [{ value: "x", label: null }, { value: "y" }] },
        { key: "g_unknowncat", desc: "Odd", category: "nope", current: "1", default: "9", visible: true, values: [{ value: "1", label: "One" }, { value: "2", label: "Two" }] },
        { key: "g_nodef", desc: "No default", category: "audio", visible: true, values: [{ value: "p", label: "P" }, { value: "q", label: "Q" }] },
        null,
        { desc: "no key", values: [] }
    ],
    categories: [
        { key: "system", desc: "System", info: "System things." },
        { key: "video", desc: "Video", info: "" },
        { key: "audio", desc: "Audio", info: "" },
        { desc: "no key" }
    ]
};
const g = S.groupCoreOptions(json, (s) => s);
check("groups count (video dropped: empty)", g.groups.length === 2, g.groups.map((x) => x.key));
check("group order", g.groups[0].key === "system" && g.groups[1].key === "audio");
check("group title/info", g.groups[0].title === "System" && g.groups[0].info === "System things.");
check("system options (hidden dropped)", g.groups[0].options.length === 2);
const hw = g.groups[0].options[0];
check("categorized desc used in group", hw.title === "Hardware");
check("categorized info used in group", hw.info === "Console.");
check("values labels", hw.values.md === "Mega Drive");
check("current/default", hw.current === "auto" && hw.default === "auto");
const reg = g.groups[0].options[1];
check("fallback desc when no categorized", reg.title === "System Region");
check("current differs", reg.current === "eu" && reg.default === "auto");
check("loose count", g.loose.length === 2, g.loose.map((x) => x.key));
check("loose label null -> value", g.loose[0].values.x === "x" && g.loose[0].values.y === "y");
check("unknown category loose + uncategorized desc", g.loose[1].key === "g_unknowncat" && g.loose[1].title === "Odd");
check("default not in values -> first", g.loose[1].default === "1");
const nodef = g.groups[1].options[0];
check("no default -> first value", nodef.default === "p" && nodef.current === "p");
check("label fn applied", S.groupCoreOptions(json, (s) => s && s.toUpperCase()).groups[0].options[0].title === "HARDWARE");
check("no categories -> all loose", (() => { const r = S.groupCoreOptions({ options: json.options }); return r.groups.length === 0 && r.loose.length === 5; })());
check("bad json", S.groupCoreOptions(null).groups.length === 0 && S.groupCoreOptions({}).loose.length === 0);

// factoryDefault
const vals = { a: "A", b: "B", c: "C" };
check("host default wins", S.factoryDefault({ id: "k", hostDefaults: { k: "b" }, coreDefault: "a", factory: "c", shown: "c", values: vals }) === "b");
check("host default not a value skipped", S.factoryDefault({ id: "k", hostDefaults: { k: "zz" }, coreDefault: "a", values: vals }) === "a");
check("core default", S.factoryDefault({ id: "k", coreDefault: "a", factory: "c", values: vals }) === "a");
check("factory", S.factoryDefault({ id: "k", factory: "c", shown: "b", values: vals }) === "c");
check("shown", S.factoryDefault({ id: "k", shown: "b", values: vals }) === "b");
check("none", S.factoryDefault({ id: "k", values: vals }) === null);
check("numbers stringified", S.factoryDefault({ id: "k", hostDefaults: { k: 2 }, values: { "2": "two" } }) === "2");
check("no values list accepts any", S.factoryDefault({ id: "k", factory: "q" }) === "q");
check("empty args", S.factoryDefault() === null);

// isChanged
check("changed", S.isChanged("b", "a"));
check("same", !S.isChanged("a", "a"));
check("number vs string same", !S.isChanged(1, "1"));
check("no default never changed", !S.isChanged("a", null));
check("no value never changed", !S.isChanged(null, "a"));

// shortInfo
check("short first sentence", S.shortInfo("Pick a console. Auto is best for most games.") === "Pick a console.");
check("short no sentence", S.shortInfo("short text") === "short text");
check("short long cut at word", (() => { const r = S.shortInfo("word ".repeat(60), 40); return r.endsWith("…") && r.length <= 40; })());
check("short long sentence cut", S.shortInfo("a".repeat(200) + ". b", 50).length === 50);
check("short whitespace", S.shortInfo("  a\n\n b  ") === "a b");
check("short empty", S.shortInfo("") === "" && S.shortInfo(null) === "");
check("short question", S.shortInfo("Why? Because.") === "Why?");

// searchSettings
const entries = [
    { id: "fps", title: "FPS", group: "Graphics Settings", info: "Show frames per second", values: { show: "Show", hide: "Hide" } },
    { id: "vsync", title: "VSync", group: "Graphics Settings", info: "", values: { enabled: "Enabled", disabled: "Disabled" } },
    { id: "genesis_plus_gx_region_detect", title: "System Region", group: "Core Options › System", info: "Which region the console is from", values: { auto: "Auto", "pal": "PAL" } },
    { id: "genesis_plus_gx_audio_filter", title: "Audio Filter", group: "Core Options › Audio", info: "Low-pass filter", values: { disabled: "Disabled", lowpass: "Low-Pass" } },
    { id: "shader", title: "Shaders", group: "Graphics Settings", info: "", values: { "crt-easymode.glslp": "CRT easymode" } },
    { id: "ejs_stream_badge", title: "Network Badge", group: "Streaming", info: "", values: { auto: "Auto (when slow)" } }
];
const ids = (q) => S.searchSettings(entries, q).map((e) => e.id);
check("search title", ids("vsync")[0] === "vsync");
check("search case", ids("VSYNC")[0] === "vsync");
check("search group", ids("streaming")[0] === "ejs_stream_badge");
check("search value", ids("pal")[0] === "genesis_plus_gx_region_detect");
check("search value crt", ids("crt")[0] === "shader");
check("search info only", ids("frames")[0] === "fps");
check("search two words", JSON.stringify(ids("audio filter")) === JSON.stringify(["genesis_plus_gx_audio_filter"]));
check("search all words needed", ids("audio vsync").length === 0);
check("search title beats info", (() => { const r = ids("region"); return r[0] === "genesis_plus_gx_region_detect"; })());
check("search title start beats middle", (() => {
    const r = S.searchSettings([{ id: "a", title: "Show region" }, { id: "b", title: "Region" }], "reg").map((e) => e.id);
    return r[0] === "b";
})());
check("search underscore id", ids("region detect")[0] === "genesis_plus_gx_region_detect");
check("search hyphen", ids("low pass")[0] === "genesis_plus_gx_audio_filter");
check("search empty", ids("").length === 0 && ids("   ").length === 0);
check("search none", ids("zzzz").length === 0);
check("search max", S.searchSettings(entries, "s", 2).length === 2);
check("search accents", S.searchSettings([{ id: "x", title: "Vidéo" }], "video").length === 1);
check("search keeps order on tie", JSON.stringify(ids("graphics")) === JSON.stringify(["fps", "vsync", "shader"]));

// changedCount / publicEntry
const ce = [{ id: "a", changed: true }, { id: "b", changed: false }, { id: "c", changed: true }];
check("changed count", S.changedCount(ce) === 2);
check("changed count ids", S.changedCount(ce, new Set(["a", "b"])) === 1);
const pe = S.publicEntry({ id: "a", title: "A", group: "G", value: "x", default: "y", changed: true, restart: false, values: { x: "X" }, row: {}, open() {} });
check("public fields", pe.id === "a" && pe.value === "x" && pe.default === "y" && pe.changed && !pe.restart && pe.values.x === "X");
check("public no dom", !("row" in pe) && !("open" in pe));
check("public defaults", (() => { const p = S.publicEntry({ id: "z" }); return p.value === null && p.default === null && p.info === "" && !p.changed; })());

console.log("test-settingsui: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
