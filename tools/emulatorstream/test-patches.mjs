#!/usr/bin/env node
// Unit tests for the patch picker helpers (data/src/patches.js).
// node tools/emulatorstream/test-patches.mjs
import * as P from "../../data/src/patches.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const bytes = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

// formatOf
check("fmt ips magic", P.formatOf("x.bin", bytes("PATCH\x00\x00\x05")) === "ips");
check("fmt bps magic", P.formatOf("x", bytes("BPS1....")) === "bps");
check("fmt ups magic", P.formatOf("x", bytes("UPS1....")) === "ups");
check("fmt ppf magic", P.formatOf("x", bytes("PPF30..")) === "ppf");
check("fmt xdelta magic", P.formatOf("x", new Uint8Array([0xd6, 0xc3, 0xc4, 0, 0])) === "xdelta");
check("fmt ext ips", P.formatOf("Game (En).IPS") === "ips");
check("fmt ext bps query", P.formatOf("https://h/p/game.bps?token=1#x") === "bps");
check("fmt ext xdelta", P.formatOf("a.xdelta") === "xdelta");
check("fmt ext vcdiff", P.formatOf("a.vcdiff") === "xdelta");
check("fmt ext xd", P.formatOf("a.xd") === "xdelta");
check("fmt unknown", P.formatOf("a.zip") === null);
check("fmt magic wins over ext", P.formatOf("a.ips", bytes("BPS1xxxx")) === "bps");
check("fmt short bytes fall back to ext", P.formatOf("a.ups", bytes("PA")) === "ups");
check("fmt empty", P.formatOf("") === null);

// buildPatchList
let list = P.buildPatchList({});
check("list empty", Array.isArray(list) && list.length === 0);
list = P.buildPatchList({ patches: ["https://h/p/Hero%20(En).ips", "/p/b.bps"] });
check("list strings", list.length === 2);
check("list name from file", list[0].name === "Hero (En)", list[0]);
check("list id slug", list[0].id === "hero-en", list[0].id);
check("list format", list[0].format === "ips" && list[1].format === "bps");
check("list source host", list[0].source === "host");
check("list no target", Object.keys(list[0].target).length === 0);
list = P.buildPatchList({ patches: [{ url: "a.ips", name: "English", lang: "en", version: "1.2", author: "Team", for: { crc32: "ABCD", md5: " 0123ABCDEF ", sha1: "zz" } }] });
check("list object fields", list[0].name === "English" && list[0].lang === "en" && list[0].version === "1.2" && list[0].author === "Team");
check("list target crc padded", list[0].target.crc32 === "0000abcd", list[0].target);
check("list target md5 trimmed lower", list[0].target.md5 === "0123abcdef");
check("list target bad hex dropped", !("sha1" in list[0].target));
list = P.buildPatchList({ patches: [{ url: "a.ips", name: "Same" }, { url: "b.ips", name: "Same" }, { url: "c.ips", name: "Same" }] });
check("list unique ids", list.map((p) => p.id).join() === "same,same-2,same-3", list.map((p) => p.id));
list = P.buildPatchList({ patches: [{ url: "a.ips", id: "none" }] });
check("list id none avoided", list[0].id !== "none", list[0].id);
list = P.buildPatchList({ patches: [{ url: "a.bin", format: "BPS" }] });
check("list explicit format", list[0].format === "bps");
list = P.buildPatchList({ patches: [{ url: "a.bin", format: "zip" }] });
check("list bad explicit format falls back", list[0].format === null);
list = P.buildPatchList({ patches: [null, 5, {}, { name: "no url" }, "ok.ips"] });
check("list junk skipped", list.length === 1 && list[0].file === "ok.ips");
list = P.buildPatchList({ patches: { url: "one.ups" } });
check("list single object", list.length === 1 && list[0].format === "ups");
list = P.buildPatchList({ manifest: [{ path: "patches/t.xdelta", role: "patch", url: "https://h/m/patches/t.xdelta", name: "Translation", lang: "en", for: { sha1: "AA" } }, { path: "g.cue", role: "rom" }] });
check("list manifest only patch role", list.length === 1);
check("list manifest fields", list[0].source === "manifest" && list[0].format === "xdelta" && list[0].url === "https://h/m/patches/t.xdelta" && list[0].target.sha1 === "aa");
list = P.buildPatchList({ patches: ["h.ips"], patchUrl: "site.bps", manifest: [{ path: "m.ups", role: "patch" }] });
check("list order host, manifest, site", list.map((p) => p.source).join() === "host,manifest,site");
check("list site name", list[2].name === "site" && list[2].format === "bps");
list = P.buildPatchList({ patchUrl: { url: "x" } });
check("list site object url", list.length === 1);

// matchState
const pt = { target: { crc32: "1234abcd", md5: "aa" } };
check("match crc", P.matchState(pt, { crc32: "1234ABCD" }) === "match");
check("match crc padding", P.matchState({ target: { crc32: "00001234" } }, { crc32: "1234" }) === "match");
check("mismatch crc", P.matchState(pt, { crc32: "ffffffff" }) === "mismatch");
check("match any common", P.matchState(pt, { crc32: "ffffffff", md5: "AA" }) === "match");
check("unknown no game", P.matchState(pt, {}) === "unknown");
check("unknown no target", P.matchState({ target: {} }, { crc32: "1" }) === "unknown");
check("unknown different algos", P.matchState({ target: { sha1: "aa" } }, { crc32: "1" }) === "unknown");
check("unknown null", P.matchState(null, null) === "unknown");

// patchSupport
check("support ips snes9x", P.patchSupport({ format: "ips" }, "snes9x").usable === true);
check("support bps mgba", P.patchSupport({ format: "bps" }, "mgba").usable === true);
check("support ups gambatte", P.patchSupport({ format: "ups" }, "gambatte").usable === true);
check("support xdelta later", P.patchSupport({ format: "xdelta" }, "snes9x").reason === "format-later");
check("support ppf later", P.patchSupport({ format: "ppf" }, "pcsx_rearmed").reason === "format-later");
check("support core later", P.patchSupport({ format: "ips" }, "mednafen_psx_hw").reason === "core-later");
check("support gpgx later", P.patchSupport({ format: "ips" }, "genesis_plus_gx").reason === "core-later");
check("support unknown format", P.patchSupport({ format: null }, "snes9x").reason === "unknown-format");
check("support null", P.patchSupport(null, "snes9x").usable === false);
check("reason texts", Object.keys(P.REASON_TEXT).length === 3);

// pickPatch
const L = P.buildPatchList({ patches: ["a.ips", "b.xdelta", "c.bps"], patchUrl: "s.ups" });
check("pick default site", P.pickPatch(L, undefined, "snes9x") === "s");
check("pick saved", P.pickPatch(L, "c", "snes9x") === "c");
check("pick saved none", P.pickPatch(L, "none", "snes9x") === "none");
check("pick saved gone -> site", P.pickPatch(L, "gone", "snes9x") === "s");
check("pick saved unusable -> site", P.pickPatch(L, "b", "snes9x") === "s");
check("pick core can't -> none", P.pickPatch(L, "c", "genesis_plus_gx") === "none");
check("pick no site -> none", P.pickPatch(P.buildPatchList({ patches: ["a.ips"] }), undefined, "snes9x") === "none");
check("pick lock first host usable", P.pickPatch(L, "none", "snes9x", true) === "a");
check("pick lock ignores saved", P.pickPatch(L, "c", "snes9x", true) === "a");
check("pick lock only site", P.pickPatch(P.buildPatchList({ patchUrl: "s.ips" }), "none", "snes9x", true) === "s");
check("pick lock nothing usable", P.pickPatch(P.buildPatchList({ patches: ["x.xdelta"] }), undefined, "snes9x", true) === "none");
check("pick empty", P.pickPatch([], undefined, "snes9x") === "none");

// patchPath
check("path simple", P.patchPath("game.sfc", "ips") === "/game.ips");
check("path leading slash", P.patchPath("/game.sfc", "bps") === "/game.bps");
check("path dir", P.patchPath("dir/sub/Game (J).gba", "ups") === "/dir/sub/Game (J).ups");
check("path dot in dir", P.patchPath("a.b/game", "ips") === "/a.b/game.ips");
check("path many dots", P.patchPath("g.v1.0.nes", "ips") === "/g.v1.0.ips");
check("path bad format", P.patchPath("g.nes", "zip") === null);
check("path empty", P.patchPath("", "ips") === null);

// crc32
check("crc empty", P.crc32(new Uint8Array(0)) === "00000000");
check("crc 123456789", P.crc32(bytes("123456789")) === "cbf43926");
check("crc fox", P.crc32(bytes("The quick brown fox jumps over the lazy dog")) === "414fa339");

// patchSourceCrc
const foot = new Uint8Array(20);
foot.set([0x26, 0x39, 0xf4, 0xcb], 8);
check("footer bps", P.patchSourceCrc(foot, "bps") === "cbf43926");
check("footer ups", P.patchSourceCrc(foot, "ups") === "cbf43926");
check("footer ips none", P.patchSourceCrc(foot, "ips") === null);
check("footer short", P.patchSourceCrc(new Uint8Array(8), "bps") === null);
check("footer null", P.patchSourceCrc(null, "bps") === null);

// pickerRows
const rows = P.pickerRows(P.buildPatchList({ patches: [{ url: "a.ips", name: "Eng", lang: "en", version: "v2", author: "T", for: { crc32: "1" } }, "b.xdelta"] }), { core: "snes9x", game: { crc32: "00000001" } });
check("rows first none", rows[0].id === "none" && rows[0].usable && rows[0].match === null);
check("rows count", rows.length === 3);
check("rows detail", rows[1].detail === "IPS · en · v2 · T", rows[1].detail);
check("rows match", rows[1].match === "match");
check("rows unusable", rows[2].usable === false && rows[2].reason === "format-later");
check("rows unknown", rows[2].match === "unknown");
check("rows no ctx", P.pickerRows([], {}).length === 1);

// patchSummary
const ps = { name: "Eng", format: "ips" };
check("summary not offered", P.patchSummary({ offered: false }) === null);
check("summary null", P.patchSummary(null) === null);
check("summary none", P.patchSummary({ offered: true, selected: "none" }) === "Original (no patch)");
check("summary applied", P.patchSummary({ offered: true, selected: "eng", patch: ps, applied: true }) === "Eng (IPS)");
check("summary not applied", P.patchSummary({ offered: true, selected: "eng", patch: ps, applied: false }) === "Eng (IPS), not applied");
check("summary error", P.patchSummary({ offered: true, selected: "eng", patch: ps, error: "download failed" }) === "Eng: not applied (download failed)");
check("summary mismatch", /different game version/.test(P.patchSummary({ offered: true, selected: "eng", patch: ps, applied: true, mismatch: true })));
check("summary selected no patch", P.patchSummary({ offered: true, selected: "x", patch: null }) === "Original (no patch)");

console.log("test-patches: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
