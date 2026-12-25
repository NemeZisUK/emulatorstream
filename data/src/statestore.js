// Save state slots kept in the save store (savestore.js), kind "state".
// Each slot is three files: slot-<id>.state, slot-<id>.<png|jpg|webp> (thumbnail, optional), slot-<id>.json (meta, written last).
// Slot ids: "1" … "9" and "auto" (state kept on exit when auto-save is on).

export const SLOT_IDS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "auto"];
const THUMB_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const EXT_TYPE = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

// "1".."9" / 1..9 / "auto" → slot id string, anything else → null
export function slotId(slot) {
    const s = String(slot == null ? "" : slot).trim().toLowerCase();
    return SLOT_IDS.includes(s) ? s : null;
}

function parseName(path) {
    const m = /^slot-(\d|auto)\.(state|json|png|jpg|webp)$/.exec(path);
    return m && slotId(m[1]) ? { slot: m[1], ext: m[2] } : null;
}

export class EJS_StateSlots {
    /**
     * store = a save store, scope = { game, account } (kind is set here),
     * info = { core, game } copied into each slot's meta
     */
    constructor(store, scope, info = {}) {
        if (!store) throw new Error("EJS_StateSlots needs a store");
        this.store = store;
        this.scope = { kind: "state", game: scope.game, account: scope.account || null };
        this.info = info;
        this.queue = Promise.resolve();
    }
    // One slot operation at a time, so a load never sees half a save
    run(fn) {
        const p = this.queue.then(fn, fn);
        this.queue = p.catch(() => {});
        return p;
    }
    check(slot) {
        const id = slotId(slot);
        if (!id) throw new Error("Bad save state slot: " + slot);
        return id;
    }
    /**
     * Stores a state; thumb = { data: bytes, type: "image/webp" | "image/jpeg" | "image/png", width, height } or null.
     * → the slot's meta
     */
    save(slot, state, thumb, time) {
        const id = this.check(slot);
        if (!state || !state.length) return Promise.reject(new Error("Empty save state"));
        const data = state.slice();
        const pic = thumb && thumb.data && thumb.data.length && THUMB_EXT[thumb.type] ? { data: thumb.data.slice(), type: thumb.type, width: thumb.width || 0, height: thumb.height || 0 } : null;
        return this.run(async () => {
            const mtime = time || Date.now();
            // State first: on page exit there may be little time left
            await this.store.put(this.scope, "slot-" + id + ".state", data, { mtime });
            const thumbName = pic ? "slot-" + id + "." + THUMB_EXT[pic.type] : null;
            if (pic) await this.store.put(this.scope, thumbName, pic.data, { mtime });
            const old = await this.files(id);
            for (const f of old) {
                if (f.ext !== "state" && f.ext !== "json" && f.path !== thumbName) await this.store.remove(this.scope, f.path);
            }
            const meta = {
                v: 1,
                slot: id,
                time: mtime,
                size: data.length,
                core: this.info.core || null,
                game: this.info.game || null,
                thumb: thumbName,
                thumbType: pic ? pic.type : null,
                width: pic ? pic.width : 0,
                height: pic ? pic.height : 0
            };
            await this.store.put(this.scope, "slot-" + id + ".json", new TextEncoder().encode(JSON.stringify(meta)), { mtime });
            return meta;
        });
    }
    async files(id) {
        const all = await this.store.list(this.scope);
        return all.map((f) => Object.assign({}, f, parseName(f.path))).filter((f) => f.slot === id);
    }
    // Every slot that holds a state, newest first: [{ slot, time, size, core, game, thumb, thumbType, width, height }]
    list() {
        return this.run(async () => {
            const all = await this.store.list(this.scope);
            const bySlot = new Map();
            for (const f of all) {
                const n = parseName(f.path);
                if (!n) continue;
                if (!bySlot.has(n.slot)) bySlot.set(n.slot, {});
                bySlot.get(n.slot)[n.ext] = f;
            }
            const out = [];
            for (const [slot, f] of bySlot) {
                if (!f.state) continue;
                let meta = null;
                if (f.json) {
                    try {
                        meta = JSON.parse(new TextDecoder().decode(await this.store.get(this.scope, f.json.path)));
                    } catch (e) {
                        meta = null;
                    }
                }
                const thumbFile = f.webp || f.jpg || f.png || null;
                const thumbExt = thumbFile ? thumbFile.path.split(".").pop() : null;
                out.push({
                    slot,
                    time: (meta && Number(meta.time)) || f.state.mtime || 0,
                    size: f.state.size || (meta && meta.size) || 0,
                    core: (meta && meta.core) || null,
                    game: (meta && meta.game) || null,
                    thumb: thumbFile ? thumbFile.path : null,
                    thumbType: thumbExt ? EXT_TYPE[thumbExt] : null,
                    width: (meta && meta.width) || 0,
                    height: (meta && meta.height) || 0
                });
            }
            return out.sort((a, b) => b.time - a.time || (a.slot < b.slot ? -1 : 1));
        });
    }
    // → Uint8Array or null
    load(slot) {
        const id = this.check(slot);
        return this.run(() => this.store.get(this.scope, "slot-" + id + ".state"));
    }
    // → { data, type } or null
    thumbnail(slot) {
        const id = this.check(slot);
        return this.run(async () => {
            const f = (await this.files(id)).find((x) => EXT_TYPE[x.ext]);
            if (!f) return null;
            const data = await this.store.get(this.scope, f.path);
            return data ? { data, type: EXT_TYPE[f.ext] } : null;
        });
    }
    remove(slot) {
        const id = this.check(slot);
        return this.run(async () => {
            const files = await this.files(id);
            // Meta first, so a half-done delete never lists a slot without its state
            files.sort((a, b) => (a.ext === "json" ? -1 : b.ext === "json" ? 1 : 0));
            for (const f of files) await this.store.remove(this.scope, f.path);
            return files.length > 0;
        });
    }
}
