/**
 * Mouse for computer systems: gamepad-as-mouse and the touch trackpad. Both send mouse events to the game canvas,
 * where RetroArch reads them like a real mouse (movementX/Y and buttons).
 */
import {
    mouseSupport, readMouseSettings, padEventIsMouse, stickAxes, stickDelta, dpadDelta,
    DeltaAccumulator, TrackpadGestures, TOUCH_SPEED, MOUSE_SETTING_IDS
} from "./mousemode.js";

// Same test the player uses for the touch pad
export const touchDevice = (ejs) => ejs.touch === true || !!ejs.isMobile || !!ejs.hasTouchScreen;

const DPAD = ["DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"];
const DPAD_INDEX = { DPAD_UP: 12, DPAD_DOWN: 13, DPAD_LEFT: 14, DPAD_RIGHT: 15 };

export class EJS_MouseControl {
    constructor(ejs) {
        this.ejs = ejs;
        this.support = mouseSupport(ejs.coreName || ejs.getCore());
        this.cfg = readMouseSettings(() => undefined);
        this.padActive = false;
        this.held = new Set();
        this.padAcc = new DeltaAccumulator();
        this.touchAcc = new DeltaAccumulator();
        this.gestures = new TrackpadGestures();
        this.lastFrame = 0;
        this.raf = null;
        this.listeners = [];
        this.stats = { moves: 0, downs: 0, ups: 0 };
    }
    get canvas() {
        return this.ejs.frontend.canvas;
    }
    start() {
        if (!this.support) return;
        this.settingsChanged();
        this.attachTouch();
    }
    stop() {
        this.releaseAll();
        if (this.raf) cancelAnimationFrame(this.raf);
        this.raf = null;
        for (const l of this.listeners) this.ejs.removeEventListener(l);
        this.listeners = [];
    }
    settingsChanged() {
        const before = this.cfg;
        this.cfg = readMouseSettings((id) => {
            const v = this.ejs.getSettingValue(id);
            return v === null ? undefined : v;
        });
        if (this.cfg.padMouse !== before.padMouse || this.cfg.padToggle !== before.padToggle) {
            this.setPadActive(this.cfg.padMouse !== "off");
        }
        if (this.cfg.touch === "off") this.flushActions(this.gestures.cancel());
        this.loop();
    }
    info() {
        return {
            supported: !!this.support,
            system: this.support ? this.support.system : null,
            settings: { ...this.cfg },
            padActive: this.padActive,
            touch: this.touchEnabled(),
            held: [...this.held],
            stats: { ...this.stats }
        };
    }
    // Pad stays usable for menus: nothing is taken while a popup or the settings menu is open
    blocked() {
        const f = this.ejs.frontend;
        return !this.ejs.started || this.ejs.paused || (f.isSettingsMenuOpen && f.isSettingsMenuOpen()) || (f.isPopupOpen && f.isPopupOpen()) || (f.isRemapping && f.isRemapping());
    }
    playerOneIndex() {
        const sel = this.ejs.frontend.gamepadSelection;
        if (!sel || !sel[0] || !this.ejs.gamepad) return null;
        const pad = this.ejs.gamepad.gamepads.find((g) => g && this.ejs.getGamepadSelectionValue(g.index) === sel[0]);
        return pad ? pad.index : null;
    }
    /** True when the pad event was used for the mouse (the core must not see it) */
    handlePad(e) {
        if (!this.support || this.cfg.padMouse === "off" || this.blocked()) return false;
        if (e.gamepadIndex !== this.playerOneIndex()) return false;
        if (!padEventIsMouse(e, this.cfg, this.padActive)) return false;
        if (this.cfg.padToggle !== "none" && e.label === this.cfg.padToggle) {
            if (e.type === "buttondown") {
                this.setPadActive(!this.padActive);
                this.ejs.frontend.displayMessage(this.ejs.frontend.localization(this.padActive ? "Gamepad mouse on" : "Gamepad mouse off"), 1500);
            }
            return true;
        }
        if (e.type === "buttondown" || e.type === "buttonup") {
            const down = e.type === "buttondown";
            if (e.label === this.cfg.padLeft) this.button(0, down);
            if (e.label === this.cfg.padRight) this.button(2, down);
        }
        this.loop();
        return true;
    }
    setPadActive(on) {
        if (on === this.padActive) return;
        this.padActive = on;
        this.padAcc.reset();
        if (on) {
            this.releaseCoreInputs();
        } else {
            this.button(0, false);
            this.button(2, false);
        }
        this.loop();
    }
    // Let go of anything the core still sees held on the inputs the mouse now uses
    releaseCoreInputs() {
        const index = this.playerOneIndex();
        if (index === null || !this.ejs.gamepadEvent) return;
        const pad = this.ejs.gamepad.gamepads.find((g) => g && g.index === index);
        const axes = stickAxes(this.cfg.padMouse);
        const names = ["LEFT_STICK_X", "LEFT_STICK_Y", "RIGHT_STICK_X", "RIGHT_STICK_Y"];
        if (axes && pad) {
            for (const a of axes) {
                if (pad.axes[a]) this.ejs.gamepadEvent({ type: "axischanged", axis: names[a], value: 0, oldValue: pad.axes[a], index, label: null, gamepadIndex: index });
            }
        }
        const buttons = this.cfg.padMouse === "dpad" ? DPAD : [];
        for (const label of [...buttons, this.cfg.padLeft, this.cfg.padRight]) {
            if (label && label !== "none") this.ejs.gamepadEvent({ type: "buttonup", label, index: DPAD_INDEX[label], gamepadIndex: index });
        }
    }
    touchEnabled() {
        return !!this.support && touchDevice(this.ejs) && this.cfg.touch === "trackpad";
    }
    // Touches land on the canvas parent: on touch screens the canvas itself takes no pointer events
    attachTouch() {
        const area = this.ejs.frontend.game;
        if (!area) return;
        const isGameArea = (target) => target === area || target === this.canvas;
        const list = (touches) => Array.from(touches).map((t) => ({ id: t.identifier, x: t.clientX, y: t.clientY }));
        const onStart = (e) => {
            if (!this.touchEnabled() || this.blocked()) return;
            const mine = Array.from(e.changedTouches).filter((t) => isGameArea(t.target));
            if (!mine.length) return;
            e.preventDefault();
            this.flushActions(this.gestures.start(list(mine), performance.now()));
            this.loop();
        };
        const onMove = (e) => {
            if (!this.touchEnabled() || this.gestures.touches.size === 0) return;
            e.preventDefault();
            this.flushActions(this.gestures.move(list(e.changedTouches), performance.now()));
        };
        const onEnd = (e) => {
            if (this.gestures.touches.size === 0) return;
            const ids = Array.from(e.changedTouches).map((t) => t.identifier).filter((id) => this.gestures.touches.has(id));
            if (!ids.length) return;
            if (e.cancelable) e.preventDefault();
            if (e.type === "touchcancel") this.flushActions(this.gestures.cancel());
            else this.flushActions(this.gestures.end(ids, performance.now()));
            this.loop();
        };
        this.listeners.push(this.ejs.addEventListener(area, "touchstart", onStart));
        this.listeners.push(this.ejs.addEventListener(area, "touchmove", onMove));
        this.listeners.push(this.ejs.addEventListener(area, "touchend touchcancel", onEnd));
    }
    flushActions(actions) {
        const scale = (TOUCH_SPEED[this.cfg.touchSpeed] || TOUCH_SPEED.normal) * this.canvasScale();
        for (const a of actions) {
            if (a.type === "move") {
                const step = this.touchAcc.add(a.dx * scale, a.dy * scale);
                this.move(step.dx, step.dy);
            } else {
                this.button(a.button, a.type === "down");
            }
        }
    }
    // Canvas pixels per CSS pixel, so finger speed feels the same at any window size
    canvasScale() {
        const c = this.canvas;
        if (!c || !c.clientWidth || !c.width) return 1;
        return Math.max(0.5, Math.min(4, c.width / c.clientWidth));
    }
    move(dx, dy) {
        if (!dx && !dy) return;
        this.stats.moves++;
        // Cores that read the absolute position (DOSBox Pure's menus) follow this virtual pointer
        const c = this.canvas;
        if (c) {
            const w = c.clientWidth || 1, h = c.clientHeight || 1;
            const dpr = window.devicePixelRatio || 1;
            if (this.vx === undefined) {
                this.vx = w / 2;
                this.vy = h / 2;
            }
            this.vx = Math.max(0, Math.min(w - 1, this.vx + dx / dpr));
            this.vy = Math.max(0, Math.min(h - 1, this.vy + dy / dpr));
        }
        this.dispatch("mousemove", { movementX: dx, movementY: dy, button: 0 });
    }
    button(button, down) {
        if (down === this.held.has(button)) return;
        if (down) this.held.add(button);
        else this.held.delete(button);
        this.stats[down ? "downs" : "ups"]++;
        this.dispatch(down ? "mousedown" : "mouseup", { button, movementX: 0, movementY: 0 });
    }
    releaseAll() {
        for (const b of [...this.held]) this.button(b, false);
    }
    dispatch(type, init) {
        const c = this.canvas;
        if (!c) return;
        const rect = c.getBoundingClientRect();
        const x = this.vx === undefined ? rect.width / 2 : this.vx;
        const y = this.vy === undefined ? rect.height / 2 : this.vy;
        let buttons = 0;
        if (this.held.has(0)) buttons |= 1;
        if (this.held.has(2)) buttons |= 2;
        // Not bubbling: the menu bar and pointer-lock listeners above the canvas must not see these
        c.dispatchEvent(new MouseEvent(type, {
            bubbles: false, cancelable: true, view: window,
            clientX: rect.left + x, clientY: rect.top + y,
            buttons, ...init
        }));
    }
    loop() {
        if (this.raf) return;
        const frame = (now) => {
            this.raf = null;
            const dt = this.lastFrame ? Math.min(50, now - this.lastFrame) : 1000 / 60;
            this.lastFrame = now;
            this.flushActions(this.gestures.tick(now));
            const padOn = this.padActive && this.cfg.padMouse !== "off";
            if (padOn && !this.blocked()) this.padStep(dt);
            if (padOn || this.gestures.pending.length || this.gestures.touches.size) {
                this.raf = requestAnimationFrame(frame);
            } else {
                this.lastFrame = 0;
            }
        };
        this.raf = requestAnimationFrame(frame);
    }
    padStep(dt) {
        const index = this.playerOneIndex();
        if (index === null) return;
        const pad = this.ejs.gamepad.gamepads.find((g) => g && g.index === index);
        if (!pad) return;
        let d;
        if (this.cfg.padMouse === "dpad") {
            const b = (i) => !!(pad.buttons && pad.buttons[i] && pad.buttons[i].pressed);
            d = dpadDelta(b(12), b(13), b(14), b(15), this.cfg.padSpeed, dt);
        } else {
            const [ax, ay] = stickAxes(this.cfg.padMouse);
            d = stickDelta(pad.axes[ax], pad.axes[ay], this.cfg.padSpeed, dt);
        }
        const step = this.padAcc.add(d.dx, d.dy);
        this.move(step.dx, step.dy);
    }
}

export { MOUSE_SETTING_IDS };
