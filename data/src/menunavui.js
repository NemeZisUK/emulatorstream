import { parseKeySpec, matchesKey, keySpecText, keyAction, padAction, PadMenuCombo, pickInDirection, trapIndex, FOCUSABLE, CLICKABLE_FIX } from "./menunav.js";
import { CONTROL_COUNT } from "./discmenu.js";

const REPEAT_DELAY = 400;
const REPEAT_EVERY = 130;
const NATIVE_CLICK = /^(BUTTON|SUMMARY)$/;
const TEXT_INPUT = /^(TEXTAREA|SELECT)$/;

const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest("[hidden]");

/**
 * Keyboard + gamepad navigation of the menu bar, settings, disks menu, context menu and popups.
 * Menu key (default F1) or Guide / Select+Start opens the menu bar (game paused), arrows/d-pad move,
 * Enter/A activates, Esc/B goes back, Start closes.
 */
export class EJS_MenuNav {
    constructor(fe) {
        this.fe = fe;
        this.ejs = fe.ejs;
        const cfg = this.ejs.config;
        this.menuKey = parseKeySpec(cfg.menuKey);
        this.padMenu = cfg.padMenu !== false;
        this.combo = new PadMenuCombo();
        this.navMode = false;
        this.source = null;
        this.pausedByMenu = false;
        this.repeat = null;
        this.axisHeld = {};
        this.openers = new WeakMap();
        this.lastTop = null;
        this.comboTimer = null;
    }
    menuKeyText() {
        return keySpecText(this.menuKey);
    }
    info() {
        return { open: this.navMode, source: this.source, menuKey: this.menuKey ? this.menuKeyText() : null, padMenu: this.padMenu };
    }

    // Open layers, top-most first: { el, kind, back() }
    layers() {
        const fe = this.fe;
        const out = [];
        const root = fe.elements.parent;
        const boxes = [...root.querySelectorAll(".ejs_popup_container_box")].filter(visible);
        for (let i = boxes.length - 1; i >= 0; i--) out.push({ el: boxes[i], kind: "dialog", modal: true, back: () => this.closeBox(boxes[i]) });
        const full = [...root.querySelectorAll(".ejs_popup_container:not(.ejs_popup_container_box)")].filter(visible);
        for (let i = full.length - 1; i >= 0; i--) out.push({ el: full[i], kind: "popup", modal: true, back: () => this.closePopupEl(full[i]) });
        if (fe.settingsMenuOpen && visible(fe.settingsMenu)) out.push({ el: fe.settingsMenu, kind: "settings", modal: true, back: () => this.settingsBack() });
        if (fe.disksMenuOpen && fe.disksMenu && visible(fe.disksMenu)) out.push({ el: fe.disksMenu, kind: "disks", back: () => { fe.closeDisksMenu(); this.focusEl(fe.diskButtonParts && fe.diskButtonParts[0]); } });
        const cm = fe.elements.contextmenu;
        if (cm && cm.style.display === "block" && visible(cm)) out.push({ el: cm, kind: "context", back: () => { cm.style.display = "none"; this.focusMenuButton(); } });
        if (this.navMode) out.push({ el: fe.elements.menu, kind: "menubar", back: () => this.close() });
        return out;
    }
    top() {
        return this.layers()[0] || null;
    }
    // Keys/pad go to the menus: nav mode, or a popup/settings menu the game input is blocked for anyway
    active() {
        if (this.navMode) return true;
        const t = this.top();
        return !!(t && t.modal);
    }
    blocksGameInput() {
        return this.navMode;
    }

    open(source) {
        if (!this.ejs.started && !this.fe.menuFailed) return false;
        if (this.navMode) return true;
        this.navMode = true;
        this.source = source || "api";
        this.releaseInputs();
        if (this.ejs.started && !this.ejs.paused && !this.ejs.isNetplay) {
            this.ejs.pause();
            this.pausedByMenu = true;
        }
        this.fe.elements.parent.classList.add("ejs_menu_nav_active");
        this.fe.menu.open(true);
        const first = this.focusables(this.fe.elements.menu)[0];
        this.focusEl(first);
        this.lastTop = this.fe.elements.menu;
        this.ejs.callEvent("menu", { open: true, source: this.source });
        return true;
    }
    close() {
        const fe = this.fe;
        const wasOpen = this.navMode;
        if (fe.closeSettingsMenu) fe.closeSettingsMenu();
        if (fe.closeDisksMenu) fe.closeDisksMenu();
        if (fe.elements.contextmenu) fe.elements.contextmenu.style.display = "none";
        this.navMode = false;
        this.stopRepeat();
        fe.elements.parent.classList.remove("ejs_menu_nav_active");
        fe.menu.close();
        if (this.pausedByMenu) {
            this.pausedByMenu = false;
            if (this.ejs.started && this.ejs.paused) this.ejs.play();
        }
        if (fe.elements.parent.contains(document.activeElement) || document.activeElement === document.body) fe.elements.parent.focus();
        if (wasOpen) this.ejs.callEvent("menu", { open: false, source: this.source });
        this.source = null;
        return true;
    }
    toggle(source) {
        return this.navMode ? this.close() : this.open(source);
    }
    releaseInputs() {
        try {
            this.ejs.stopAllAutofire();
            const gm = this.ejs.gameManager;
            if (!gm || this.ejs.isNetplay) return;
            for (let i = 0; i < 4; i++) for (let j = 0; j < CONTROL_COUNT; j++) gm.simulateInput(i, j, 0);
        } catch (e) {}
    }

    focusables(layer) {
        if (!layer) return [];
        this.fixClickables(layer);
        return [...layer.querySelectorAll(FOCUSABLE)].filter((el) => visible(el) && !el.closest(".ejs_sr_only") && getComputedStyle(el).visibility !== "hidden");
    }
    focusEl(el) {
        if (!el) return false;
        try {
            el.focus({ preventScroll: false, focusVisible: true });
        } catch (e) {
            el.focus();
        }
        if (el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "nearest" });
        return document.activeElement === el;
    }
    focusMenuButton() {
        if (!this.navMode) return this.fe.elements.parent.focus();
        this.focusEl(this.focusables(this.fe.elements.menu)[0]);
    }
    // Focus the first sensible control of a newly shown layer and remember what opened it
    enterLayer(layer) {
        if (!layer || layer.el === this.lastTop) return;
        const opener = document.activeElement;
        if (opener && opener !== this.fe.elements.parent && !layer.el.contains(opener)) this.openers.set(layer.el, opener);
        this.lastTop = layer.el;
        this.focusEl(this.bestIn(this.focusables(layer.el)));
    }
    // Selected option, else the first real control (not Back, search or close)
    bestIn(list) {
        return list.find((e) => e.classList.contains("ejs_option_row_selected") || e.classList.contains("ejs_state_card_selected")) ||
            list.find((e) => !e.classList.contains("ejs_back_button") && !e.classList.contains("ejs_settings_search") && !e.classList.contains("ejs_cheat_close")) || list[0];
    }
    restoreFocus(layerEl) {
        const opener = this.openers.get(layerEl);
        this.lastTop = null;
        const t = this.top();
        if (opener && visible(opener)) this.focusEl(opener);
        else if (t) this.enterLayer(t);
        else this.fe.elements.parent.focus();
        if (t) this.lastTop = t.el;
    }
    // After a click or Back the layers may change: move focus into the new top layer
    syncFocus() {
        setTimeout(() => {
            const t = this.top();
            if (!t) {
                this.lastTop = null;
                return;
            }
            if (t.el !== this.lastTop) {
                if (!t.el.contains(document.activeElement)) this.enterLayer(t);
                else this.lastTop = t.el;
            } else if (!t.el.contains(document.activeElement) || !visible(document.activeElement)) {
                const list = this.focusables(t.el);
                if (list.length) this.focusEl(this.bestIn(list));
            }
        }, 30);
    }

    closeBox(box) {
        const btn = box.querySelector(".ejs_cheat_close, [data-ejs-close]");
        if (btn && visible(btn)) btn.click();
        else {
            box.remove();
            const cp = this.fe.currentPopup;
            if (Array.isArray(cp) ? cp[0] === box : cp === box) this.fe.currentPopup = null;
        }
        this.restoreFocus(box);
    }
    closePopupEl(el) {
        const btn = [...el.querySelectorAll("[data-ejs-close]")].find(visible);
        if (btn) btn.click();
        else if (this.fe.currentPopup === el) this.fe.closePopup();
        else return;
        this.restoreFocus(el);
    }
    settingsBack() {
        const fe = this.fe;
        const pages = [...fe.settingsMenu.querySelectorAll(".ejs_parent_option_div")].filter(visible);
        const back = pages.length ? pages[pages.length - 1].querySelector(".ejs_back_button") : null;
        if (back && visible(back)) {
            const title = back.innerText;
            back.click();
            setTimeout(() => {
                const list = this.focusables(fe.settingsMenu);
                const row = list.find((e) => e.classList.contains("ejs_settings_main_bar") && e.innerText.split("\n")[0].trim() === title.trim());
                this.focusEl(row || list[0]);
            }, 30);
            return;
        }
        const btn = fe.elements.bottomBar && fe.elements.bottomBar.settings && fe.elements.bottomBar.settings[0];
        const button = Array.isArray(btn) ? btn[0] : btn;
        fe.closeSettingsMenu();
        this.lastTop = null;
        if (this.navMode) this.focusEl(button);
        else fe.elements.parent.focus();
    }

    move(dir) {
        const t = this.top();
        if (!t) return false;
        const list = this.focusables(t.el);
        if (!list.length) return false;
        const cur = document.activeElement;
        const idx = list.indexOf(cur);
        if (idx < 0) return this.focusEl(list[0]);
        if (dir === "first") return this.focusEl(list[0]);
        if (dir === "last") return this.focusEl(list[list.length - 1]);
        const rects = list.map((e) => (e === cur ? null : e.getBoundingClientRect()));
        let next = pickInDirection(cur.getBoundingClientRect(), rects, dir);
        if (next < 0 && (dir === "down" || dir === "right")) next = idx + 1 < list.length ? idx + 1 : -1;
        if (next < 0 && (dir === "up" || dir === "left")) next = idx > 0 ? idx - 1 : -1;
        if (next < 0) return false;
        return this.focusEl(list[next]);
    }
    activate(fromPad) {
        const el = document.activeElement;
        const t = this.top();
        if (!el || !t || !t.el.contains(el)) {
            if (t) this.enterLayer(t);
            return true;
        }
        if (el.tagName === "SELECT") {
            if (!fromPad) return false;
            const n = el.options.length;
            if (n) {
                el.selectedIndex = (el.selectedIndex + 1) % n;
                el.dispatchEvent(new Event("change", { bubbles: true }));
            }
        } else if (el.tagName === "INPUT" && /^(text|search|number|password|email|url)$/.test(el.type)) {
            if (!fromPad) return false;
            el.focus();
        } else if (!fromPad && (NATIVE_CLICK.test(el.tagName) || (el.tagName === "A" && el.hasAttribute("href")) || (el.tagName === "INPUT"))) {
            // The browser clicks native controls itself
            this.syncFocus();
            return false;
        } else {
            el.click();
        }
        this.syncFocus();
        return true;
    }
    back() {
        const t = this.top();
        if (!t) return false;
        t.back();
        this.syncFocus();
        return true;
    }
    trapTab(back) {
        const t = this.top();
        if (!t || !t.modal) return false;
        const list = this.focusables(t.el);
        if (!list.length) return false;
        const i = trapIndex(list.indexOf(document.activeElement), list.length, back);
        return this.focusEl(list[i]);
    }

    /** Keydown from the player root; true = used (default action + game input stopped) */
    handleKey(e) {
        if (this.menuKey && matchesKey(e, this.menuKey)) {
            if (e.repeat) return true;
            if (this.navMode) this.close();
            else if (this.active()) {
                const t = this.top();
                if (t) t.back();
                this.syncFocus();
            } else this.open("keyboard");
            return true;
        }
        if (!this.active()) return false;
        const target = e.target;
        const typing = target && (TEXT_INPUT.test(target.tagName) || (target.tagName === "INPUT" && !/^(button|checkbox|radio|range|submit|reset)$/.test(target.type)));
        if (e.key === "Tab") return this.trapTab(e.shiftKey);
        const action = keyAction(e.key);
        if (!action) return false;
        if (typing && action !== "back") return false;
        if (typing && e.key === "Backspace") return false;
        // Esc in a box with text clears the text first
        if (typing && target.value) return false;
        // Sliders: up/down change the value, left/right move on
        if (target && target.tagName === "INPUT" && target.type === "range" && (action === "up" || action === "down")) return false;
        if (action === "back") return this.back();
        if (action === "activate") return this.activate(false);
        return this.move(action) || true;
    }

    /** Gamepad event (any pad, assigned or not); true = used, the game doesn't get it */
    handlePad(e) {
        if (this.padMenu && (e.type === "buttondown" || e.type === "buttonup")) {
            const fired = this.combo.feed(e.type, e.label, Date.now());
            if (this.combo.holding() && !this.comboTimer) this.startComboTimer();
            if (fired) {
                this.toggle("gamepad");
                return true;
            }
        }
        if (!this.active()) return false;
        if (e.type === "buttondown" && this.fe.popupGamepadButton && this.fe.popupGamepadButton(e.label)) return true;
        if (e.type === "buttonup") {
            if (this.repeat && this.repeat.label === e.label) this.stopRepeat();
            return true;
        }
        let label = e.label;
        if (e.type === "axischanged") {
            const prev = this.axisHeld[e.axis] || null;
            this.axisHeld[e.axis] = label || null;
            if (!label) {
                if (this.repeat && this.repeat.label === prev) this.stopRepeat();
                return true;
            }
            if (label === prev) return true;
        }
        const action = padAction(label);
        if (!action) return true;
        if (action === "close") {
            if (this.navMode) this.close();
            else this.back();
            return true;
        }
        if (action === "back") return this.back() || true;
        if (action === "activate") return this.activate(true);
        this.move(action);
        this.startRepeat(label, action);
        return true;
    }
    startRepeat(label, action) {
        this.stopRepeat();
        const r = { label, timer: null };
        r.timer = setTimeout(function tick() {
            this.move(action);
            r.timer = setTimeout(tick.bind(this), REPEAT_EVERY);
        }.bind(this), REPEAT_DELAY);
        this.repeat = r;
    }
    stopRepeat() {
        if (this.repeat) clearTimeout(this.repeat.timer);
        this.repeat = null;
    }
    startComboTimer() {
        const tick = () => {
            if (!this.combo.holding()) {
                this.comboTimer = null;
                return;
            }
            if (this.combo.poll(Date.now())) {
                this.comboTimer = null;
                this.toggle("gamepad");
                return;
            }
            this.comboTimer = setTimeout(tick, 50);
        };
        this.comboTimer = setTimeout(tick, 50);
    }

    // Clickable <div>/<a> elements: reachable by Tab and announced as buttons; dialogs labelled
    fixClickables(root) {
        for (const el of root.querySelectorAll(CLICKABLE_FIX)) {
            if (el.dataset.ejsNav) continue;
            el.dataset.ejsNav = "1";
            if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
            if (!el.hasAttribute("role")) el.setAttribute("role", "button");
        }
        for (const box of root.querySelectorAll(".ejs_popup_container[role=dialog]:not([aria-labelledby]):not([aria-label])")) {
            const h = box.querySelector("h2, h4");
            if (h && h.innerText.trim()) {
                if (!h.id) h.id = "ejs_dlg_" + Math.random().toString(36).slice(2, 9);
                box.setAttribute("aria-labelledby", h.id);
            }
        }
    }
    // Enter / Space on a role=button element that isn't a native button
    clickableKey(e) {
        const el = e.target;
        if (!el || !el.dataset || !el.dataset.ejsNav) return false;
        if (NATIVE_CLICK.test(el.tagName) || (el.tagName === "A" && el.hasAttribute("href"))) return false;
        if (e.key !== "Enter" && e.key !== " ") return false;
        el.click();
        this.syncFocus();
        return true;
    }
}
