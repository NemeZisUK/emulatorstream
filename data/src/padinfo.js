// Gamepad detection, printed button names and the Control Settings pad picture (EmulatorStream.js).
// Button numbers are W3C "standard" gamepad indexes, as used by gamepad.js.

export const PAD_FAMILIES = ["xbox", "playstation", "nintendo", "generic"];

// gamepad.js names for W3C indexes 0-16
export const W3C_LABELS = [
    "BUTTON_1", "BUTTON_2", "BUTTON_3", "BUTTON_4",
    "LEFT_TOP_SHOULDER", "RIGHT_TOP_SHOULDER", "LEFT_BOTTOM_SHOULDER", "RIGHT_BOTTOM_SHOULDER",
    "SELECT", "START", "LEFT_STICK", "RIGHT_STICK",
    "DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT", "GAMEPAD_16"
];

// Printed names per family, by W3C index
const NAMES = {
    xbox: ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "View", "Menu", "LS", "RS", "↑", "↓", "←", "→", "Guide"],
    playstation: ["✕", "○", "□", "△", "L1", "R1", "L2", "R2", "Share", "Options", "L3", "R3", "↑", "↓", "←", "→", "PS"],
    nintendo: ["B", "A", "Y", "X", "L", "R", "ZL", "ZR", "−", "+", "LS", "RS", "↑", "↓", "←", "→", "Home"],
    generic: ["1", "2", "3", "4", "L1", "R1", "L2", "R2", "Select", "Start", "L3", "R3", "↑", "↓", "←", "→", "Mode"]
};
const STICK_SHORT = { xbox: ["LS", "RS"], playstation: ["L", "R"], nintendo: ["LS", "RS"], generic: ["LS", "RS"] };

const VENDORS = { "045e": "xbox", "054c": "playstation", "057e": "nintendo", "2dc8": "nintendo" };
const PRODUCTS = {
    "045e:028e": "Xbox 360 Controller", "045e:028f": "Xbox 360 Controller", "045e:0719": "Xbox 360 Wireless Controller",
    "045e:02d1": "Xbox One Controller", "045e:02dd": "Xbox One Controller", "045e:02ea": "Xbox One S Controller",
    "045e:02e0": "Xbox One S Controller", "045e:02fd": "Xbox One S Controller", "045e:0b00": "Xbox Elite Controller 2",
    "045e:0b05": "Xbox Elite Controller 2", "045e:0b12": "Xbox Series Controller", "045e:0b13": "Xbox Series Controller",
    "054c:0268": "DualShock 3", "054c:05c4": "DualShock 4", "054c:09cc": "DualShock 4", "054c:0ba0": "DualShock 4",
    "054c:0ce6": "DualSense", "054c:0df2": "DualSense Edge",
    "057e:2006": "Joy-Con (L)", "057e:2007": "Joy-Con (R)", "057e:2009": "Switch Pro Controller", "057e:200e": "Joy-Con pair"
};
const FAMILY_NAMES = { xbox: "Xbox controller", playstation: "PlayStation controller", nintendo: "Nintendo controller", generic: "Gamepad" };

/** Vendor and product ids (4-digit lowercase hex) from a Gamepad.id, or nulls */
export function parsePadId(id) {
    id = String(id || "");
    let m = /vendor:\s*([0-9a-f]{1,4})\s*product:\s*([0-9a-f]{1,4})/i.exec(id);
    if (!m) m = /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-/i.exec(id);
    if (!m) return { vendor: null, product: null };
    const hex = (s) => s.toLowerCase().padStart(4, "0");
    return { vendor: hex(m[1]), product: hex(m[2]) };
}

/** Name from a Gamepad.id with the browser's vendor/mapping notes removed */
export function cleanPadName(id) {
    let s = String(id || "");
    s = s.replace(/\([^)]*\)/g, " ");
    s = s.replace(/^[0-9a-f]{1,4}-[0-9a-f]{1,4}-/i, "");
    s = s.replace(/\s+/g, " ").trim();
    return s;
}

function familyFromName(id) {
    const s = String(id || "").toLowerCase();
    if (/xbox|xinput|x-box/.test(s)) return "xbox";
    if (/dualsense|dualshock|playstation|sony/.test(s)) return "playstation";
    if (/pro controller|joy-con|nintendo|switch|8bitdo/.test(s)) return "nintendo";
    return null;
}

/**
 * What kind of pad this is: { family, name, vendor, product, standard }.
 * override = "xbox" | "playstation" | "nintendo" | "generic" forces the family ("auto" or empty = detect).
 */
export function detectPad(id, mapping, override) {
    const { vendor, product } = parsePadId(id);
    let family = (vendor && VENDORS[vendor]) || familyFromName(id) || "generic";
    let name = (vendor && product && PRODUCTS[vendor + ":" + product]) || null;
    if (!name) {
        const clean = cleanPadName(id);
        if (vendor === "2dc8" || /8bitdo/i.test(String(id))) name = clean || "8BitDo controller";
        else if (clean && !/^(standard gamepad|unknown gamepad)$/i.test(clean)) name = clean;
        else name = FAMILY_NAMES[family];
    }
    if (override && override !== "auto" && PAD_FAMILIES.includes(override)) family = override;
    return { family, name, vendor, product, standard: mapping === "standard" };
}

/** W3C index for a binding (gamepad.js label or number), or null for axes/unknown */
export function labelToIndex(value) {
    if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : null;
    const s = String(value === undefined || value === null ? "" : value);
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const i = W3C_LABELS.indexOf(s);
    if (i >= 0) return i;
    const m = /^GAMEPAD_(\d+)$/.exec(s);
    return m ? parseInt(m[1], 10) : null;
}

/** Printed name of a binding on this family of pad: "✕", "LB", "LS ↑"; "" when unbound */
export function padButtonName(family, value) {
    if (value === undefined || value === null || value === "") return "";
    const names = NAMES[family] || NAMES.generic;
    const s = String(value);
    const axis = /^(LEFT|RIGHT)_STICK_([XY]):([+-])1$/.exec(s);
    if (axis) {
        const stick = (STICK_SHORT[family] || STICK_SHORT.generic)[axis[1] === "LEFT" ? 0 : 1];
        const dir = axis[2] === "X" ? (axis[3] === "+" ? "→" : "←") : (axis[3] === "+" ? "↓" : "↑");
        return stick + " " + dir;
    }
    const extra = /^EXTRA_STICK_(\d+):([+-])1$/.exec(s);
    if (extra) return "Axis " + extra[1] + " " + extra[2];
    const i = labelToIndex(value);
    if (i === null) return s;
    return i < names.length ? names[i] : "Button " + (i + 1);
}

const DIRS = /\s*\b(UP|DOWN|LEFT|RIGHT)$/;
const stripDir = (label) => String(label).replace(DIRS, "").trim();

/**
 * Which console buttons sit on each part of the pad.
 * buttons = [{id, label}], controls = {id: {value2}} for one player.
 * Returns { buttons: {w3cIndex: [labels]}, sticks: {LEFT: [labels], RIGHT: [labels]} }.
 */
export function padBindings(buttons, controls) {
    const out = { buttons: {}, sticks: { LEFT: [], RIGHT: [] } };
    for (const b of buttons || []) {
        const c = controls && controls[b.id];
        if (!c || c.value2 === undefined || c.value2 === null || c.value2 === "") continue;
        const axis = /^(LEFT|RIGHT)_STICK_[XY]:[+-]1$/.exec(String(c.value2));
        if (axis) {
            out.sticks[axis[1]].push(b.label);
            continue;
        }
        const i = labelToIndex(c.value2);
        if (i === null) continue;
        (out.buttons[i] = out.buttons[i] || []).push(b.label);
    }
    return out;
}

// Short callout text for a group of labels (directions folded: "L STICK UP/DOWN/..." becomes "L STICK")
function calloutText(labels, fallback) {
    const seen = [];
    for (const l of labels) {
        const t = stripDir(l) || fallback;
        if (!seen.includes(t)) seen.push(t);
    }
    return seen.join(" · ");
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);

// Pad drawing: viewBox 0 0 760 330, body between x 130 and 630
const W = 760, H = 330, LEFT_COL = 122, RIGHT_COL = 638;
function geometry(family) {
    const offset = family === "xbox" || family === "nintendo";
    return {
        face: [510, 140],
        dpad: offset ? [315, 205] : [250, 140],
        lstick: offset ? [250, 140] : [325, 210],
        rstick: offset ? [445, 205] : [435, 210],
        select: [345, 128], start: [415, 128], guide: [380, 165],
        lb: [210, 64, 90, 16], rb: [460, 64, 90, 16], lt: [220, 34, 70, 24], rt: [470, 34, 70, 24]
    };
}

// Spread callout y positions so labels don't overlap
function spread(items, gap, top, bottom) {
    items.sort((a, b) => a.y - b.y);
    for (let i = 0; i < items.length; i++) {
        items[i].ty = Math.max(items[i].y, top, i ? items[i - 1].ty + gap : top);
    }
    for (let i = items.length - 1; i >= 0; i--) {
        const max = i === items.length - 1 ? bottom : items[i + 1].ty - gap;
        if (items[i].ty > max) items[i].ty = max;
    }
    return items;
}

/**
 * SVG for the pad picture. bindings from padBindings(); shows the pad's printed names on the
 * buttons and the console's button names in callouts. opts.dpadName / opts.stickName = fallback words.
 */
export function padPictureSvg(family, bindings, opts = {}) {
    if (!PAD_FAMILIES.includes(family)) family = "generic";
    const names = NAMES[family];
    const g = geometry(family);
    const b = (bindings && bindings.buttons) || {};
    const sticks = (bindings && bindings.sticks) || { LEFT: [], RIGHT: [] };
    const dpadWord = opts.dpadName || "D-PAD";
    const stickWord = opts.stickName || "STICK";
    const parts = [];
    const callouts = [];
    const bound = (i) => b[i] && b[i].length;
    const cls = (i) => "ejs_pad_part" + (bound(i) ? " ejs_pad_bound" : "");
    const addCallout = (side, x, y, text) => { if (text) callouts.push({ side, x, y, text }); };

    parts.push(`<path class="ejs_pad_body" d="M250,80 H510 C570,80 600,110 615,170 L640,250 C648,285 615,300 590,280 L530,232 H230 L170,280 C145,300 112,285 120,250 L145,170 C160,110 190,80 250,80 Z"/>`);

    // Triggers and shoulders
    const rect = (i, r, side, label) => {
        parts.push(`<g class="${cls(i)}" data-pad="${i}"><rect x="${r[0]}" y="${r[1]}" width="${r[2]}" height="${r[3]}" rx="8"/>` +
            `<text x="${r[0] + r[2] / 2}" y="${r[1] + r[3] / 2 + 4}">${esc(label)}</text></g>`);
        if (bound(i)) addCallout(side, side === "L" ? r[0] : r[0] + r[2], r[1] + r[3] / 2, calloutText(b[i], label));
    };
    rect(6, g.lt, "L", names[6]); rect(4, g.lb, "L", names[4]);
    rect(7, g.rt, "R", names[7]); rect(5, g.rb, "R", names[5]);

    // D-pad
    const [dx, dy] = g.dpad;
    const arms = { 12: [dx - 11, dy - 35, 22, 25], 13: [dx - 11, dy + 10, 22, 25], 14: [dx - 35, dy - 11, 25, 22], 15: [dx + 10, dy - 11, 25, 22] };
    parts.push(`<rect class="ejs_pad_part" x="${dx - 11}" y="${dy - 11}" width="22" height="22"/>`);
    const dpadLabels = [];
    for (const i of [12, 13, 14, 15]) {
        const a = arms[i];
        parts.push(`<g class="${cls(i)}" data-pad="${i}"><rect x="${a[0]}" y="${a[1]}" width="${a[2]}" height="${a[3]}" rx="3"/></g>`);
        if (bound(i)) dpadLabels.push(...b[i]);
    }
    if (dpadLabels.length) addCallout(dx < 380 ? "L" : "R", dx < 380 ? dx - 35 : dx + 35, dy, calloutText(dpadLabels, dpadWord));

    // Sticks (press = 10/11, movement = axes)
    const stick = (i, c, side, axisLabels) => {
        const on = bound(i) || axisLabels.length;
        parts.push(`<g class="ejs_pad_part${on ? " ejs_pad_bound" : ""}" data-pad="${i}" data-axis="${i === 10 ? "LEFT" : "RIGHT"}_STICK">` +
            `<circle cx="${c[0]}" cy="${c[1]}" r="24"/><circle class="ejs_pad_cap" cx="${c[0]}" cy="${c[1]}" r="15"/>` +
            `<text x="${c[0]}" y="${c[1] + 4}">${esc(names[i])}</text></g>`);
        const labels = [...axisLabels, ...(bound(i) ? b[i] : [])];
        if (labels.length) addCallout(side, side === "L" ? c[0] - 24 : c[0] + 24, c[1], calloutText(labels, stickWord));
    };
    stick(10, g.lstick, g.lstick[0] < 380 ? "L" : "R", sticks.LEFT);
    stick(11, g.rstick, g.rstick[0] < 380 ? "L" : "R", sticks.RIGHT);

    // Face buttons: bottom 0, right 1, left 2, top 3
    const [fx, fy] = g.face;
    const pos = { 0: [fx, fy + 30], 1: [fx + 30, fy], 2: [fx - 30, fy], 3: [fx, fy - 30] };
    for (const i of [3, 2, 1, 0]) {
        const p = pos[i];
        parts.push(`<g class="${cls(i)} ejs_pad_face" data-pad="${i}"><circle cx="${p[0]}" cy="${p[1]}" r="15"/>` +
            `<text x="${p[0]}" y="${p[1] + 5}">${esc(names[i])}</text></g>`);
        if (bound(i)) addCallout("R", p[0] + 15, p[1], calloutText(b[i], names[i]));
    }

    // Select / Start / Guide
    const pill = (i, c, side) => {
        parts.push(`<g class="${cls(i)}" data-pad="${i}"><rect x="${c[0] - 20}" y="${c[1] - 8}" width="40" height="16" rx="8"/>` +
            `<text class="ejs_pad_small" x="${c[0]}" y="${c[1] + 24}">${esc(names[i])}</text></g>`);
        if (bound(i)) addCallout(side, side === "L" ? c[0] - 20 : c[0] + 20, c[1], calloutText(b[i], names[i]));
    };
    pill(8, g.select, "L"); pill(9, g.start, "R");
    parts.push(`<g class="${cls(16)}" data-pad="16"><circle cx="${g.guide[0]}" cy="${g.guide[1]}" r="10"/></g>`);
    if (bound(16)) addCallout("L", g.guide[0] - 10, g.guide[1], calloutText(b[16], names[16]));

    // Callouts in two columns with leader lines
    const lines = [];
    for (const side of ["L", "R"]) {
        const items = spread(callouts.filter(c => c.side === side), 19, 16, H - 10);
        for (const c of items) {
            const tx = side === "L" ? LEFT_COL : RIGHT_COL;
            const knee = side === "L" ? tx + 6 : tx - 6;
            lines.push(`<polyline class="ejs_pad_leader" points="${c.x},${c.y} ${knee},${c.ty} ${tx},${c.ty}"/>`);
            lines.push(`<text class="ejs_pad_callout" x="${side === "L" ? tx - 4 : tx + 4}" y="${c.ty + 4}" text-anchor="${side === "L" ? "end" : "start"}">${esc(c.text)}</text>`);
        }
    }
    return `<svg class="ejs_pad_svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img">` +
        parts.join("") + lines.join("") + `</svg>`;
}

const KEY_GLYPHS = { "up arrow": "↑", "down arrow": "↓", "left arrow": "←", "right arrow": "→", "enter": "Enter", "shift": "Shift", "space": "Space", "tab": "Tab", "backspace": "⌫", "escape": "Esc", "ctrl": "Ctrl", "alt": "Alt" };
/** Short key-cap text for a keyMap name */
export function keyCapName(name) {
    if (name === undefined || name === null || name === "") return "";
    const s = String(name);
    if (KEY_GLYPHS[s] !== undefined) return KEY_GLYPHS[s];
    return s.length === 1 ? s.toUpperCase() : s.replace(/\b\w/g, (c) => c.toUpperCase());
}
