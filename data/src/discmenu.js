// Disc/disk swap menu: names, per-disc state, two-drive tracking and the menu shown under the Disks button
import { diskImageExtensions } from "./consts.js";

// Floppy images ("Disk"); everything else in a disc set is a CD/DVD/UMD ("Disc")
const FLOPPY_EXT = diskImageExtensions.filter((e) => !["img", "hdf", "hdi"].includes(e));

// Cores with more than one drive that the Disks menu can choose: option = core option that picks the drive
export const DRIVE_CORES = {
    px68k: { option: "px68k_disk_drive", drives: ["FDD0", "FDD1"], labels: ["Drive 0", "Drive 1"], fallback: "FDD1" }
};

export const NEXT_DISC_CONTROL = 30;
export const PREV_DISC_CONTROL = 31;
// Control slots per player (0-29 upstream, 30-31 disc controls)
export const CONTROL_COUNT = 32;

const SET_TAG = /^\((?:disc|disk|cd|side|dvd|umd)\b[^)]*\)$/i;
const NUMBER_OF = /^\((?:disc|disk|cd|dvd|umd)\s*([0-9]+|[a-z])(?:\s*of\s*\d+)?\)$/i;
const SIDE = /^\(side\s+([a-z0-9]+)\)$/i;

function baseName(path) {
    const name = String(path || "").split(/[\\/]/).pop();
    const dot = name.lastIndexOf(".");
    return dot > 0 && name.length - dot <= 5 ? name.slice(0, dot) : name;
}

function tagsOf(name) {
    return name.match(/\([^()]*\)|\[[^[\]]*\]/g) || [];
}

export function discWord(paths) {
    const ext = (p) => String(p || "").split(".").pop().toLowerCase();
    return paths.length && paths.every((p) => FLOPPY_EXT.includes(ext(p))) ? "Disk" : "Disc";
}

/**
 * Short name for each file of a set: "Disc 2 (NOD)" from "Command & Conquer (USA) (Disc 2) (NOD).chd" (tags every
 * file shares are dropped); names without a disc tag stay whole, minus folder and extension.
 */
export function shortDiscNames(paths, word = "Disc") {
    const names = paths.map(baseName);
    const tagLists = names.map(tagsOf);
    const shared = (t) => tagLists.every((l) => l.includes(t));
    return names.map((name, i) => {
        const tags = tagLists[i];
        const setTags = tags.filter((t) => SET_TAG.test(t));
        // "(Disk 1 of 4)(Disk A)": the letter is what the game asks for
        const setTag = setTags.find((t) => /^\((?:disc|disk)\s*[a-z]\)$/i.test(t)) || setTags[0];
        if (!setTag) return name;
        const n = setTag.match(NUMBER_OF);
        const side = setTag.match(SIDE);
        const head = n ? word + " " + n[1].toUpperCase() : side ? "Side " + side[1].toUpperCase() : setTag.slice(1, -1);
        const extra = tags.filter((t) => !setTags.includes(t) && !shared(t) && t[0] === "(");
        return [head, ...extra].join(" ");
    });
}

// Lines of an m3u: [{ path, label }] ("file.cue|My label" sets a label)
export function parseM3u(text) {
    return String(text || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
        const bar = l.indexOf("|");
        return bar < 0 ? { path: l, label: "" } : { path: l.slice(0, bar), label: l.slice(bar + 1).trim() };
    });
}

// np2kai .cmd file: one command line, program name first, then quoted or bare file names: [{ path, label }]
export function parseCmd(text) {
    const words = [];
    const re = /"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(String(text || "")))) words.push(m[1] !== undefined ? m[1] : m[2]);
    return words.slice(1).filter((w) => w && !w.startsWith("-")).map((w) => ({ path: w, label: "" }));
}

// Disk list of a playlist file by its extension (.m3u or .cmd)
export function parsePlaylist(name, text) {
    return /\.cmd$/i.test(String(name || "").split(/[?#]/)[0]) ? parseCmd(text) : parseM3u(text);
}
export const PLAYLIST_RE = /\.(m3u|cmd)$/i;

/**
 * One name per disc: manifest name > m3u label > short file name > "Disc N".
 * opts: { count, discs (manifest discs[]), m3u (parseM3u result), word }
 */
export function discLabels({ count, discs = [], m3u = [], word = null }) {
    const paths = [];
    for (let i = 0; i < count; i++) paths.push((discs[i] && discs[i].path) || (m3u[i] && m3u[i].path) || "");
    const w = word || discWord(paths.filter(Boolean));
    const known = paths.filter(Boolean);
    const short = known.length === count ? shortDiscNames(paths, w) : [];
    const out = [];
    for (let i = 0; i < count; i++) {
        const d = discs[i];
        if (d && typeof d.name === "string" && d.name.trim()) out.push(d.name.trim());
        else if (m3u[i] && m3u[i].label) out.push(m3u[i].label);
        else if (short[i]) out.push(short[i]);
        else out.push(w + " " + (i + 1));
    }
    // Two discs with the same name get their number added
    const seen = new Map();
    out.forEach((n) => seen.set(n, (seen.get(n) || 0) + 1));
    return out.map((n, i) => (seen.get(n) > 1 ? n + " (" + (i + 1) + ")" : n));
}

export function formatMB(bytes) {
    if (!(bytes > 0)) return "0 MB";
    const mb = bytes / 1048576;
    return (mb >= 100 ? Math.round(mb) : mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)) + " MB";
}

/**
 * Where a disc's data is: { state, text }. file = the EJS_LazyFile / EJS_StreamFile behind it, or null when the
 * disc was loaded whole (or isn't from a stream at all).
 */
export function discFileState(file, remote = true) {
    if (!file) return remote ? { state: "memory", text: "In memory" } : { state: "local", text: "" };
    if (file.error) return { state: "error", text: "Error" };
    if (typeof file.fetch === "function" && "bytes" in file) {
        if (file.bytes) return { state: "ready", text: "Ready" };
        if (file.pending) {
            const pct = file.length > 0 ? Math.min(99, Math.floor(100 * (file.pendingBytes || 0) / file.length)) : 0;
            return { state: "fetching", text: "Fetching " + pct + "%", pct };
        }
        return { state: "idle", text: "Not fetched yet" };
    }
    const st = file.stats || {};
    const read = (st.syncBytes || 0) + (st.aheadBytes || 0);
    if (file.preloadDone) return { state: "ready", text: "In memory" };
    return read > 0 ? { state: "streaming", text: "Streaming, " + formatMB(read) + " read" } : { state: "idle", text: "Streams when used" };
}

// Next/previous disc from the current one; from an empty drive "next" is the first disc
export function stepIndex(current, count, dir) {
    if (!(count > 0)) return -1;
    if (!(current >= 0 && current < count)) return dir < 0 ? count - 1 : 0;
    return (current + (dir < 0 ? -1 : 1) + count) % count;
}

/**
 * What is in each drive of a two-drive core. The core reports only the last disk it was given, so the menu keeps
 * its own record: at boot disk 1 is in drive 0 and disk 2 in drive 1.
 */
export class EJS_DriveTracker {
    constructor(spec, count) {
        this.spec = spec;
        this.contents = spec.drives.map((_, i) => (i < count ? i : null));
    }
    driveIndex(value) {
        const i = this.spec.drives.indexOf(value);
        return i < 0 ? this.spec.drives.indexOf(this.spec.fallback) : i;
    }
    inDrive(drive) {
        return this.contents[drive] === undefined ? null : this.contents[drive];
    }
    // Drives holding this disc (labels)
    drivesOf(index) {
        return this.contents.map((c, d) => (c === index ? this.spec.labels[d] : null)).filter(Boolean);
    }
    insert(drive, index) {
        if (drive >= 0 && drive < this.contents.length) this.contents[drive] = index;
    }
    eject(drive) {
        this.insert(drive, null);
    }
}

/**
 * The Disks popup: optional drive choice, one row per disc (name, where its data is, tick on the disc in the drive),
 * then "Remove disc". emu supplies the data; nothing here talks to the core directly.
 */
export class EJS_DiscMenu {
    constructor(emu, container) {
        this.emu = emu;
        this.container = container;
        this.timer = null;
        this.rows = [];
        this.driveButtons = [];
        this.root = emu.createElement("div");
        this.root.classList.add("ejs_disc_menu");
        container.appendChild(this.root);
        this.build();
    }
    t(text) {
        return this.emu.frontend.localization(text);
    }
    build() {
        const emu = this.emu;
        const root = this.root;
        root.innerHTML = "";
        this.rows = [];
        this.driveButtons = [];
        const info = emu.discInfo();
        if (info.drives) {
            const bar = emu.createElement("div");
            bar.classList.add("ejs_disc_drives");
            bar.setAttribute("role", "radiogroup");
            info.drives.labels.forEach((label, d) => {
                const b = emu.createElement("button");
                b.type = "button";
                b.classList.add("ejs_disc_drive", "ejs_button_style");
                b.setAttribute("role", "radio");
                b.innerText = this.t(label);
                emu.addEventListener(b, "click", () => {
                    emu.selectDrive(d);
                    this.refresh();
                });
                bar.appendChild(b);
                this.driveButtons.push(b);
            });
            root.appendChild(bar);
        }
        for (let i = 0; i < info.count; i++) {
            const b = emu.createElement("button");
            b.type = "button";
            b.classList.add("ejs_option_row", "ejs_button_style", "ejs_disc_row");
            const name = emu.createElement("span");
            name.classList.add("ejs_disc_name");
            const state = emu.createElement("span");
            state.classList.add("ejs_disc_state");
            b.appendChild(name);
            b.appendChild(state);
            emu.addEventListener(b, "click", () => {
                emu.insertDisc(i);
                this.refresh();
            });
            root.appendChild(b);
            this.rows.push({ button: b, name, state });
        }
        if (info.canRemove) {
            const b = emu.createElement("button");
            b.type = "button";
            b.classList.add("ejs_option_row", "ejs_button_style", "ejs_disc_row", "ejs_disc_remove");
            const name = emu.createElement("span");
            name.classList.add("ejs_disc_name");
            name.innerText = this.t("Remove " + info.word.toLowerCase());
            b.appendChild(name);
            emu.addEventListener(b, "click", () => {
                emu.removeDisc();
                this.refresh();
            });
            root.appendChild(b);
            this.removeRow = b;
        }
        this.refresh();
    }
    refresh() {
        const info = this.emu.discInfo();
        this.driveButtons.forEach((b, d) => {
            const on = info.drives && d === info.drives.selected;
            b.classList.toggle("ejs_disc_drive_selected", !!on);
            b.setAttribute("aria-checked", on ? "true" : "false");
        });
        this.rows.forEach((r, i) => {
            const d = info.discs[i];
            if (!d) return;
            r.name.innerText = d.label;
            const where = d.drives && d.drives.length ? d.drives.join(", ") : d.current ? this.t("In drive") : "";
            r.state.innerText = [where, this.t(d.state.text)].filter(Boolean).join(" · ");
            r.button.classList.toggle("ejs_option_row_selected", d.current);
            r.button.setAttribute("aria-pressed", d.current ? "true" : "false");
            r.button.dataset.state = d.state.state;
        });
        if (this.removeRow) this.removeRow.classList.toggle("ejs_option_row_selected", info.current === null);
        // Keep fetch percentages moving while a disk is being fetched
        const busy = info.discs.some((d) => d.state.state === "fetching");
        if (busy && !this.timer && this.root.isConnected) this.timer = setInterval(() => this.refresh(), 500);
        if ((!busy || !this.root.isConnected) && this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}
