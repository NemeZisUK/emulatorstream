/**
 * Host theming: a preset name or a theme object -> CSS custom properties on the player root.
 * Unset properties fall back to the stock colours in emulator.css.
 */

/** Theme key -> CSS custom property */
export const THEME_KEYS = {
    primary: "--ejs-primary-color",
    text: "--ejs-text",
    textMuted: "--ejs-text-muted",
    panel: "--ejs-panel",
    hover: "--ejs-hover",
    border: "--ejs-border",
    focus: "--ejs-focus",
    danger: "--ejs-danger",
    warning: "--ejs-warning",
    ok: "--ejs-ok",
    font: "--ejs-font",
    radius: "--ejs-radius"
};

export const DEFAULT_PRIMARY = "#1aafff";

export const THEME_PRESETS = {
    default: { primary: DEFAULT_PRIMARY },
    // Follows RomM's own --r-color-* variables when the player sits inside RomM, RomM's dark colours otherwise
    romm: {
        primary: "#8b74e8",
        text: "var(--r-color-fg, #ffffff)",
        textMuted: "var(--r-color-fg-muted, #ffffff8c)",
        panel: "var(--r-color-panel, #100c1cf7)",
        hover: "var(--r-color-surface-hover, #ffffff1f)",
        border: "var(--r-color-panel-border, #ffffff1a)",
        focus: "var(--r-color-brand-primary, #8b74e8)",
        danger: "var(--r-color-danger-fg, #f87171)",
        warning: "var(--r-color-warning-fg, #facc15)",
        ok: "var(--r-color-success, #4ade80)",
        radius: "8px"
    },
    terminal: {
        primary: "#33ff66",
        text: "#c8ffd4",
        textMuted: "#6fbf80",
        panel: "rgba(0, 8, 2, 0.94)",
        hover: "rgba(51, 255, 102, 0.14)",
        border: "rgba(51, 255, 102, 0.35)",
        focus: "#33ff66",
        danger: "#ff5c5c",
        warning: "#ffd84d",
        ok: "#33ff66",
        font: "ui-monospace, \"Cascadia Mono\", Consolas, \"Courier New\", monospace",
        radius: "0px"
    },
    contrast: {
        primary: "#ffd600",
        text: "#ffffff",
        textMuted: "#ffffff",
        panel: "#000000",
        hover: "#333333",
        border: "#ffffff",
        focus: "#ffd600",
        danger: "#ff6e6e",
        warning: "#ffd600",
        ok: "#7dff9a",
        radius: "4px"
    }
};

export const LOGO_PLACES = ["both", "start", "menu"];

const NAMED = { black: [0, 0, 0], white: [255, 255, 255], transparent: [0, 0, 0, 0] };

/** "#rgb" / "#rgba" / "#rrggbb" / "#rrggbbaa" / "rgb(...)" / "rgba(...)" / a few names -> [r, g, b, a] or null */
export function parseColor(value) {
    if (typeof value !== "string") return null;
    const s = value.trim().toLowerCase();
    if (NAMED[s]) {
        const c = NAMED[s];
        return [c[0], c[1], c[2], c.length > 3 ? c[3] : 1];
    }
    let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
    if (m) {
        let h = m[1];
        if (h.length <= 4) h = h.split("").map((x) => x + x).join("");
        const n = (i) => parseInt(h.slice(i, i + 2), 16);
        return [n(0), n(2), n(4), h.length === 8 ? Math.round(n(6) / 255 * 1000) / 1000 : 1];
    }
    m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(s);
    if (m) {
        const rgb = [m[1], m[2], m[3]].map(Number);
        if (rgb.some((x) => !(x >= 0 && x <= 255))) return null;
        let a = 1;
        if (m[4] !== undefined) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4]);
        if (!(a >= 0 && a <= 1)) return null;
        return [...rgb.map(Math.round), a];
    }
    return null;
}

/** Colour -> "r, g, b" (the form --ejs-primary-color uses) or null */
export function toTriplet(value) {
    const c = parseColor(value);
    return c ? c.slice(0, 3).join(", ") : null;
}

/** var(--name) or var(--name, fallback): lets a host point at its own variables */
export function isCssVar(value) {
    return typeof value === "string" && /^var\(\s*--[\w-]+\s*(,[^;{}<>]*)?\)$/.test(value.trim());
}

// Plain values that are safe inside a style attribute
const safeText = (v) => typeof v === "string" && v.trim() !== "" && v.length <= 300 && !/[;{}<>]|url\s*\(|expression\s*\(/i.test(v);

/** Check one theme value; returns the CSS text or null */
export function themeValue(key, value) {
    if (value === null || value === undefined || value === "") return null;
    if (key === "primary") return toTriplet(String(value));
    if (key === "font") return safeText(value) ? value.trim() : null;
    if (key === "radius") {
        if (typeof value === "number" && value >= 0 && value <= 64) return value + "px";
        return typeof value === "string" && /^\d{1,2}(\.\d+)?(px|rem|em)$/.test(value.trim()) ? value.trim() : null;
    }
    if (isCssVar(value)) return value.trim();
    return parseColor(value) ? value.trim() : null;
}

/** Logo: a string URL or { url, alt, href, place: both|start|menu, height } -> object or null */
export function normalizeLogo(logo) {
    if (!logo) return null;
    const o = typeof logo === "string" ? { url: logo } : logo;
    if (typeof o !== "object" || typeof o.url !== "string") return null;
    const url = o.url.trim();
    if (!/^(https?:|data:image\/|blob:|\/|\.{0,2}\/|[\w-])/i.test(url) || /^(javascript|vbscript):/i.test(url)) return null;
    if (/^data:image\/svg/i.test(url)) return null;
    let href = typeof o.href === "string" ? o.href.trim() : null;
    if (href && !/^(https?:|\/|\.{0,2}\/)/i.test(href)) href = null;
    const height = typeof o.height === "number" && o.height >= 12 && o.height <= 200 ? o.height : 40;
    return {
        url,
        alt: typeof o.alt === "string" ? o.alt : "",
        href,
        place: LOGO_PLACES.includes(o.place) ? o.place : "both",
        height
    };
}

/**
 * Host theme (EJS_theme) + legacy EJS_color -> { preset, values: {key: css}, logo, warnings: [] }.
 * theme = "romm" or { preset: "romm", primary: "#ff0000", logo: "logo.png", ... }.
 */
export function normalizeTheme(theme, legacyColor, fallbackPreset = "default") {
    const warnings = [];
    let input = theme;
    if (typeof input === "string") input = { preset: input };
    if (input !== null && input !== undefined && typeof input !== "object") {
        warnings.push("EJS_theme must be a preset name or an object");
        input = null;
    }
    input = input || {};
    let preset = input.preset || fallbackPreset;
    if (!THEME_PRESETS[preset]) {
        warnings.push("Unknown theme preset \"" + preset + "\"");
        preset = THEME_PRESETS[fallbackPreset] ? fallbackPreset : "default";
    }
    const raw = { ...THEME_PRESETS[preset] };
    if (typeof legacyColor === "string" && legacyColor && !("primary" in input)) {
        if (toTriplet(legacyColor)) raw.primary = legacyColor;
        else warnings.push("EJS_color is not a colour: " + legacyColor);
    }
    for (const key of Object.keys(input)) {
        if (key === "preset" || key === "logo") continue;
        if (!(key in THEME_KEYS)) {
            warnings.push("Unknown theme key \"" + key + "\"");
            continue;
        }
        raw[key] = input[key];
    }
    const values = {};
    for (const key of Object.keys(raw)) {
        const v = themeValue(key, raw[key]);
        if (v === null) {
            if (raw[key] !== null && raw[key] !== undefined && raw[key] !== "") warnings.push("Bad theme value for " + key + ": " + raw[key]);
            continue;
        }
        values[key] = v;
    }
    if (!values.primary) values.primary = toTriplet(DEFAULT_PRIMARY);
    const logo = normalizeLogo(input.logo);
    if (input.logo && !logo) warnings.push("Theme logo ignored (needs an image URL)");
    return { preset, values, logo, warnings };
}

/** { "--ejs-...": css } for a normalised theme; keys the theme doesn't set are left to the stylesheet */
export function themeVars(norm) {
    const out = {};
    for (const key of Object.keys(THEME_KEYS)) {
        out[THEME_KEYS[key]] = norm.values[key] !== undefined ? norm.values[key] : null;
    }
    return out;
}

function luminance(c) {
    const f = (v) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

/** WCAG contrast ratio of two opaque colours (alpha ignored), or null */
export function contrastRatio(a, b) {
    const ca = parseColor(a), cb = parseColor(b);
    if (!ca || !cb) return null;
    const la = luminance(ca), lb = luminance(cb);
    return Math.round((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05) * 100) / 100;
}

/** Warnings for text that's hard to read on the panel colour (only when both are plain colours) */
export function contrastWarnings(norm) {
    const out = [];
    const panel = norm.values.panel;
    if (!panel || !parseColor(panel) || parseColor(panel)[3] < 0.6) return out;
    for (const key of ["text", "textMuted"]) {
        const r = contrastRatio(norm.values[key], panel);
        if (r !== null && r < 4.5) out.push("Theme " + key + " on panel contrast is " + r + ":1 (4.5:1 recommended)");
    }
    return out;
}

/** UI choices a player can make (settings), each "auto" or a value */
export const UI_PREF_IDS = {
    theme: "ejs_ui_theme",
    scale: "ejs_ui_scale",
    motion: "ejs_ui_motion",
    contrast: "ejs_ui_contrast"
};
export const UI_SCALES = ["1", "1.25", "1.5", "2"];

/**
 * Resolve what the player sees: host config, then the player's saved choices (unless locked).
 * host = { uiScale, reducedMotion, highContrast, themeLock }, prefs = { theme, scale, motion, contrast },
 * media = { reduceMotion, forcedColors, moreContrast } (from matchMedia).
 */
export function resolveUi(host = {}, prefs = {}, media = {}) {
    const pick = (pref, hostVal) => (pref && pref !== "auto") ? pref : (hostVal === undefined || hostVal === null ? "auto" : hostVal);
    const onOffAuto = (v, auto) => (v === true || v === "on") ? true : (v === false || v === "off") ? false : !!auto;
    let scale = Number(pick(prefs.scale, host.uiScale));
    if (!(scale >= 0.75 && scale <= 3)) scale = 1;
    const reduceMotion = onOffAuto(pick(prefs.motion, host.reducedMotion), media.reduceMotion);
    const highContrast = onOffAuto(pick(prefs.contrast, host.highContrast), media.moreContrast);
    const themePref = host.themeLock ? null : (prefs.theme && prefs.theme !== "auto" && THEME_PRESETS[prefs.theme] ? prefs.theme : null);
    return { scale, reduceMotion, highContrast, forcedColors: !!media.forcedColors, theme: themePref };
}
