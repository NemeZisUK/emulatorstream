/**
 * Mouse support for computer systems (Amiga, Atari ST, X68000, DOS, PC-98) and Doom: which cores take a mouse, the Mouse settings,
 * gamepad-as-mouse movement and touch trackpad gestures. No DOM here; frontend.js and emulator.js do the wiring.
 */

// Cores that read a relative mouse (RETRO_DEVICE_MOUSE) on port 1
export const MOUSE_CORES = {
    puae: { system: "amiga" },
    hatari: { system: "atarist" },
    px68k: { system: "x68000" },
    dosbox_pure: { system: "dos" },
    np2kai: { system: "pc98" },
    prboom: { system: "doom" },
    uzdoom: { system: "doom" }
};

/** Mouse info for a core, or null when the core has no mouse to drive */
export function mouseSupport(core) {
    if (typeof core !== "string" || !Object.prototype.hasOwnProperty.call(MOUSE_CORES, core)) return null;
    return { core, ...MOUSE_CORES[core] };
}

export const MOUSE_SETTING_IDS = {
    padMouse: "mouse-pad",
    padSpeed: "mouse-pad-speed",
    padLeft: "mouse-pad-left",
    padRight: "mouse-pad-right",
    padToggle: "mouse-pad-toggle",
    touch: "mouse-touch",
    touchSpeed: "mouse-touch-speed"
};

export const MOUSE_DEFAULTS = {
    "mouse-pad": "off",
    "mouse-pad-speed": "normal",
    "mouse-pad-left": "RIGHT_BOTTOM_SHOULDER",
    "mouse-pad-right": "LEFT_BOTTOM_SHOULDER",
    "mouse-pad-toggle": "none",
    "mouse-touch": "trackpad",
    "mouse-touch-speed": "normal"
};

export const PAD_SOURCES = { off: "Off", left: "Left stick", right: "Right stick", dpad: "D-pad" };
export const SPEEDS = { slow: "Slow", normal: "Normal", fast: "Fast" };
// Pointer units per 60 Hz frame with the stick pushed all the way
export const PAD_SPEED = { slow: 4, normal: 8, fast: 14 };
// Pointer units per CSS pixel of finger movement
export const TOUCH_SPEED = { slow: 1, normal: 1.6, fast: 2.6 };

// Pad buttons that can click (gamepad.js labels) with their generic names
export const CLICK_BUTTONS = {
    none: "None",
    RIGHT_BOTTOM_SHOULDER: "R2 / RT",
    LEFT_BOTTOM_SHOULDER: "L2 / LT",
    RIGHT_TOP_SHOULDER: "R1 / RB",
    LEFT_TOP_SHOULDER: "L1 / LB",
    RIGHT_STICK: "R3",
    LEFT_STICK: "L3",
    BUTTON_1: "Bottom face button",
    BUTTON_2: "Right face button"
};
export const TOGGLE_BUTTONS = { none: "None (always on)", LEFT_STICK: "L3", RIGHT_STICK: "R3", SELECT: "Select" };

const STICK_AXES = { left: ["LEFT_STICK_X", "LEFT_STICK_Y"], right: ["RIGHT_STICK_X", "RIGHT_STICK_Y"] };
const DPAD_BUTTONS = ["DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"];
// gamepad.js axis order
const AXIS_INDEX = { LEFT_STICK_X: 0, LEFT_STICK_Y: 1, RIGHT_STICK_X: 2, RIGHT_STICK_Y: 3 };

const pick = (table, value, fallback) => (Object.prototype.hasOwnProperty.call(table, value) ? value : fallback);

/** Settings with every value checked; get(id) returns the stored string or undefined */
export function readMouseSettings(get) {
    const v = (id) => {
        const x = get(id);
        return typeof x === "string" ? x : MOUSE_DEFAULTS[id];
    };
    return {
        padMouse: pick(PAD_SOURCES, v("mouse-pad"), "off"),
        padSpeed: pick(SPEEDS, v("mouse-pad-speed"), "normal"),
        padLeft: pick(CLICK_BUTTONS, v("mouse-pad-left"), "RIGHT_BOTTOM_SHOULDER"),
        padRight: pick(CLICK_BUTTONS, v("mouse-pad-right"), "LEFT_BOTTOM_SHOULDER"),
        padToggle: pick(TOGGLE_BUTTONS, v("mouse-pad-toggle"), "none"),
        touch: v("mouse-touch") === "off" ? "off" : "trackpad",
        touchSpeed: pick(SPEEDS, v("mouse-touch-speed"), "normal")
    };
}

/** Axis indexes (into gamepad.js axes) for a stick source, or null */
export function stickAxes(source) {
    const names = STICK_AXES[source];
    return names ? names.map((n) => AXIS_INDEX[n]) : null;
}

/**
 * Pad event that belongs to the mouse and must not reach the core.
 * active = pad mouse currently on (the toggle button is always taken while a source is chosen).
 */
export function padEventIsMouse(e, cfg, active) {
    if (!e || !cfg || cfg.padMouse === "off") return false;
    if (e.type === "buttondown" || e.type === "buttonup") {
        if (cfg.padToggle !== "none" && e.label === cfg.padToggle) return true;
        if (!active) return false;
        if (cfg.padMouse === "dpad" && DPAD_BUTTONS.includes(e.label)) return true;
        return (cfg.padLeft !== "none" && e.label === cfg.padLeft) || (cfg.padRight !== "none" && e.label === cfg.padRight);
    }
    if (e.type === "axischanged" && active) {
        const names = STICK_AXES[cfg.padMouse];
        return !!names && names.includes(e.axis);
    }
    return false;
}

/** Stick position (-1..1 each) to pointer movement for dtMs; round dead zone, then a curve for fine control */
export function stickDelta(x, y, speed, dtMs, deadzone = 0.15) {
    x = Number(x) || 0;
    y = Number(y) || 0;
    const mag = Math.hypot(x, y);
    if (mag <= deadzone) return { dx: 0, dy: 0 };
    const amount = Math.pow(Math.min(1, (mag - deadzone) / (1 - deadzone)), 1.7);
    const perFrame = (PAD_SPEED[speed] || PAD_SPEED.normal) * amount * (dtMs / (1000 / 60));
    return { dx: (x / mag) * perFrame, dy: (y / mag) * perFrame };
}

/** D-pad (booleans) to pointer movement for dtMs; diagonals keep the same speed */
export function dpadDelta(up, down, left, right, speed, dtMs) {
    const x = (right ? 1 : 0) - (left ? 1 : 0);
    const y = (down ? 1 : 0) - (up ? 1 : 0);
    if (!x && !y) return { dx: 0, dy: 0 };
    const perFrame = (PAD_SPEED[speed] || PAD_SPEED.normal) * 0.75 * (dtMs / (1000 / 60));
    const scale = x && y ? Math.SQRT1_2 : 1;
    return { dx: x * perFrame * scale, dy: y * perFrame * scale };
}

/** Whole-number steps to send now; the fraction is carried to the next frame */
export class DeltaAccumulator {
    constructor() {
        this.x = 0;
        this.y = 0;
    }
    add(dx, dy) {
        this.x += dx;
        this.y += dy;
        // Small nudge so float sums like 0.3 * 10 reach the whole number
        const sx = Math.trunc(this.x + Math.sign(this.x) * 1e-9);
        const sy = Math.trunc(this.y + Math.sign(this.y) * 1e-9);
        this.x -= sx;
        this.y -= sy;
        return { dx: sx, dy: sy };
    }
    reset() {
        this.x = 0;
        this.y = 0;
    }
}

export const TAP_MS = 250;
export const TAP_MOVE = 10;
export const HOLD_MS = 400;
export const CLICK_MS = 60;

/**
 * Touch trackpad: one finger drags the pointer, tap = left click, two-finger tap = right click,
 * press and hold then move = drag with the left button held.
 * Feed it touch lists ({ id, x, y } in CSS pixels) and times; it returns actions:
 * { type: "move", dx, dy } (CSS pixels) / { type: "down" | "up", button: 0 | 2 }.
 * Call tick(now) every frame for the delayed button releases and the hold timer.
 */
export class TrackpadGestures {
    constructor() {
        this.reset();
    }
    reset() {
        this.touches = new Map();
        this.startTime = 0;
        this.maxTouches = 0;
        this.moved = false;
        this.dragging = false;
        this.pending = [];
        this.primary = null;
    }
    start(list, now) {
        const out = [];
        if (this.touches.size === 0) {
            this.startTime = now;
            this.maxTouches = 0;
            this.moved = false;
            this.primary = list.length ? list[0].id : null;
        }
        for (const t of list) this.touches.set(t.id, { x: t.x, y: t.y, sx: t.x, sy: t.y });
        this.maxTouches = Math.max(this.maxTouches, this.touches.size);
        return out;
    }
    move(list, now) {
        const out = [];
        for (const t of list) {
            const old = this.touches.get(t.id);
            if (!old) continue;
            if (Math.hypot(t.x - old.sx, t.y - old.sy) > TAP_MOVE) {
                if (!this.moved && this.touches.size === 1 && now - this.startTime >= HOLD_MS && t.id === this.primary) {
                    this.dragging = true;
                    out.push({ type: "down", button: 0 });
                }
                this.moved = true;
            }
            if (t.id === this.primary && this.touches.size === 1 && this.moved) {
                const dx = t.x - old.x;
                const dy = t.y - old.y;
                if (dx || dy) out.push({ type: "move", dx, dy });
            }
            old.x = t.x;
            old.y = t.y;
        }
        return out;
    }
    end(ids, now) {
        const out = [];
        for (const id of ids) this.touches.delete(id);
        if (this.touches.size > 0) {
            if (!this.touches.has(this.primary)) this.primary = this.touches.keys().next().value;
            return out;
        }
        if (this.dragging) {
            this.dragging = false;
            out.push({ type: "up", button: 0 });
        } else if (!this.moved && now - this.startTime <= TAP_MS) {
            const button = this.maxTouches >= 2 ? 2 : 0;
            out.push({ type: "down", button });
            this.pending.push({ at: now + CLICK_MS, action: { type: "up", button } });
        }
        this.primary = null;
        return out;
    }
    cancel() {
        const out = [];
        if (this.dragging) out.push({ type: "up", button: 0 });
        for (const p of this.pending) out.push(p.action);
        this.reset();
        return out;
    }
    tick(now) {
        const out = [];
        this.pending = this.pending.filter((p) => {
            if (now < p.at) return true;
            out.push(p.action);
            return false;
        });
        return out;
    }
}

/** Rows for the Mouse settings page: [{ id, label, values, def }] for this core / device */
export function mouseMenuRows(support, isTouch) {
    if (!support) return [];
    const rows = [
        { id: "mouse-pad", label: "Gamepad as mouse", values: PAD_SOURCES, def: MOUSE_DEFAULTS["mouse-pad"],
            info: "Player 1's stick or D-pad moves the mouse pointer. While it's on, that stick or D-pad and the click buttons don't reach the game." },
        { id: "mouse-pad-speed", label: "Gamepad mouse speed", values: SPEEDS, def: MOUSE_DEFAULTS["mouse-pad-speed"] },
        { id: "mouse-pad-left", label: "Left click button", values: CLICK_BUTTONS, def: MOUSE_DEFAULTS["mouse-pad-left"] },
        { id: "mouse-pad-right", label: "Right click button", values: CLICK_BUTTONS, def: MOUSE_DEFAULTS["mouse-pad-right"] },
        { id: "mouse-pad-toggle", label: "Gamepad mouse on/off button", values: TOGGLE_BUTTONS, def: MOUSE_DEFAULTS["mouse-pad-toggle"],
            info: "Press it to swap between joystick and mouse without opening the menu." }
    ];
    if (isTouch) {
        rows.push({ id: "mouse-touch", label: "Touch screen mouse", values: { trackpad: "Trackpad", off: "Off" }, def: MOUSE_DEFAULTS["mouse-touch"],
            info: "Drag on the game to move the pointer, tap to click, tap with two fingers to right click, press and hold then drag to drag." });
        rows.push({ id: "mouse-touch-speed", label: "Trackpad speed", values: SPEEDS, def: MOUSE_DEFAULTS["mouse-touch-speed"] });
    }
    return rows;
}
