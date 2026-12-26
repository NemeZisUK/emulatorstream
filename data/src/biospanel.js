// BIOS panel: plain-text summary, panel rows, region check, the cores' "built-in BIOS" switch and the
// missing-file list, all worked out from checkBios()'s status (bios.js planBios() + files).
import { CORES, slotDumps } from "./bios.js";

const base = (p) => String(p || "").slice(String(p || "").lastIndexOf("/") + 1);

// Core options that make a core ignore a real BIOS and use its own (all need a restart)
export const HLE_SWITCH = {
    pcsx_rearmed: { key: "pcsx_rearmed_bios", real: "auto", hle: "HLE" },
    yabause: { key: "yabause_force_hle_bios", real: "disabled", hle: "enabled" },
    mgba: { key: "mgba_use_bios", real: "ON", hle: "OFF" }
};

export function hleSwitch(core) {
    return HLE_SWITCH[core] || null;
}

// Status with the core's built-in BIOS chosen in settings: the supplied files are kept but not used
export function forceBuiltin(plan) {
    if (!plan || plan.status === "missing") return plan;
    return { ...plan, status: "builtin", forced: true, ignored: plan.used, used: [] };
}

export const REGION_NAMES = { E: "European", U: "US", J: "Japanese" };

const REGION_WORDS = {
    E: ["europe", "eu", "uk", "united kingdom", "germany", "france", "spain", "italy", "netherlands", "sweden", "norway",
        "denmark", "finland", "scandinavia", "australia", "new zealand", "portugal", "greece", "poland", "russia", "pal"],
    U: ["usa", "us", "america", "canada", "brazil", "ntsc-u"],
    J: ["japan", "korea", "asia", "taiwan", "hong kong", "china", "ntsc-j"]
};

/**
 * Regions (E/U/J) from No-Intro / Redump / GoodTools tags in a file name: "(Europe)", "(USA, Europe)",
 * "(E)", "(JUE)". "World" counts as all three. Empty set when the name has no region tag.
 */
export function gameRegions(name) {
    const out = new Set();
    let s = base(String(name || "").split(/[?#]/)[0]);
    try {
        s = decodeURIComponent(s);
    } catch (e) {}
    for (const m of s.matchAll(/\(([^)]*)\)/g)) {
        const inner = m[1].trim();
        if (/^[EUJW]{1,4}$/.test(inner)) {
            for (const c of inner) {
                if (c === "W") ["E", "U", "J"].forEach((r) => out.add(r));
                else out.add(c);
            }
            continue;
        }
        for (const part of inner.split(/\s*,\s*/)) {
            const w = part.toLowerCase();
            if (w === "world") ["E", "U", "J"].forEach((r) => out.add(r));
            for (const r in REGION_WORDS) if (REGION_WORDS[r].includes(w)) out.add(r);
        }
    }
    return out;
}

// Region BIOS kinds only matter for some games: Mega CD BIOS for discs, Master System BIOS for .sms files
const REGION_WHEN = { megacd: "disc", sms: "ext:sms" };

/**
 * When the game's region has no BIOS of its own (empty, or only another region's BIOS standing in):
 * { kind, game: ["E"], want: "scph5502.bin", have: [{ slot, from, desc, how }], text }. Otherwise null.
 * regions: Set or array of E/U/J; ctx: { disc, ext } as for planBios().
 */
export function regionCheck(core, plan, regions, ctx) {
    const table = CORES[core];
    regions = new Set(regions || []);
    if (!table || !plan || plan.forced || !regions.size || !Array.isArray(plan.used)) return null;
    ctx = ctx || {};
    const kinds = new Set();
    for (const s of table.slots) if (s.region) s.kinds.forEach((k) => kinds.add(k));
    for (const kind of kinds) {
        const when = REGION_WHEN[kind];
        if (when === "disc" && !ctx.disc) continue;
        if (when && when.startsWith("ext:") && String(ctx.ext || "").toLowerCase() !== when.slice(4)) continue;
        const slots = table.slots.filter((s) => s.region && s.kinds.includes(kind));
        const filled = plan.used.filter((u) => slots.some((s) => s.as === u.slot));
        if (!filled.length) continue;
        const regionOf = (u) => slots.find((s) => s.as === u.slot).region;
        if (filled.some((u) => u.how !== "stand-in" && [...regionOf(u)].some((r) => regions.has(r)))) continue;
        const wantSlot = slots.find((s) => [...s.region].some((r) => regions.has(r)));
        const game = ["E", "U", "J"].filter((r) => regions.has(r));
        const word = game.map((r) => REGION_NAMES[r]).join("/");
        const uniq = [];
        for (const u of filled) if (!uniq.some((x) => x.from === u.from)) uniq.push(u);
        const haveText = uniq.map((u) => u.desc || base(u.from)).join(", ");
        const text = "This looks like a " + word + " game but no " + word + " BIOS was given" +
            (wantSlot ? " (" + base(wantSlot.as) + ")" : "") + ". Using " + haveText + " instead, so it may not start or may run at the wrong speed.";
        return { kind, game, want: wantSlot ? wantSlot.as : null, have: uniq.map((u) => ({ slot: u.slot, from: u.from, desc: u.desc, how: u.how })), text };
    }
    return null;
}

// Each missing file with the dumps that fit it: [{ file, slot, dumps: [{ md5, name, desc }] }]
export function missingFiles(core, plan) {
    if (!plan || !Array.isArray(plan.missing)) return [];
    return plan.missing.map((slot) => ({ file: base(slot), slot, dumps: slotDumps(core, slot) }));
}

// Text for the "Copy list" button: one line per file, every known md5
export function missingCopyText(core, plan) {
    const lines = [];
    const one = plan && plan.rule && plan.rule.one;
    lines.push((plan && plan.system ? plan.system + ": " : "") + (one ? "needs ONE of these BIOS files" : "needs these BIOS files"));
    for (const m of missingFiles(core, plan)) {
        if (!m.dumps.length) lines.push(m.slot);
        for (const d of m.dumps) lines.push(m.slot + "  md5 " + d.md5 + "  " + d.desc);
    }
    return lines.join("\n");
}

const HOW_TEXT = {
    verified: "verified",
    recognised: "recognised dump, renamed",
    unverified: "not in the BIOS list, trying it",
    "stand-in": "stand-in from another region",
    free: "free replacement"
};
export const howText = (how) => HOW_TEXT[how] || how || "";

// The main file in use: the region slot that matched, else the first one
function mainUsed(status) {
    const used = status.used || [];
    return used.find((u) => u.how !== "stand-in") || used[0] || null;
}

/**
 * One line for menus and biosInfo().summary, with a tone: ok / info / warn / error.
 */
export function biosSummary(status) {
    if (!status) return { text: "No BIOS information yet", tone: "info" };
    const m = mainUsed(status);
    const count = new Set((status.used || []).map((u) => u.from)).size;
    switch (status.status) {
        case "real":
            return { text: "Real BIOS: " + (m ? m.desc || base(m.from) : "") + (count > 1 ? " (+" + (count - 1) + " more)" : ""), tone: "ok" };
        case "unverified":
            return { text: "BIOS not recognised: " + (m ? base(m.from) : "") + ", trying it", tone: "warn" };
        case "free":
            return { text: "Free BIOS: " + (status.freeBios || (m && m.desc) || "free replacement"), tone: "ok" };
        case "builtin":
            return { text: "Built-in: " + (status.builtin || "core's own BIOS") + (status.forced ? " (chosen in settings)" : " (no BIOS given)"), tone: "info" };
        case "none":
            return { text: "No BIOS needed", tone: "ok" };
        case "missing":
            return { text: "BIOS missing", tone: "error" };
        default:
            return { text: String(status.status || "unknown"), tone: "info" };
    }
}

/**
 * Rows of the BIOS panel: [{ label, value, tone?, sub? }]. sub = a smaller second line (file + md5).
 * extra: { region: regionCheck() result, hle: { option, value } }
 */
export function biosPanelRows(status, extra) {
    const rows = [];
    extra = extra || {};
    if (!status) return [{ label: "BIOS", value: "This system has no BIOS list", tone: "info" }];
    const sum = biosSummary(status);
    rows.push({ label: "System", value: status.system || "" });
    rows.push({ label: "Emulator", value: status.core || "" });
    rows.push({ label: "BIOS in use", value: sum.text, tone: sum.tone });
    if (status.status === "builtin" && status.builtin && !status.forced) {
        rows.push({ label: "", value: "Give a real BIOS for the best compatibility", tone: "info" });
    }
    for (const u of status.used || []) {
        rows.push({
            label: base(u.slot),
            value: (u.desc || "unknown file") + " (" + howText(u.how) + ")",
            tone: u.how === "unverified" || u.how === "stand-in" ? "warn" : "ok",
            sub: (base(u.from) !== base(u.slot) ? "from " + u.from + ", " : "") + "md5 " + u.md5
        });
    }
    const ignored = [];
    for (const u of status.ignored || []) if (!ignored.some((x) => x.from === u.from)) ignored.push(u);
    for (const u of ignored) {
        rows.push({ label: base(u.slot), value: (u.desc || base(u.from)) + " (given, not used: built-in chosen)", tone: "info", sub: "md5 " + u.md5 });
    }
    if (extra.region) rows.push({ label: "Region", value: extra.region.text, tone: "warn" });
    if (status.status === "missing") {
        const one = status.rule && status.rule.one;
        rows.push({ label: "Needed", value: one ? "one of these files" : "all of these files", tone: "error" });
        for (const m of missingFiles(status.core, status)) {
            const d = m.dumps[0];
            rows.push({
                label: m.file,
                value: d ? d.desc : "any dump",
                tone: "error",
                sub: m.dumps.length ? m.dumps.map((x) => "md5 " + x.md5 + (m.dumps.length > 1 ? " (" + x.desc + ")" : "")).join("\n") : ""
            });
        }
    }
    const used = new Set((status.used || []).concat(status.ignored || []).map((u) => u.from));
    for (const p of status.unused || []) {
        if (used.has(p)) continue;
        const f = (status.files || []).find((x) => x.path === p);
        rows.push({ label: "Not used", value: base(p) + (f && f.desc ? " (" + f.desc + ")" : ""), tone: "info", sub: f ? "md5 " + f.md5 : "" });
    }
    if (extra.hle) {
        rows.push({ label: "BIOS choice", value: extra.hle.value === extra.hle.option.hle ? "Built-in (HLE)" : "Real BIOS when given" });
    }
    return rows;
}
