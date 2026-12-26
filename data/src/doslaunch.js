// DOSBox Pure launch hints (docs/dos-launch.md): a hint becomes a DOS.YML inside a small .dosc overlay that the core
// lays over GAME.dosz, so the game starts without the start menu. The game zip itself is never changed.
import { crc32 } from "./inflate.js";

// DOS.YML setting keys passed through as given (DOSBox Pure's DOSYMLLoader)
export const SETTING_KEYS = [
    "cpu_type", "cpu_cycles", "cpu_hz", "cpu_year", "cpu_max_cycles", "cpu_max_hz", "cpu_max_year",
    "mem_size", "mem_xms", "mem_ems", "mem_umb", "mem_doslimit",
    "video_card", "video_memory", "video_voodoo",
    "sound_card", "sound_port", "sound_irq", "sound_dma", "sound_hdma", "sound_midi", "sound_gus", "sound_tandy"
];
const MAX_PATH = 128;
const MAX_INPUT = 1024;
const MAX_VARIANTS = 16;

function badValue(v, max) {
    if (typeof v !== "string" || !v.trim()) return "must be a non-empty string";
    if (v.length > max) return "is longer than " + max + " characters";
    if (/[\x00-\x1f\x7f]/.test(v)) return "has a control character";
    if (/ #/.test(v)) return "has \" #\" (starts a DOS.YML comment)";
    return null;
}

// Checks one launch entry (root or variant). Returns the clean entry or null; problems go into errors.
function parseEntry(h, where, errors) {
    const e = { run: null, mount: null, input: null, settings: {} };
    const take = (key, max, out) => {
        if (h[key] === undefined || h[key] === null) return;
        const why = badValue(h[key], max);
        if (why) errors.push(where + key + " " + why);
        else e[out] = h[key].trim();
    };
    take("run", MAX_PATH, "run");
    take("mount", MAX_PATH, "mount");
    take("input", MAX_INPUT, "input");
    if (e.mount) e.mount = e.mount.replace(/\//g, "\\").replace(/^[A-Za-z]:\\/, "").replace(/^\\+/, "");
    if (e.run) {
        // DOSBox Pure looks the program up by its upper-case DOS (8.3) path; arguments after a space stay as given
        const sp = e.run.indexOf(" ");
        const prog = (sp < 0 ? e.run : e.run.slice(0, sp)).replace(/\//g, "\\").toUpperCase();
        e.run = (/^[A-Z]:\\/.test(prog) ? prog : "C:\\" + prog.replace(/^\\+/, "")) + (sp < 0 ? "" : e.run.slice(sp));
    }
    if (h.settings !== undefined) {
        if (!h.settings || typeof h.settings !== "object" || Array.isArray(h.settings)) errors.push(where + "settings must be an object");
        else {
            for (const [k, v] of Object.entries(h.settings)) {
                if (!SETTING_KEYS.includes(k)) {
                    errors.push(where + "settings." + k + " is not a known DOS.YML key");
                    continue;
                }
                const val = typeof v === "number" || typeof v === "boolean" ? String(v) : v;
                const why = badValue(val, 64);
                if (why) errors.push(where + "settings." + k + " " + why);
                else e.settings[k] = val.trim();
            }
        }
    }
    return e;
}

/**
 * Checks a launch hint: { run?, mount?, input?, settings?, variants?: [{ name, run?, mount?, input?, settings? }] }.
 * Returns { hint, errors }; hint is null when nothing usable is left.
 */
export function parseDosLaunch(h) {
    const errors = [];
    if (!h || typeof h !== "object" || Array.isArray(h)) return { hint: null, errors: ["dosLaunch must be an object"] };
    const hint = parseEntry(h, "", errors);
    hint.variants = [];
    if (h.variants !== undefined) {
        if (!Array.isArray(h.variants)) errors.push("variants must be an array");
        else {
            const seen = new Set();
            h.variants.slice(0, MAX_VARIANTS).forEach((v, i) => {
                const where = "variants[" + i + "].";
                if (!v || typeof v !== "object") return errors.push(where.slice(0, -1) + " must be an object");
                const name = typeof v.name === "string" ? v.name.trim() : "";
                if (!name || name.length > 64 || /[\x00-\x1f\x7f\/\\\[\]:*?"<>|]/.test(name)) return errors.push(where + "name is missing or has characters a folder name can't have");
                if (seen.has(name.toLowerCase())) return errors.push(where + "name \"" + name + "\" is used twice");
                const e = parseEntry(v, where, errors);
                if (!e.run && !e.mount && !e.input && !Object.keys(e.settings).length) return errors.push(where + "has nothing to do");
                seen.add(name.toLowerCase());
                hint.variants.push(Object.assign({ name }, e));
            });
            if (h.variants.length > MAX_VARIANTS) errors.push("only the first " + MAX_VARIANTS + " variants are used");
        }
    }
    const empty = !hint.run && !hint.mount && !hint.input && !Object.keys(hint.settings).length && !hint.variants.length;
    return { hint: empty ? null : hint, errors };
}

// DOS.YML text for one entry (settings first, then the run keys)
export function dosYml(e) {
    const lines = ["# EmulatorStream.js launch hint"];
    for (const k of SETTING_KEYS) if (e.settings && e.settings[k] !== undefined) lines.push(k + ": " + e.settings[k]);
    if (e.mount) lines.push("run_mount: " + e.mount);
    if (e.run) lines.push("run_path: " + e.run);
    if (e.input) lines.push("run_input: " + e.input);
    return lines.join("\r\n") + "\r\n";
}

// Zip with stored (uncompressed) members; names ending in "/" are folders
export function storedZip(files) {
    const enc = new TextEncoder();
    const DOS_DATE = ((1996 - 1980) << 9) | (1 << 5) | 1;
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
        const name = enc.encode(f.name);
        const data = f.data || new Uint8Array(0);
        const crc = data.length ? crc32(data) >>> 0 : 0;
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 10, true);
        local.setUint16(10, 0, true);
        local.setUint16(12, DOS_DATE, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, data.length, true);
        local.setUint32(22, data.length, true);
        local.setUint16(26, name.length, true);
        parts.push(new Uint8Array(local.buffer), name, data);
        const cd = new DataView(new ArrayBuffer(46));
        cd.setUint32(0, 0x02014b50, true);
        cd.setUint16(4, 20, true);
        cd.setUint16(6, 10, true);
        cd.setUint16(14, DOS_DATE, true);
        cd.setUint32(16, crc, true);
        cd.setUint32(20, data.length, true);
        cd.setUint32(24, data.length, true);
        cd.setUint16(28, name.length, true);
        cd.setUint32(38, f.name.endsWith("/") ? 0x10 : 0x20, true);
        cd.setUint32(42, offset, true);
        central.push(new Uint8Array(cd.buffer), name);
        offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

// The .dosc overlay for a checked hint: root DOS.YML + one [Variant]/DOS.YML per variant
export function buildDosc(hint) {
    const enc = new TextEncoder();
    const files = [];
    const root = { run: hint.run, mount: hint.mount, input: hint.input, settings: hint.settings };
    if (root.run || root.mount || root.input || Object.keys(root.settings || {}).length) files.push({ name: "DOS.YML", data: enc.encode(dosYml(root)) });
    for (const v of hint.variants || []) {
        files.push({ name: "[" + v.name + "]/" });
        files.push({ name: "[" + v.name + "]/DOS.YML", data: enc.encode(dosYml(v)) });
    }
    return storedZip(files);
}

// Names the core needs: the game as <name>.dosz (DOSBox Pure only opens <name>.dosc next to a .dosz)
export function launchNames(fileName) {
    if (typeof fileName !== "string" || !/\.zip$/i.test(fileName)) return null;
    const base = fileName.slice(0, -4);
    return { zip: fileName, dosz: base + ".dosz", dosc: base + ".dosc", zipIndex: fileName + ".esidx", doszIndex: base + ".dosz.esidx" };
}

// Short text for logs/notices: "run C:\X\Y.EXE, mount CD\a.cue" or "2 variants"
export function describeHint(hint) {
    if (!hint) return "none";
    const bits = [];
    if (hint.mount) bits.push("mount " + hint.mount);
    if (hint.run) bits.push("run " + hint.run);
    if (hint.input) bits.push("typed input");
    if (Object.keys(hint.settings).length) bits.push(Object.keys(hint.settings).length + " setting(s)");
    if (hint.variants.length) bits.push(hint.variants.length + " variant(s): " + hint.variants.map((v) => v.name).join(", "));
    return bits.join(", ");
}
