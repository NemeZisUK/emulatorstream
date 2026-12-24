// Auto disc switching: manifest "autoSwap" rules fire when the game reads a given byte range of a streamed file.
// The swap itself runs outside the read (the core is mid-frame there), after the rule's delay.

const DEFAULT_DELAY_MS = 1000;
const DEFAULT_COOLDOWN_MS = 5000;

/**
 * Check manifest autoSwap rules. Returns { rules, errors }; bad rules are dropped, not fatal.
 * files = manifest files[], discCount = discs[].length
 */
function parseAutoSwap(list, files, discCount) {
    const rules = [];
    const errors = [];
    if (list === undefined) return { rules, errors };
    if (!Array.isArray(list)) return { rules, errors: ["autoSwap must be an array"] };
    const sizes = new Map(files.map((f) => [f.path, f.size]));
    list.forEach((r, i) => {
        const bad = (why) => errors.push("autoSwap[" + i + "]: " + why);
        if (!r || typeof r !== "object") return bad("not an object");
        if (!Number.isInteger(r.to) || r.to < 0 || r.to >= discCount) return bad("to must be a disc index (0-" + (discCount - 1) + ")");
        if (r.from !== undefined && (!Number.isInteger(r.from) || r.from < 0 || r.from >= discCount || r.from === r.to)) return bad("from must be another disc index");
        if (typeof r.file !== "string" || !sizes.has(r.file)) return bad("file must be listed in files[]");
        if (!Number.isInteger(r.offset) || r.offset < 0) return bad("offset must be a whole number >= 0");
        const length = r.length === undefined ? 1 : r.length;
        if (!Number.isInteger(length) || length < 1) return bad("length must be a whole number >= 1");
        if (r.offset + length > sizes.get(r.file)) return bad("range is past the end of " + r.file);
        const delayMs = r.delayMs === undefined ? DEFAULT_DELAY_MS : r.delayMs;
        if (typeof delayMs !== "number" || delayMs < 0 || delayMs > 60000) return bad("delayMs must be 0-60000");
        rules.push({ index: i, from: r.from, to: r.to, file: r.file, start: r.offset, end: r.offset + length, delayMs, label: typeof r.label === "string" ? r.label : null });
    });
    return { rules, errors };
}

class EJS_DiscSwapper {
    /**
     * rules from parseAutoSwap. host = { getCurrent(), insert(index, rule), schedule(fn, ms) (default setTimeout), now() }
     */
    constructor(rules, host) {
        this.rules = rules;
        this.host = host;
        this.enabled = true;
        this.pending = null;
        this.lastFired = new Map();
        this.cooldownMs = DEFAULT_COOLDOWN_MS;
        this.byFile = new Map();
        for (const r of rules) {
            if (!this.byFile.has(r.file)) this.byFile.set(r.file, []);
            this.byFile.get(r.file).push(r);
        }
        this.fired = [];
    }

    // Read observer for one file; null when no rule watches it
    watcher(path) {
        const list = this.byFile.get(path);
        if (!list) return null;
        return (pos, n) => {
            if (!this.enabled || this.pending) return;
            const end = pos + n;
            for (const r of list) {
                if (pos < r.end && end > r.start) {
                    this.trigger(r);
                    return;
                }
            }
        };
    }

    trigger(r) {
        const now = this.host.now ? this.host.now() : Date.now();
        const last = this.lastFired.get(r.index);
        if (last !== undefined && now - last < this.cooldownMs) return;
        const cur = this.host.getCurrent();
        if (cur === r.to || (r.from !== undefined && cur !== r.from)) return;
        this.lastFired.set(r.index, now);
        const schedule = this.host.schedule || ((fn, ms) => setTimeout(fn, ms));
        this.pending = r;
        schedule(() => {
            this.pending = null;
            if (!this.enabled) return;
            const c = this.host.getCurrent();
            if (c === r.to || (r.from !== undefined && c !== r.from)) return;
            this.fired.push({ rule: r.index, from: c, to: r.to, at: now });
            this.host.insert(r.to, r);
        }, r.delayMs);
    }
}

// One cylinder of a double-density floppy image (2 sides x 11 sectors x 512 bytes)
const CHECK_BYTES = 11264;
const IDLE_MS = 1000;

/**
 * Generic "insert disk N" detector for floppy sets. At a disk prompt the game waits, then checks the disk in
 * the drive by reading only its first cylinder and stops again. Once the game has read past the first
 * cylinder at least once (so it's past booting), such an isolated check means the disk is wrong: the next disk
 * of the set goes in. A wrong guess is corrected by the game's next check, which moves on to the disk after.
 * host = { getCurrent(), count(), insert(index, info), schedule(fn, ms) (default setTimeout), now() }
 */
class EJS_DiskPromptDetector {
    constructor(host, opts = {}) {
        this.host = host;
        this.checkBytes = opts.checkBytes || CHECK_BYTES;
        this.idleMs = opts.idleMs || IDLE_MS;
        this.enabled = true;
        this.pastBoot = false;
        this.lastRead = null;
        this.burst = null;
        this.timerArmed = false;
        this.fired = [];
    }

    now() {
        return this.host.now ? this.host.now() : Date.now();
    }

    // Read observer for the file of disk `index`; reads of disks not in the drive are only used for pastBoot
    watcher(index) {
        return (pos, n) => {
            // By start position: buffered readers overrun the last sector of the cylinder a little
            const beyond = pos >= this.checkBytes;
            if (index !== this.host.getCurrent()) {
                if (beyond) this.pastBoot = true;
                return;
            }
            const t = this.now();
            if (!this.burst || t - this.lastRead >= this.idleMs) {
                this.burst = { quietBefore: this.lastRead === null || t - this.lastRead >= this.idleMs, pastBoot: this.pastBoot, onlyCheck: true, disk: index };
            }
            if (beyond) {
                this.burst.onlyCheck = false;
                this.pastBoot = true;
            }
            this.lastRead = t;
            this.arm(this.idleMs);
        };
    }

    arm(ms) {
        if (this.timerArmed) return;
        this.timerArmed = true;
        const schedule = this.host.schedule || ((fn, d) => setTimeout(fn, d));
        schedule(() => {
            this.timerArmed = false;
            const left = this.idleMs - (this.now() - this.lastRead);
            if (left > 0) return this.arm(left);
            this.burstEnded();
        }, ms);
    }

    burstEnded() {
        const b = this.burst;
        this.burst = null;
        if (!b || !this.enabled || !b.onlyCheck || !b.quietBefore || !b.pastBoot) return;
        const cur = this.host.getCurrent();
        const count = this.host.count();
        if (cur !== b.disk || count < 2) return;
        const to = (cur + 1) % count;
        this.fired.push({ from: cur, to, at: this.now() });
        this.host.insert(to, { index: "detector" });
    }
}

export { parseAutoSwap, EJS_DiscSwapper, EJS_DiskPromptDetector, DEFAULT_DELAY_MS, DEFAULT_COOLDOWN_MS, CHECK_BYTES };
