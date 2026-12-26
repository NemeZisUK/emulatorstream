// Save state browser helpers: slot cards, times, sizes, keyboard moves. No DOM here.
import { SLOT_IDS, slotId } from "./statestore.js";

// Largest state file accepted from an upload (states of the biggest cores are a few tens of MB)
export const MAX_IMPORT_BYTES = 256 * 1024 * 1024;

/**
 * Whether the browser can be offered and why not.
 * ctx = { slots: bool (state store ready), ownSaves: bool (host syncs states itself), netplay: bool, setting: EJS_stateBrowser }
 */
export function browserAvailable(ctx = {}) {
    if (ctx.setting === false) return { show: false, reason: "off" };
    if (ctx.ownSaves) return { show: false, reason: "host" };
    if (ctx.netplay) return { show: false, reason: "netplay" };
    if (!ctx.slots) return { show: false, reason: "no-store" };
    return { show: true, reason: null };
}

export function slotLabel(slot) {
    return slot === "auto" ? "Auto" : "Slot " + slot;
}

/**
 * One card per slot, 1-9 then Auto.
 * list = listStates() result, opts = { current, hardcore, auto: show the Auto card (default true) }
 */
export function browserCards(list, opts = {}) {
    const byId = new Map();
    for (const s of list || []) {
        const id = slotId(s && s.slot);
        if (id && !byId.has(id)) byId.set(id, s);
    }
    const current = slotId(opts.current) || "1";
    const out = [];
    for (const id of SLOT_IDS) {
        const s = byId.get(id) || null;
        if (id === "auto" && opts.auto === false && !s) continue;
        out.push({
            slot: id,
            label: slotLabel(id),
            empty: !s,
            time: s ? s.time || 0 : 0,
            size: s ? s.size || 0 : 0,
            thumb: !!(s && s.thumb),
            current: id === current,
            canLoad: !!s && !opts.hardcore,
            canSave: id !== "auto",
            canDelete: !!s,
            canDownload: !!s,
            canImport: id !== "auto",
            canMakeCurrent: id !== "auto" && id !== current
        });
    }
    return out;
}

export function newestCard(cards) {
    let best = null;
    for (const c of cards) if (!c.empty && (!best || c.time > best.time)) best = c;
    return best;
}

// "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date
export function relativeTime(time, now = Date.now()) {
    if (!time) return "";
    const s = Math.round((now - time) / 1000);
    if (s < 45) return "just now";
    const m = Math.round(s / 60);
    if (m < 60) return m + " min ago";
    const h = Math.round(m / 60);
    if (h < 24) return h + " h ago";
    const d = Math.floor(h / 24);
    if (d === 1) return "yesterday";
    if (d < 7) return d + " days ago";
    const t = new Date(time);
    return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
}

export function fullDate(time) {
    if (!time) return "";
    try {
        return new Date(time).toLocaleString();
    } catch (e) {
        return new Date(time).toISOString();
    }
}

export function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
}

// Download name: "<game>-slot3.state" / "<game>-auto.state"
export function stateFileName(base, slot) {
    const clean = String(base || "game").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "game";
    return clean + "-" + (slot === "auto" ? "auto" : "slot" + slot) + ".state";
}

// Upload check → null when fine, else the message
export function importProblem(file) {
    if (!file) return "No file";
    const size = Number(file.size) || 0;
    if (size <= 0) return "The file is empty";
    if (size > MAX_IMPORT_BYTES) return "The file is too big for a save state";
    return null;
}

/**
 * Keyboard / pad move in a grid of `count` cards with `cols` per row → new index.
 * dir = "left" | "right" | "up" | "down" | "home" | "end"
 */
export function gridMove(index, dir, cols, count) {
    if (!(count > 0)) return -1;
    const c = Math.max(1, cols | 0);
    let i = Math.min(Math.max(index | 0, 0), count - 1);
    if (dir === "left") i = Math.max(0, i - 1);
    else if (dir === "right") i = Math.min(count - 1, i + 1);
    else if (dir === "up") i = i - c >= 0 ? i - c : i;
    else if (dir === "down") i = i + c < count ? i + c : (Math.floor(i / c) < Math.floor((count - 1) / c) ? count - 1 : i);
    else if (dir === "home") i = 0;
    else if (dir === "end") i = count - 1;
    return i;
}

const KEY_DIRS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end" };
const PAD_DIRS = { DPAD_LEFT: "left", DPAD_RIGHT: "right", DPAD_UP: "up", DPAD_DOWN: "down" };

// Keyboard key / gamepad button label → { move: dir } | { action: "activate"|"delete"|"close" } | null
export function navInput(input) {
    if (KEY_DIRS[input]) return { move: KEY_DIRS[input] };
    if (PAD_DIRS[input]) return { move: PAD_DIRS[input] };
    if (input === "Enter" || input === " " || input === "BUTTON_1") return { action: "activate" };
    if (input === "Delete" || input === "BUTTON_3") return { action: "delete" };
    if (input === "Escape" || input === "Backspace" || input === "BUTTON_2") return { action: "close" };
    return null;
}

// What Enter / A does on a card: load a full slot (unless hardcore), save into an empty one
export function activateAction(card) {
    if (!card) return null;
    if (card.canLoad) return "load";
    if (card.empty && card.canSave) return "save";
    return null;
}
