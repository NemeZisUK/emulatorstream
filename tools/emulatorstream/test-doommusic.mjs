#!/usr/bin/env node
// Unit tests for Doom music packs (data/src/doommusic.js).
// node tools/emulatorstream/test-doommusic.mjs
import * as M from "../../data/src/doommusic.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

const base = "https://example.com/data/local/doom-music/packs.json";
const list = M.parsePackList({
    default: "eternal",
    packs: [
        { id: "eternal", name: "Eternal", files: { doom: "eternal/Doom 1 (2016).pk3", doom2: "eternal/d2.pk3" } },
        { id: "metal", files: { doom: "metal/m.wad", doom2: "metal/m.wad", tnt: "metal/tnt.pk3" } },
        { id: "metal", name: "dupe", files: { doom: "x.wad" } },
        { id: "off", files: { doom: "x.wad" } },
        { id: "bad id!", files: { doom: "x.wad" } },
        { id: "nofiles", files: { heretic: "h.wad" } },
        null
    ]
}, base);

check("two packs kept", list.packs.length === 2, list.packs.map((p) => p.id));
check("default kept", list.default === "eternal");
check("name falls back to id", list.packs[1].name === "metal");
check("urls resolved", list.packs[0].files.doom === "https://example.com/data/local/doom-music/eternal/Doom%201%20(2016).pk3", list.packs[0].files.doom);
check("unknown default dropped", M.parsePackList({ default: "nope", packs: [{ id: "a", files: { doom: "a.wad" } }] }, base).default === null);
check("garbage list", M.parsePackList("x", base).packs.length === 0 && M.parsePackList(null).packs.length === 0);

check("choice: default", M.chosenPack(list, null) === "eternal");
check("choice: saved", M.chosenPack(list, "metal") === "metal");
check("choice: off", M.chosenPack(list, "off") === "off");
check("choice: gone pack -> default", M.chosenPack(list, "removed") === "eternal");
check("choice: no default -> off", M.chosenPack({ packs: list.packs, default: null }, null) === "off");

const metal = list.packs[1], eternal = list.packs[0];
check("file: doom", M.packFileFor(metal, "doom").endsWith("/metal/m.wad"));
check("file: tnt own", M.packFileFor(metal, "tnt").endsWith("/metal/tnt.pk3"));
check("file: plutonia -> doom2", M.packFileFor(metal, "plutonia").endsWith("/metal/m.wad"));
check("file: tnt -> doom2", M.packFileFor(eternal, "tnt").endsWith("/eternal/d2.pk3"));
check("file: heretic none", M.packFileFor(eternal, "heretic") === null);
check("file: no pack", M.packFileFor(undefined, "doom") === null);

check("fs path pk3", M.packFsPath(eternal.files.doom) === "/uzdoom/music/Doom_1_2016_.pk3", M.packFsPath(eternal.files.doom));
check("fs path wad", M.packFsPath("https://x/y/DOOM%20ULTIMATE%20MUSIC%20PACK.wad") === "/uzdoom/music/DOOM_ULTIMATE_MUSIC_PACK.wad");
check("fs path no ext", M.packFsPath("https://x/y/pack") === "/uzdoom/music/pack.pk3");

console.log(`doommusic: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
