#!/usr/bin/env node
// Build music packs from your own Doom + Doom II (2024) extras.wad: the IDKFA remix (H_ lumps) and the Roland SC-55
// recordings (O_ lumps) are copied into PWADs under the D_ names source ports play. Nothing is downloaded or shipped.
// node tools/emulatorstream/doom-extras-music.mjs <extras.wad> <output folder>
// Writes idkfa.wad and sc55.wad (whichever has tracks) and prints a packs.json entry for each.
import fs from "node:fs";
import path from "node:path";

const [src, outDir] = process.argv.slice(2);
if (!src || !outDir) {
    console.error("usage: doom-extras-music.mjs <extras.wad> <output folder>");
    process.exit(2);
}
const fd = fs.openSync(src, "r");
const head = Buffer.alloc(12);
fs.readSync(fd, head, 0, 12, 0);
const magic = head.toString("latin1", 0, 4);
if (magic !== "IWAD" && magic !== "PWAD") throw new Error(src + " is not a WAD");
const count = head.readInt32LE(4), dirAt = head.readInt32LE(8);
const dir = Buffer.alloc(count * 16);
fs.readSync(fd, dir, 0, dir.length, dirAt);
const lumps = [];
for (let i = 0; i < count; i++) {
    const o = i * 16;
    lumps.push({ pos: dir.readInt32LE(o), size: dir.readInt32LE(o + 4), name: dir.toString("latin1", o + 8, o + 16).replace(/\0.*$/, "").trim() });
}

const SETS = [
    { prefix: "H_", key: "Remixed", file: "idkfa.wad", id: "idkfa", name: "IDKFA - Andrew Hulshult (Doom + Doom II 2024)" },
    { prefix: "O_", key: "MIDI", file: "sc55.wad", id: "sc55", name: "Roland SC-55 recordings (Doom + Doom II 2024)" },
];
const byName = new Map(lumps.map((l) => [l.name.toUpperCase(), l]));

// TRAKINFO: blocks of "//D_E1M8, D_E3M4" then { "MIDI": "O_E1M8", "Remixed": "H_E1M8" } (one track can serve several)
const trak = [];
for (const l of lumps.filter((x) => x.name.toUpperCase() === "TRAKINFO")) {
    const b = Buffer.alloc(l.size);
    fs.readSync(fd, b, 0, l.size, l.pos);
    const text = b.toString("utf8");
    for (const m of text.matchAll(/\/\/([^\n]*)\n\s*"[^"]*"\s*:\s*\{([^}]*)\}/g)) {
        const names = m[1].split(/[,\s]+/).filter((n) => /^D_\w+$/i.test(n)).map((n) => n.toUpperCase());
        const fields = Object.fromEntries([...m[2].matchAll(/"(\w+)"\s*:\s*"([^"]*)"/g)].map((f) => [f[1], f[2].toUpperCase()]));
        trak.push({ names, fields });
    }
}

fs.mkdirSync(outDir, { recursive: true });
const entries = [];
for (const set of SETS) {
    const picked = new Map();
    for (const t of trak) {
        const l = byName.get(t.fields[set.key] || "");
        if (!l || !l.name.toUpperCase().startsWith(set.prefix) || l.size <= 0) continue;
        for (const n of t.names) if (!picked.has(n)) picked.set(n.slice(0, 8), l);
    }
    for (const l of lumps) {
        if (!l.name.toUpperCase().startsWith(set.prefix) || l.size <= 0) continue;
        const name = ("D_" + l.name.slice(2)).toUpperCase().slice(0, 8);
        if (!picked.has(name)) picked.set(name, l);
    }
    if (!picked.size) {
        console.log(set.prefix + " lumps: none");
        continue;
    }
    const out = path.join(outDir, set.file);
    const ofd = fs.openSync(out, "w");
    let at = 12;
    const newDir = Buffer.alloc(picked.size * 16);
    let i = 0;
    const buf = Buffer.alloc(1 << 20);
    // A recording used for several tracks is stored once; their directory entries share it
    const written = new Map();
    for (const [name, l] of picked) {
        let pos = written.get(l);
        if (pos === undefined) {
            pos = at;
            for (let done = 0; done < l.size; ) {
                const n = fs.readSync(fd, buf, 0, Math.min(buf.length, l.size - done), l.pos + done);
                fs.writeSync(ofd, buf, 0, n, at + done);
                done += n;
            }
            written.set(l, pos);
            at += l.size;
        }
        newDir.writeInt32LE(pos, i * 16);
        newDir.writeInt32LE(l.size, i * 16 + 4);
        newDir.write(name.padEnd(8, "\0"), i * 16 + 8, 8, "latin1");
        i++;
    }
    fs.writeSync(ofd, newDir, 0, newDir.length, at);
    const h = Buffer.alloc(12);
    h.write("PWAD", 0, "latin1");
    h.writeInt32LE(picked.size, 4);
    h.writeInt32LE(at, 8);
    fs.writeSync(ofd, h, 0, 12, 0);
    fs.closeSync(ofd);
    console.log(set.prefix + " lumps: " + picked.size + " tracks -> " + out + " (" + [...picked.keys()].slice(0, 6).join(", ") + (picked.size > 6 ? ", ..." : "") + ")");
    entries.push({ id: set.id, name: set.name, files: { doom: set.file, doom2: set.file } });
}
fs.closeSync(fd);
console.log(JSON.stringify(entries, null, 2));
