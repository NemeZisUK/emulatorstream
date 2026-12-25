#!/usr/bin/env node
// Prints the per-core BIOS table (Markdown) from data/src/bios.js, for docs/bios.md.
// node tools/emulatorstream/bios-doc.mjs
import { CORES, KNOWN, FREE } from "../../data/src/bios.js";

const byKind = new Map();
for (const [hash, d] of KNOWN) {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push({ hash, ...d });
}
const needText = (t) => {
    if (!t.need) return "no";
    return t.need.map((r) => {
        const when = !r.when ? "" : r.when === "disc" ? "disc games: " : r.when === "cdtv" ? "CDTV discs: " : r.when.replace("ext:", ".") + " games: ";
        const list = (r.all || r.one).map((n) => n.split("/").pop());
        return when + (r.all ? list.join(" + ") : "one of " + list.join(", "));
    }).join("; ");
};
const seen = new Map();
for (const [core, t] of Object.entries(CORES)) {
    const key = JSON.stringify(t);
    if (seen.has(key)) {
        seen.get(key).cores.push(core);
        continue;
    }
    seen.set(key, { cores: [core], t });
}
const out = [];
for (const { cores, t } of seen.values()) {
    out.push("### " + t.system + " (" + cores.map((c) => "`" + c + "`").join(", ") + ")");
    out.push("");
    const free = cores.map((c) => FREE[c]).find(Boolean);
    out.push("Needed: " + needText(t) + (t.builtin ? ". Without a BIOS: " + t.builtin : "") +
        (free ? ". Without a BIOS: the free " + free.name + " shipped in `data/" + free.file + "`" : "") + ".");
    out.push("");
    out.push("| File name the core reads | Accepted dumps (md5) |");
    out.push("|---|---|");
    for (const s of t.slots) {
        const dumps = s.kinds.flatMap((k) => byKind.get(k) || []).filter((d) => !s.region || d.region.includes(s.region));
        const list = dumps.map((d) => d.desc + " `" + d.hash + "`");
        if (s.fallback) {
            const alt = s.fallback.flatMap((k) => byKind.get(k) || []).filter((d) => !dumps.includes(d)).map((d) => d.name);
            list.push("_if none of these: a copy of " + [...new Set(alt)].join(", ") + "_");
        }
        out.push("| `" + s.as + "` | " + (list.join("<br>") || "any (no hash listed)") + " |");
    }
    if (t.unknownAs) out.push("", "A file that matches nothing above is tried as `" + t.unknownAs + "`.");
    out.push("");
}
console.log(out.join("\n"));
