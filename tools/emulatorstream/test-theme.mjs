#!/usr/bin/env node
// Unit tests for host theming + player UI choices (data/src/theme.js).
// node tools/emulatorstream/test-theme.mjs
import * as T from "../../data/src/theme.js";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// parseColor
check("hex6", eq(T.parseColor("#1aafff"), [26, 175, 255, 1]));
check("hex3", eq(T.parseColor("#fff"), [255, 255, 255, 1]));
check("hex4", eq(T.parseColor("#0008"), [0, 0, 0, 0.533]));
check("hex8", eq(T.parseColor("#100c1cf7"), [16, 12, 28, 0.969]));
check("hex upper", eq(T.parseColor("#F82300"), [248, 35, 0, 1]));
check("rgb", eq(T.parseColor("rgb(1, 2, 3)"), [1, 2, 3, 1]));
check("rgba", eq(T.parseColor("rgba(0,0,0,.8)"), [0, 0, 0, 0.8]));
check("rgba space slash", eq(T.parseColor("rgb(10 20 30 / 50%)"), [10, 20, 30, 0.5]));
check("named", eq(T.parseColor("white"), [255, 255, 255, 1]));
check("transparent", eq(T.parseColor("transparent"), [0, 0, 0, 0]));
check("bad hex", T.parseColor("#12") === null);
check("bad rgb range", T.parseColor("rgb(300,0,0)") === null);
check("bad alpha", T.parseColor("rgba(0,0,0,2)") === null);
check("not string", T.parseColor(5) === null);
check("junk", T.parseColor("red; background:url(x)") === null);

// toTriplet / isCssVar
check("triplet", T.toTriplet("#1aafff") === "26, 175, 255");
check("triplet rgba", T.toTriplet("rgba(1,2,3,0.5)") === "1, 2, 3");
check("triplet bad", T.toTriplet("nope") === null);
check("var", T.isCssVar("var(--r-color-fg)"));
check("var fallback", T.isCssVar("var(--r-color-panel, #100c1cf7)"));
check("var nested fallback", T.isCssVar("var(--a, rgba(0, 0, 0, 0.5))"));
check("var bad", !T.isCssVar("var(--a); color: red"));
check("var no dashes", !T.isCssVar("var(a)"));
check("var injection", !T.isCssVar("var(--a, x} body{color:red)"));

// themeValue
check("value primary", T.themeValue("primary", "#ff0000") === "255, 0, 0");
check("value primary var refused", T.themeValue("primary", "var(--x)") === null);
check("value text", T.themeValue("text", "#eee") === "#eee");
check("value text var", T.themeValue("text", "var(--fg, #fff)") === "var(--fg, #fff)");
check("value text bad", T.themeValue("text", "url(x)") === null);
check("value font", T.themeValue("font", "Inter, sans-serif") === "Inter, sans-serif");
check("value font bad", T.themeValue("font", "x; color:red") === null);
check("value font url", T.themeValue("font", "url(evil)") === null);
check("value radius num", T.themeValue("radius", 6) === "6px");
check("value radius str", T.themeValue("radius", "0.5rem") === "0.5rem");
check("value radius bad", T.themeValue("radius", "calc(1px)") === null);
check("value radius big", T.themeValue("radius", 500) === null);
check("value empty", T.themeValue("text", "") === null);
check("value null", T.themeValue("text", null) === null);

// normalizeLogo
check("logo string", eq(T.normalizeLogo("logo.png"), { url: "logo.png", alt: "", href: null, place: "both", height: 40 }));
check("logo object", eq(T.normalizeLogo({ url: "https://x/l.webp", alt: "Site", href: "https://x/", place: "start", height: 60 }),
    { url: "https://x/l.webp", alt: "Site", href: "https://x/", place: "start", height: 60 }));
check("logo js url", T.normalizeLogo("javascript:alert(1)") === null);
check("logo svg data", T.normalizeLogo("data:image/svg+xml,<svg/>") === null);
check("logo png data", T.normalizeLogo("data:image/png;base64,AAAA") !== null);
check("logo bad href dropped", T.normalizeLogo({ url: "/l.png", href: "javascript:x" }).href === null);
check("logo bad place", T.normalizeLogo({ url: "/l.png", place: "top" }).place === "both");
check("logo height clamp", T.normalizeLogo({ url: "/l.png", height: 5000 }).height === 40);
check("logo none", T.normalizeLogo(null) === null);
check("logo no url", T.normalizeLogo({ alt: "x" }) === null);

// normalizeTheme
let n = T.normalizeTheme(undefined, undefined);
check("default preset", n.preset === "default" && n.values.primary === "26, 175, 255" && Object.keys(n.values).length === 1);
check("default no warnings", n.warnings.length === 0);
n = T.normalizeTheme(undefined, "#ff0000");
check("legacy color", n.values.primary === "255, 0, 0");
n = T.normalizeTheme(undefined, "#zz");
check("legacy color bad", n.values.primary === "26, 175, 255" && n.warnings.some((w) => w.includes("EJS_color")));
n = T.normalizeTheme("romm");
check("preset string", n.preset === "romm" && n.values.primary === "139, 116, 232" && n.values.panel.startsWith("var(--r-color-panel"));
n = T.normalizeTheme("romm", "#00ff00");
check("legacy color over preset", n.values.primary === "0, 255, 0");
n = T.normalizeTheme({ preset: "romm", primary: "#123456" }, "#00ff00");
check("theme primary beats legacy", n.values.primary === "18, 52, 86");
n = T.normalizeTheme({ preset: "terminal", text: "#ffffff", logo: "l.png" });
check("override + logo", n.values.text === "#ffffff" && n.values.font.includes("monospace") && n.logo.url === "l.png");
n = T.normalizeTheme("nope");
check("unknown preset", n.preset === "default" && n.warnings[0].includes("Unknown theme preset"));
n = T.normalizeTheme("nope", null, "romm");
check("unknown preset fallback", n.preset === "romm");
n = T.normalizeTheme(undefined, null, "romm");
check("host profile fallback", n.preset === "romm");
n = T.normalizeTheme({ colour: "#fff" });
check("unknown key", n.warnings.some((w) => w.includes("Unknown theme key")));
n = T.normalizeTheme({ text: "url(x)" });
check("bad value warned + skipped", n.values.text === undefined && n.warnings.some((w) => w.includes("Bad theme value for text")));
n = T.normalizeTheme(42);
check("bad type", n.preset === "default" && n.warnings.length === 1);
n = T.normalizeTheme({ logo: "javascript:x" });
check("bad logo warned", n.logo === null && n.warnings.some((w) => w.includes("logo")));
for (const p of Object.keys(T.THEME_PRESETS)) {
    const x = T.normalizeTheme(p);
    check("preset clean " + p, x.warnings.length === 0, x.warnings);
}

// themeVars
const v = T.themeVars(T.normalizeTheme({ preset: "default", text: "#eee" }));
check("vars all keys", Object.keys(v).length === Object.keys(T.THEME_KEYS).length);
check("vars set", v["--ejs-text"] === "#eee" && v["--ejs-primary-color"] === "26, 175, 255");
check("vars unset null", v["--ejs-panel"] === null);

// contrast
check("contrast white black", T.contrastRatio("#fff", "#000") === 21);
check("contrast same", T.contrastRatio("#777", "#777") === 1);
check("contrast bad", T.contrastRatio("x", "#000") === null);
check("contrast warn", T.contrastWarnings(T.normalizeTheme({ panel: "#ffffff", text: "#eeeeee" })).length === 1);
check("contrast ok", T.contrastWarnings(T.normalizeTheme("contrast")).length === 0);
check("contrast terminal ok", T.contrastWarnings(T.normalizeTheme("terminal")).length === 0);
check("contrast translucent panel skipped", T.contrastWarnings(T.normalizeTheme({ panel: "rgba(255,255,255,0.2)", text: "#eee" })).length === 0);
check("contrast var skipped", T.contrastWarnings(T.normalizeTheme("romm")).length === 0);

// resolveUi
let u = T.resolveUi();
check("ui defaults", u.scale === 1 && !u.reduceMotion && !u.highContrast && u.theme === null);
u = T.resolveUi({}, {}, { reduceMotion: true, moreContrast: true, forcedColors: true });
check("ui follows device", u.reduceMotion && u.highContrast && u.forcedColors);
u = T.resolveUi({ reducedMotion: false }, {}, { reduceMotion: true });
check("ui host off beats device", !u.reduceMotion);
u = T.resolveUi({ reducedMotion: false }, { motion: "on" }, {});
check("ui player on beats host", u.reduceMotion);
u = T.resolveUi({ highContrast: true }, { contrast: "off" }, {});
check("ui player off beats host", !u.highContrast);
u = T.resolveUi({ highContrast: "auto" }, { contrast: "auto" }, { moreContrast: true });
check("ui auto strings", u.highContrast);
u = T.resolveUi({ uiScale: 1.5 }, {}, {});
check("ui host scale", u.scale === 1.5);
u = T.resolveUi({ uiScale: 1.5 }, { scale: "2" }, {});
check("ui player scale", u.scale === 2);
u = T.resolveUi({ uiScale: 9 }, {}, {});
check("ui scale clamp", u.scale === 1);
u = T.resolveUi({}, { theme: "terminal" }, {});
check("ui player theme", u.theme === "terminal");
u = T.resolveUi({ themeLock: true }, { theme: "terminal" }, {});
check("ui theme locked", u.theme === null);
u = T.resolveUi({}, { theme: "bogus" }, {});
check("ui bad theme", u.theme === null);
u = T.resolveUi({}, { theme: "auto" }, {});
check("ui auto theme", u.theme === null);

// Stylesheet: every theme variable is used with the stock colour as fallback
const css = fs.readFileSync(fileURLToPath(new URL("../../data/emulator.css", import.meta.url)), "utf8");
for (const name of Object.values(T.THEME_KEYS)) {
    if (name === "--ejs-primary-color" || name === "--ejs-focus" || name === "--ejs-radius") continue;
    check("css uses " + name, new RegExp("var\\(" + name + ", ").test(css));
}
check("css focus ring", css.includes("var(--ejs-focus, rgba(var(--ejs-primary-color), 1))"));
check("css radius class", css.includes(".ejs_themed_radius") && css.includes("var(--ejs-radius)"));
check("css ui scale", css.includes("zoom: var(--ejs-ui-scale, 1)"));
check("css reduce motion", css.includes(".ejs_reduce_motion *"));
check("css forced colors", css.includes("@media (forced-colors: active)"));
check("css no bare var", !/var\(--ejs-(text|text-muted|panel|hover|border|danger|warning|ok|font)\)/.test(css));

console.log(`theme: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
