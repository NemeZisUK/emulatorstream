/**
 * Streaming status shown while a streamed game runs: a corner network badge, a "Paused N s waiting for data" notice
 * after a long wait, and the lines of the Stream info panel. The core blocks the page during a cache miss, so the
 * badge can't redraw then; its spinner is a CSS animation that keeps turning while the page is blocked.
 */

// A wait (or several back to back) this long turns the badge amber for AMBER_HOLD_MS; shorter is about a CD seek
export const AMBER_MS = 500;
export const AMBER_HOLD_MS = 20000;
// Default threshold of the "Paused" notice, and the shortest gap between two notices
export const PAUSE_NOTICE_MS = 1000;
export const PAUSE_NOTICE_GAP_MS = 10000;
// Waits less than this apart count as one pause
export const STALL_JOIN_MS = 300;
export const TICK_MS = 1000;

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// EJS_streamPauseNotice: false/0 = off, a number = threshold in ms (100 at least), else the default
export function pauseNoticeMs(value) {
    if (value === false || value === 0 || value === "0" || value === "off") return 0;
    const n = Number(value);
    if (value !== undefined && value !== null && value !== true && Number.isFinite(n) && n > 0) return Math.max(100, n);
    return PAUSE_NOTICE_MS;
}

/**
 * Badge look: mode = auto|on|off, slowLink = link check found the link too slow, amber = a long wait lately,
 * error = sticky stream error, streaming = the game has streamed files.
 * Returns { visible, level: "ok"|"wait"|"slow"|"error", spin }: "slow" = the link, "wait" = a recent long wait only.
 */
export function badgeState({ mode, slowLink, amber, error, streaming, active }) {
    const level = error ? "error" : slowLink ? "slow" : amber ? "wait" : "ok";
    let visible = false;
    if (streaming && mode === "on") visible = true;
    if (streaming && mode === "auto") visible = level !== "ok";
    if (mode === "off") visible = false;
    // Spins whenever a wait is likely, so it's already moving when the page blocks
    const spin = visible && level !== "error" && (level === "slow" || !!active);
    return { visible, level, spin };
}

export function formatMbit(mbit) {
    if (!(mbit > 0)) return "0 Mbit/s";
    return (mbit >= 100 ? Math.round(mbit) : mbit.toFixed(1)) + " Mbit/s";
}

export function formatSize(bytes) {
    if (!(bytes > 0)) return "0 B";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return (bytes / 1024).toFixed(0) + " KB";
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
    return (bytes / 1073741824).toFixed(2) + " GB";
}

export function formatMs(ms) {
    ms = Math.round(ms || 0);
    return ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : ms + " ms";
}

// Loading text suffix for streamed start-up data: " 45% (12.3 MB of 27.1 MB)", just the percent when small
export function loadingSuffix(loaded, total) {
    const pct = Math.min(100, Math.floor((loaded / (total || 1)) * 100));
    if (!(total >= 1048576)) return " " + pct + "%";
    return " " + pct + "% (" + formatSize(loaded) + " / " + formatSize(total) + ")";
}

/**
 * Joins waits that come back to back into one pause and decides when it's reported.
 * add(ms, at) records a wait that ended at `at`; flush(at) closes the pause once nothing came for STALL_JOIN_MS
 * and returns { ms, amber, notice } (notice = show the "Paused" message) or null while one is still open.
 */
export class EJS_StallTracker {
    constructor(noticeMs = PAUSE_NOTICE_MS) {
        this.noticeMs = noticeMs;
        this.pending = 0;
        this.lastAt = -Infinity;
        this.lastNotice = -Infinity;
        this.amberUntil = -Infinity;
        this.pauses = 0;
        this.longest = 0;
        this.lastAmberMs = 0;
    }
    add(ms, at = now()) {
        this.pending += ms;
        this.lastAt = at;
    }
    open() {
        return this.pending > 0;
    }
    flush(at = now()) {
        if (!this.pending || at - this.lastAt < STALL_JOIN_MS) return null;
        const ms = this.pending;
        this.pending = 0;
        const amber = ms >= AMBER_MS;
        if (amber) {
            this.amberUntil = at + AMBER_HOLD_MS;
            this.lastAmberMs = ms;
        }
        let notice = false;
        if (this.noticeMs > 0 && ms >= this.noticeMs) {
            this.pauses++;
            if (at - this.lastNotice >= PAUSE_NOTICE_GAP_MS) {
                notice = true;
                this.lastNotice = at;
            }
        }
        if (ms > this.longest) this.longest = ms;
        return { ms, amber, notice };
    }
    amber(at = now()) {
        return at < this.amberUntil;
    }
}

/**
 * Lines of the Stream info panel: [[label, value], …] from streamStats(), streamDecisions() and the live rate.
 * Labels are English; the caller localizes them.
 */
export function streamInfoLines(stats, decisions = [], live = {}) {
    const lines = [];
    const st = stats || {};
    const files = st.files || [];
    const link = st.link;
    const mode = st.settings ? st.settings.mode : null;
    if (mode) lines.push(["Streaming mode", mode === "auto" ? "Auto" : mode === "stream" ? "Stream when possible" : "Load whole into memory"]);
    if (!files.length) {
        lines.push(["Status", "Not streaming"]);
    } else {
        const err = files.find((f) => f.error);
        lines.push(["Status", err ? "Error (" + err.error + ")" : live.active ? "Reading" : "Idle"]);
        if (live.mbit !== undefined) lines.push(["Now", formatMbit(live.mbit)]);
        const mbit = link && link.mbit > 0 ? link.mbit : Math.max(0, ...files.map((f) => f.mbit || 0));
        lines.push(["Link speed", mbit > 0 ? formatMbit(mbit) + (link && link.slow ? " (slow, longer read-ahead)" : "") : "not measured yet"]);
        if (link && link.needMbit) lines.push(["This system wants", formatMbit(link.needMbit)]);
        const rtt = Math.max(0, ...files.map((f) => f.rttMs || 0));
        if (rtt > 0) lines.push(["Latency", formatMs(rtt)]);
        const total = files.reduce((n, f) => n + (f.size || 0), 0);
        lines.push(["Fetched", formatSize(st.fetchedBytes) + " / " + formatSize(total)]);
        lines.push(["Waiting for data", formatMs(st.syncMs) + " total, longest " + formatMs(st.syncMaxMs)]);
        if (live.pauses) lines.push(["Pauses over notice limit", String(live.pauses)]);
    }
    if (st.cache) {
        const c = st.cache;
        const asked = c.hits + c.misses;
        lines.push(["Block cache", formatSize(c.bytes) + " / " + formatSize(c.limit) + (asked ? ", " + Math.round((c.hits / asked) * 100) + "% hits" : "")]);
    }
    if (st.budget && st.budget.bytes) lines.push(["Memory limit", formatSize(st.budget.bytes) + (st.budget.reason ? " (" + st.budget.reason + ")" : "")]);
    if (st.preload) {
        const p = st.preload;
        lines.push(["Preload", p.state + (p.total ? ", " + formatSize(p.bytes) + " / " + formatSize(p.total) : "")]);
    }
    const seen = new Set();
    for (const d of decisions) {
        if (d.member || seen.has(d.path)) continue;
        seen.add(d.path);
        const name = String(d.path).split("/").pop();
        const how = d.mode === "stream" ? "streamed" : d.mode === "ondemand" ? "on demand" : d.mode === "members" ? "zip members" : d.mode;
        lines.push([name, how + (d.fallback ? " (" + d.fallback + ")" : "")]);
        if (seen.size >= 12) break;
    }
    return lines;
}

/**
 * Live view for one emulator: badge, pause notices, live rate. emu = EmulatorJS instance.
 */
export class EJS_StreamStatus {
    constructor(emu) {
        this.emu = emu;
        this.stall = new EJS_StallTracker(pauseNoticeMs(emu.config.streamPauseNotice));
        this.mode = emu.streamSettings().badge;
        this.error = false;
        this.mbit = 0;
        this.active = false;
        this.lastBytes = 0;
        this.lastAt = now();
        this.timer = null;
        this.flushTimer = null;
        this.el = null;
    }

    start() {
        const files = this.emu.streamFiles || [];
        if (!files.length) return;
        for (const sf of files) sf.onStall = (ms) => this.onStall(ms);
        this.makeBadge();
        this.timer = setInterval(() => this.tick(), TICK_MS);
        this.tick();
    }

    stop() {
        clearInterval(this.timer);
        clearTimeout(this.flushTimer);
        this.timer = this.flushTimer = null;
        for (const sf of this.emu.streamFiles || []) sf.onStall = null;
        if (this.el) this.el.remove();
        this.el = null;
    }

    setMode(mode) {
        this.mode = mode;
        this.render();
    }

    setError() {
        this.error = true;
        this.render();
    }

    // Runs inside the blocked read; only records it, the timer reports once the page runs again
    onStall(ms) {
        this.stall.add(ms);
        clearTimeout(this.flushTimer);
        this.flushTimer = setTimeout(() => this.flushStall(), STALL_JOIN_MS);
    }

    flushStall() {
        this.flushTimer = null;
        const r = this.stall.flush();
        if (!r) {
            if (this.stall.open()) this.flushTimer = setTimeout(() => this.flushStall(), STALL_JOIN_MS);
            return;
        }
        if (r.notice) {
            const f = this.emu.frontend;
            f.displayMessage(f.localization("Paused") + " " + formatMs(r.ms) + " " + f.localization("waiting for data"), 3000);
        }
        if (this.emu.debug && r.ms >= AMBER_MS) console.log("[EJS STREAM] Paused " + Math.round(r.ms) + " ms waiting for data");
        this.render();
    }

    isActive() {
        return (this.emu.streamFiles || []).some((sf) => (sf.inflight && sf.inflight.size > 0) || sf.aheadRunning > 0 || !!sf.preloading || !!sf.pending);
    }

    tick() {
        const files = this.emu.streamFiles || [];
        const t = now();
        const bytes = files.reduce((n, sf) => n + (sf.stats ? sf.stats.syncBytes + sf.stats.aheadBytes : 0), 0);
        const dt = t - this.lastAt;
        if (dt > 0) {
            const rate = ((bytes - this.lastBytes) * 8) / 1000 / dt;
            this.mbit = this.mbit ? this.mbit * 0.5 + rate * 0.5 : rate;
            if (rate === 0 && this.mbit < 0.05) this.mbit = 0;
        }
        this.lastBytes = bytes;
        this.lastAt = t;
        this.active = this.isActive();
        if (!this.error && files.some((sf) => sf.error)) this.error = true;
        this.render();
    }

    linkMbit() {
        const l = this.emu.streamLink;
        if (l && l.mbit > 0) return l.mbit;
        return Math.max(0, ...(this.emu.streamFiles || []).map((sf) => (sf.bytesPerMs * 8) / 1000 || 0));
    }

    state() {
        const l = this.emu.streamLink;
        return badgeState({ mode: this.mode, slowLink: !!(l && l.slow), amber: this.stall.amber(), error: this.error, streaming: !!(this.emu.streamFiles || []).length, active: this.active });
    }

    // Snapshot for the Stream info panel
    live() {
        return { mbit: this.mbit, active: this.active, pauses: this.stall.pauses, longestPause: this.stall.longest };
    }

    makeBadge() {
        if (this.el || typeof document === "undefined") return;
        const emu = this.emu;
        const el = emu.createElement("div");
        el.classList.add("ejs_stream_badge");
        el.setAttribute("role", "status");
        el.setAttribute("hidden", "");
        const spin = emu.createElement("span");
        spin.classList.add("ejs_stream_badge_spin");
        const text = emu.createElement("span");
        text.classList.add("ejs_stream_badge_text");
        el.appendChild(spin);
        el.appendChild(text);
        emu.addEventListener(el, "click", () => emu.frontend.showStreamInfo && emu.frontend.showStreamInfo());
        emu.frontend.elements.parent.appendChild(el);
        this.el = el;
        this.textEl = text;
    }

    render() {
        if (!this.el) return;
        const s = this.state();
        const f = this.emu.frontend;
        this.el.toggleAttribute("hidden", !s.visible);
        this.el.classList.toggle("ejs_stream_badge_slow", s.level === "slow" || s.level === "wait");
        this.el.classList.toggle("ejs_stream_badge_error", s.level === "error");
        this.el.classList.toggle("ejs_stream_badge_spinning", s.spin);
        // Keep clear of the touch pad's menu button in the same corner
        const vg = f.virtualGamepad;
        this.el.classList.toggle("ejs_stream_badge_touch", !!(vg && vg.style.display !== "none"));
        if (!s.visible) return;
        let text;
        if (s.level === "error") text = f.localization("Connection lost");
        else if (this.mbit > 0.05) text = "↓ " + formatMbit(this.mbit);
        else text = formatMbit(this.linkMbit());
        if (s.level === "slow") text += " · " + f.localization("slow");
        else if (s.level === "wait") text += " · " + f.localization("waited") + " " + formatMs(this.stall.lastAmberMs);
        this.textEl.innerText = text;
        const rtt = Math.max(0, ...(this.emu.streamFiles || []).map((sf) => sf.rttMs || 0));
        this.el.title = f.localization("Streaming") + ": " + formatMbit(this.linkMbit()) + (rtt ? ", " + formatMs(rtt) : "") + " (" + f.localization("click for details") + ")";
    }
}
