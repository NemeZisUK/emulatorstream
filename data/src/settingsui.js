// Settings menu helpers: core option groups, defaults, restart tags, search. No DOM here.

// Settings that only take effect after the emulator is started again
export const RESTART_IDS = new Set([
    "retroarch_core", "ejs_threads", "webgl2Enabled", "rewindEnabled",
    "ejs_stream_mode", "ejs_stream_cache",
    "pcsx_rearmed_bios", "yabause_force_hle_bios", "mgba_use_bios", "ejs_patch", "ejs_doom_music"
]);

const RESTART_TEXT = /\((?:(?:requires|needs) )?restart\)/i;
// Core option info text that says a change waits for a restart / reload
const RESTART_INFO = /\b(?:requires?|needs?|after|on|until)\s+(?:a\s+|the\s+)?(?:core\s+|content\s+|game\s+)?(?:restart|reload|reboot)|\brestart(?:ing)?\s+(?:the\s+)?(?:core|content|game|emulator)\b|\btakes?\s+effect\s+(?:on|after|at)\s+(?:the\s+)?next\b/i;

export function stripRestart(title) {
    return String(title || "").replace(/\s*\((?:(?:requires|needs) )?restart\)\s*/ig, " ").trim();
}

/** Whether a setting needs a restart to apply: { id, title, info, restart (host/explicit flag) } */
export function needsRestart(s = {}) {
    if (s.restart === true) return true;
    if (s.restart === false) return false;
    if (RESTART_IDS.has(s.id)) return true;
    if (RESTART_TEXT.test(s.title || "")) return true;
    return RESTART_INFO.test(s.info || "");
}

/**
 * Split core options (get_core_options_json) into the core's own categories.
 * Returns { groups: [{ key, title, info, options }], loose: [options without a category] }.
 * Each option: { key, title, info, values: {value: label}, current, default }.
 * Hidden options and options with one value are dropped; empty groups are dropped.
 */
export function groupCoreOptions(json, label = (s) => s) {
    const out = { groups: [], loose: [] };
    if (!json || !Array.isArray(json.options)) return out;
    const cats = Array.isArray(json.categories) ? json.categories.filter((c) => c && c.key) : [];
    const byKey = new Map();
    for (const c of cats) {
        const g = { key: c.key, title: c.desc || c.key, info: c.info || "", options: [] };
        byKey.set(c.key, g);
        out.groups.push(g);
    }
    for (const o of json.options) {
        if (!o || !o.key || o.visible === false || !Array.isArray(o.values) || o.values.length <= 1) continue;
        const g = o.category ? byKey.get(o.category) : null;
        const values = {};
        for (const v of o.values) values[v.value] = label(v.label === undefined || v.label === null ? v.value : v.label);
        const def = (o.default !== undefined && o.default !== null && o.default in values) ? o.default : o.values[0].value;
        const opt = {
            key: o.key,
            title: label((g && o.desc_categorized) || o.desc || o.key),
            info: label((g && o.info_categorized) || o.info || ""),
            values,
            current: (o.current !== undefined && o.current !== null && o.current in values) ? o.current : def,
            default: def
        };
        (g ? g.options : out.loose).push(opt);
    }
    out.groups = out.groups.filter((g) => g.options.length);
    return out;
}

/**
 * The value "Reset to default" goes back to: host EJS_defaultOptions, else the core's default,
 * else the setting's own factory value, else the value it was first shown with.
 */
export function factoryDefault({ id, hostDefaults, coreDefault, factory, shown, values } = {}) {
    const ok = (v) => v !== undefined && v !== null && (!values || String(v) in values);
    if (hostDefaults && ok(hostDefaults[id])) return String(hostDefaults[id]);
    if (ok(coreDefault)) return String(coreDefault);
    if (ok(factory)) return String(factory);
    return ok(shown) ? String(shown) : null;
}

export function isChanged(value, def) {
    if (def === null || def === undefined) return false;
    if (value === null || value === undefined) return false;
    return String(value) !== String(def);
}

// First sentence (or the first max characters) of an info text for the line under a setting
export function shortInfo(info, max = 110) {
    let s = String(info || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const m = s.match(/^(.+?[.!?])(\s|$)/);
    if (m && m[1].length <= max) return m[1];
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(" ");
    return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + "…";
}

function norm(s) {
    return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[_\-]+/g, " ");
}

/**
 * Search settings. entries = [{ id, title, info, group, values: {value: label} }].
 * Every word must match somewhere; title hits rank first, then group, values, info.
 * Returns the matching entries, best first (max results).
 */
export function searchSettings(entries, query, max = 50) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const scored = [];
    entries.forEach((e, i) => {
        const title = norm(e.title), group = norm(e.group), info = norm(e.info), id = norm(e.id);
        const vals = norm(Object.values(e.values || {}).join(" "));
        let score = 0;
        for (const w of words) {
            if (title.startsWith(w)) score += 12;
            else if ((" " + title).includes(" " + w)) score += 10;
            else if (title.includes(w)) score += 8;
            else if (group.includes(w)) score += 5;
            else if (vals.includes(w)) score += 3;
            else if (id.includes(w)) score += 2;
            else if (info.includes(w)) score += 1;
            else return;
        }
        scored.push({ e, score, i });
    });
    scored.sort((a, b) => b.score - a.score || a.i - b.i);
    return scored.slice(0, max).map((s) => s.e);
}

// "2 changed" style count for a group row
export function changedCount(entries, ids) {
    let n = 0;
    for (const e of entries) if (e.changed && (!ids || ids.has(e.id))) n++;
    return n;
}

// Public view of one entry (emulator.settingsInfo())
export function publicEntry(e) {
    return {
        id: e.id, title: e.title, group: e.group, info: e.info || "",
        value: e.value === undefined ? null : e.value, default: e.default === undefined ? null : e.default,
        changed: !!e.changed, restart: !!e.restart, values: Object.assign({}, e.values || {})
    };
}
