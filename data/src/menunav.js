/**
 * Keyboard and gamepad navigation of the player menus: menu key parsing, key/pad -> action,
 * the pad "open menu" combo and picking the next control on screen in a direction.
 */

export const DEFAULT_MENU_KEY = "F1";
export const COMBO_HOLD_MS = 600;
export const GUIDE_LABEL = "GAMEPAD_16";

/** "F1" / "Ctrl+M" / "Shift+Escape" -> { key, ctrl, alt, shift, meta } or null (false/"" = off) */
export function parseKeySpec(spec) {
    if (spec === false || spec === null || spec === "") return null;
    if (spec === undefined || spec === true) spec = DEFAULT_MENU_KEY;
    if (typeof spec !== "string") return null;
    const parts = spec.split("+").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    const out = { key: "", ctrl: false, alt: false, shift: false, meta: false };
    for (const p of parts) {
        const l = p.toLowerCase();
        if (l === "ctrl" || l === "control") out.ctrl = true;
        else if (l === "alt" || l === "option") out.alt = true;
        else if (l === "shift") out.shift = true;
        else if (l === "meta" || l === "cmd" || l === "win") out.meta = true;
        else out.key = l === "esc" ? "escape" : l === "space" ? " " : l;
    }
    return out.key ? out : null;
}

/** Does a keyboard event match a parsed key spec */
export function matchesKey(e, spec) {
    if (!spec || !e || typeof e.key !== "string") return false;
    return e.key.toLowerCase() === spec.key && !!e.ctrlKey === spec.ctrl && !!e.altKey === spec.alt &&
        !!e.shiftKey === spec.shift && !!e.metaKey === spec.meta;
}

/** Readable form of a key spec ("F1", "Ctrl+M") */
export function keySpecText(spec) {
    if (!spec) return "";
    const k = spec.key === " " ? "Space" : spec.key.length === 1 ? spec.key.toUpperCase() : spec.key.charAt(0).toUpperCase() + spec.key.slice(1);
    return [spec.ctrl && "Ctrl", spec.alt && "Alt", spec.shift && "Shift", spec.meta && "Meta", k].filter(Boolean).join("+");
}

/** Key -> menu action: up/down/left/right/activate/back/first/last, or null */
export function keyAction(key) {
    switch (key) {
    case "ArrowUp": return "up";
    case "ArrowDown": return "down";
    case "ArrowLeft": return "left";
    case "ArrowRight": return "right";
    case "Enter": case " ": case "Spacebar": return "activate";
    case "Escape": case "Backspace": return "back";
    case "Home": return "first";
    case "End": return "last";
    default: return null;
    }
}

/** Gamepad button/axis label -> menu action, or null */
export function padAction(label) {
    switch (label) {
    case "DPAD_UP": case "LEFT_STICK_Y:-1": return "up";
    case "DPAD_DOWN": case "LEFT_STICK_Y:+1": return "down";
    case "DPAD_LEFT": case "LEFT_STICK_X:-1": return "left";
    case "DPAD_RIGHT": case "LEFT_STICK_X:+1": return "right";
    case "BUTTON_1": return "activate";
    case "BUTTON_2": return "back";
    case "START": case GUIDE_LABEL: return "close";
    case "LEFT_TOP_SHOULDER": return "first";
    case "RIGHT_TOP_SHOULDER": return "last";
    default: return null;
    }
}

/**
 * Pad combo that opens the menu: Guide/Home on its own, or Select + Start held together.
 * feed(type, label, now) returns true once when the combo fires.
 */
export class PadMenuCombo {
    constructor(holdMs = COMBO_HOLD_MS) {
        this.holdMs = holdMs;
        this.down = new Set();
        this.since = null;
        this.fired = false;
    }
    feed(type, label, now) {
        if (type === "buttondown") {
            this.down.add(label);
            if (label === GUIDE_LABEL) return true;
        } else if (type === "buttonup") {
            this.down.delete(label);
            this.fired = false;
        }
        const both = this.down.has("SELECT") && this.down.has("START");
        if (!both) {
            this.since = null;
            return false;
        }
        if (this.since === null) this.since = now;
        return this.poll(now);
    }
    // Called on a timer while both are held
    poll(now) {
        if (this.since === null || this.fired) return false;
        if (now - this.since >= this.holdMs) {
            this.fired = true;
            return true;
        }
        return false;
    }
    holding() {
        return this.since !== null && !this.fired;
    }
    reset() {
        this.down.clear();
        this.since = null;
        this.fired = false;
    }
}

/**
 * Pick the control to move to. from + candidates are rects { left, top, width, height };
 * dir = up/down/left/right. Returns the candidate index or -1.
 * Prefers controls in line with the current one, then the nearest.
 */
export function pickInDirection(from, candidates, dir) {
    const cx = (r) => r.left + r.width / 2;
    const cy = (r) => r.top + r.height / 2;
    const fx = cx(from), fy = cy(from);
    let best = -1, bestScore = Infinity;
    candidates.forEach((r, i) => {
        if (!r || (r.width === 0 && r.height === 0)) return;
        let main, cross, overlap;
        if (dir === "down" || dir === "up") {
            main = dir === "down" ? r.top - (from.top + from.height) : from.top - (r.top + r.height);
            if (dir === "down" ? cy(r) <= fy + 1 : cy(r) >= fy - 1) return;
            cross = Math.abs(cx(r) - fx);
            overlap = Math.min(r.left + r.width, from.left + from.width) - Math.max(r.left, from.left) > 0;
        } else {
            main = dir === "right" ? r.left - (from.left + from.width) : from.left - (r.left + r.width);
            if (dir === "right" ? cx(r) <= fx + 1 : cx(r) >= fx - 1) return;
            cross = Math.abs(cy(r) - fy);
            overlap = Math.min(r.top + r.height, from.top + from.height) - Math.max(r.top, from.top) > 0;
        }
        const score = Math.max(main, 0) + cross * (overlap ? 0.5 : 2) + (overlap ? 0 : 1000);
        if (score < bestScore) {
            bestScore = score;
            best = i;
        }
    });
    return best;
}

/** Next index for Tab / Shift+Tab inside a focus trap */
export function trapIndex(current, count, back) {
    if (count <= 0) return -1;
    if (current < 0) return back ? count - 1 : 0;
    return (current + (back ? count - 1 : 1)) % count;
}

/** Selector for things a player can operate in the menus */
export const FOCUSABLE = [
    "button:not([disabled])", "a[href]", "input:not([disabled]):not([type=hidden])", "select:not([disabled])",
    "textarea:not([disabled])", "[tabindex]:not([tabindex='-1'])", ".ejs_settings_main_bar", "a.ejs_button"
].join(",");

/** Elements built as clickable <div>/<a> that need a tabindex + role to be reachable */
export const CLICKABLE_FIX = ".ejs_settings_main_bar, a.ejs_button, a:not([href])";
