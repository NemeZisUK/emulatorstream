#!/usr/bin/env node
// Unit tests for the static folder mode (static-site.mjs), on a small fake library in a temp folder.
// node tools/emulatorstream/test-static-site.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, titleOf, systemFor, parseMap, headerFiles, findGames, findDoomIwads, parseDoomIwads } from "./static-site.mjs";
import { validate } from "./manifest.mjs";
import { storedZip } from "../../data/src/doslaunch.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else { fail++; console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : "")); }
}
async function throws(name, fn, re) {
    try { await fn(); check(name, false, "no error"); } catch (e) { check(name, re.test(e.message), e.message); }
}

// helpers
check("title drops disc tag on", titleOf("Game (Europe) (Disc 1) (Allies).chd") === "Game (Europe)", titleOf("Game (Europe) (Disc 1) (Allies).chd"));
check("title disk of", titleOf("MK2 (Disk 2 of 4)[cr].adf") === "MK2", titleOf("MK2 (Disk 2 of 4)[cr].adf"));
check("title plain", titleOf("Sonic.zip") === "Sonic");
check("title no ext", titleOf("Folder Game") === "Folder Game");
check("system psx", systemFor("psx").system === "psx");
check("system case", systemFor("MegaCD").system === "segaCD");
check("system cdtv options", systemFor("amigacdtv").options.puae_model_cd === "CDTV");
check("system cdi core", systemFor("cdi").core === "same_cdi");
check("system unknown", systemFor("ps3") === null);
check("map wins", systemFor("psx", parseMap(["psx=segaCD"])).system === "segaCD");
check("map core", parseMap(["x=arcade:same_cdi"]).x.core === "same_cdi");
await throws("map bad", () => parseMap(["nope"]), /FOLDER=SYSTEM/);
const hf = headerFiles({ gamesUrl: "games/" });
check("headers nginx games path", hf["server-headers/nginx.conf"].includes("location /games/ {"));
check("headers caddy matcher", hf["server-headers/Caddyfile"].includes("@games path /games/*"));
check("headers caddy quoted list", hf["server-headers/Caddyfile"].includes("Access-Control-Expose-Headers \"Content-Range, Content-Length, Accept-Ranges, ETag\""));
check("headers _headers coop", hf["_headers"].includes("Cross-Origin-Opener-Policy: same-origin") && hf["_headers"].includes("/games/*"));
const hfx = headerFiles({ gamesUrl: "https://cdn.example/roms/" });
check("headers remote games note", hfx["server-headers/nginx.conf"].includes("games are on https://cdn.example/roms/") && !hfx["_headers"].includes("no-store"));

// fake library
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-static-"));
const lib = path.join(tmp, "roms"), out = path.join(tmp, "site"), hints = path.join(tmp, "hints"), idx = path.join(tmp, "site", "idx");
const w = (p, data = "x") => { const f = path.join(lib, ...p.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
w("psx/Alpha (Europe).cue", 'FILE "Alpha (Europe).bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n');
w("psx/Alpha (Europe).bin", Buffer.alloc(4096));
w("psx/Beta (Disc 1).chd", Buffer.alloc(100));
w("psx/Beta (Disc 2).chd", Buffer.alloc(200));
w("psx/Gamma.m3u", "Gamma (Disc 1).chd\nGamma (Disc 2).chd\n");
w("psx/Gamma (Disc 1).chd", Buffer.alloc(10));
w("psx/Gamma (Disc 2).chd", Buffer.alloc(10));
w("psx/gamelist.xml", "<gameList/>");
w("psx/images/Alpha.png", "png");
w("psx/Folder Game/Folder Game.cue", 'FILE "track.bin" BINARY\n');
w("psx/Folder Game/track.bin", Buffer.alloc(64));
w("psx/Category/Delta.chd", Buffer.alloc(30));
w("psx/Category/Epsilon.chd", Buffer.alloc(40));
w("psx/Broken.cue", 'FILE "missing.bin" BINARY\n');
const dosZip = storedZip([{ name: "KEEN/" }, { name: "KEEN/KEEN4E.EXE", data: new Uint8Array(500) }]);
w("dos/Keen 4 (1991).zip", dosZip);
w("dos/Other (1992).zip", dosZip);
w("amigacdtv/Barney.chd", Buffer.alloc(50));
w("cdi/Pac.chd", Buffer.alloc(50));
w("ps3/Nope.iso", Buffer.alloc(10));
w("mine/Thing.zip", dosZip);
fs.mkdirSync(path.join(hints, "dos"), { recursive: true });
fs.writeFileSync(path.join(hints, "dos", "Keen 4 (1991).zip.json"), JSON.stringify({ run: "KEEN\\KEEN4E.EXE" }));
fs.writeFileSync(path.join(hints, "dos", "Other (1992).zip.json"), "{not json");
fs.mkdirSync(path.join(idx, "dos"), { recursive: true });
fs.writeFileSync(path.join(idx, "dos", "Keen 4 (1991).zip.esidx"), Buffer.alloc(80));

const fg = await findGames(path.join(lib, "psx"));
const rels = fg.games.map((g) => g.rel);
check("find: cue game", rels.includes("Alpha (Europe).cue"), rels);
check("find: bin claimed", !rels.includes("Alpha (Europe).bin"), rels);
check("find: disc set once", rels.filter((r) => r.startsWith("Beta")).length === 1, rels);
check("find: m3u claims discs", rels.includes("Gamma.m3u") && !rels.some((r) => r.startsWith("Gamma (")), rels);
check("find: folder game", rels.includes("Folder Game"), rels);
check("find: category read", rels.includes("Category/Delta.chd") && rels.includes("Category/Epsilon.chd"), rels);
check("find: junk skipped", !rels.some((r) => /xml|png|images/.test(r)), rels);
check("find: broken cue noted", !rels.includes("Broken.cue") && fg.notes.some((n) => n.includes("Broken.cue")), fg.notes);

await throws("out inside library", () => build({ games: lib, out: path.join(lib, "site"), quiet: true }), /must not be inside/);

const r1 = await build({ games: lib, out, hints, quiet: true, map: ["mine=dos"], bios: ["psx=bios/scph5502.bin"] });
const L = JSON.parse(fs.readFileSync(path.join(out, "library.json"), "utf8"));
const byId = Object.fromEntries(L.games.map((g) => [g.id, g]));
check("library version", L.emulatorstream === 1 && L.dataUrl === "data/" && L.coiServiceWorker === "coi-sw.js");
check("library bios", L.bios.psx === "bios/scph5502.bin");
check("systems", L.systems.map((s) => s.folder).join() === "amigacdtv,cdi,dos,mine,psx", L.systems.map((s) => s.folder));
check("cdtv name", L.systems.find((s) => s.folder === "amigacdtv").name === "Amiga CDTV");
check("ps3 noted", r1.notes.some((n) => n.startsWith("ps3/")), r1.notes);
check("game count", L.games.length === 11, L.games.map((g) => g.id));
check("counts", r1.counts.written === 11 && r1.counts.reused === 0, r1.counts);
const alpha = byId["psx/Alpha (Europe).cue"];
check("alpha entry", alpha && alpha.title === "Alpha (Europe)" && alpha.system === "psx" && alpha.manifest === "manifests/psx/Alpha (Europe).json", alpha);
check("alpha size = cue + bin", alpha.size === 4096 + fs.statSync(path.join(lib, "psx", "Alpha (Europe).cue")).size, alpha.size);
const ma = JSON.parse(fs.readFileSync(path.join(out, alpha.manifest), "utf8"));
check("alpha manifest valid", validate(ma).errors.length === 0, validate(ma).errors);
check("alpha base", ma.base === "../../games/psx/", ma.base);
check("alpha id + system", ma.id === "psx/Alpha (Europe).cue" && ma.system === "psx");
check("no hashes by default", !ma.files[0].sha1);
const beta = byId["psx/Beta (Disc 1).chd"];
check("beta disc set", beta && beta.discs === 2 && beta.title === "Beta", beta);
const mb = JSON.parse(fs.readFileSync(path.join(out, beta.manifest), "utf8"));
check("beta generated m3u", mb.boot === "Beta.m3u" && mb.discs.length === 2, mb.boot);
const fgm = JSON.parse(fs.readFileSync(path.join(out, byId["psx/Folder Game"].manifest), "utf8"));
check("folder game base", fgm.base === "../../games/psx/Folder%20Game/" && fgm.boot === "Folder Game.cue", fgm);
check("folder game manifest path", byId["psx/Folder Game"].manifest === "manifests/psx/Folder Game.json");
const delta = byId["psx/Category/Delta.chd"];
const md = JSON.parse(fs.readFileSync(path.join(out, delta.manifest), "utf8"));
check("category manifest path + base", delta.manifest === "manifests/psx/Category/Delta.json" && md.base === "../../../games/psx/Category/", md.base);
const keen = byId["dos/Keen 4 (1991).zip"];
check("keen hint + index flags", keen.hint === true && keen.index === true, keen);
const mk = JSON.parse(fs.readFileSync(path.join(out, keen.manifest), "utf8"));
check("keen dosLaunch embedded", mk.dosLaunch && mk.dosLaunch.run === "KEEN\\KEEN4E.EXE");
const ie = mk.files.find((f) => f.path.endsWith(".esidx"));
check("keen index entry", ie && ie.role === "support" && ie.url === "../../idx/dos/Keen%204%20(1991).zip.esidx", ie);
check("keen index url resolves into site", ie && new URL(ie.url, new URL(mk.base, "https://h/manifests/dos/x.json")).pathname === "/idx/dos/Keen%204%20(1991).zip.esidx");
check("keen zip index", mk.files[0].zip && mk.files[0].zip.entries.length === 1);
check("other: bad hint noted", !byId["dos/Other (1992).zip"].hint && r1.notes.some((n) => n.includes("Other (1992).zip: hint ignored")), r1.notes);
check("cdtv options", byId["amigacdtv/Barney.chd"].options.puae_model_cd === "CDTV");
check("cdi core", byId["cdi/Pac.chd"].core === "same_cdi");
check("map folder", byId["mine/Thing.zip"].system === "dos");
for (const f of ["index.html", "play.html", "site.css", "site.js", "coi-sw.js", "_headers", "server-headers/nginx.conf", "server-headers/Caddyfile", "server-headers/apache.htaccess"]) {
    check("output " + f, fs.existsSync(path.join(out, f)));
}
check("data missing noted", r1.notes.some((n) => n.includes("loader.js isn't in the output")));
check("library untouched", !fs.readdirSync(lib, { recursive: true }).some((n) => /\.json$|\.esidx$/.test(String(n))));

// second run: nothing changes
const r2 = await build({ games: lib, out, hints, quiet: true, map: ["mine=dos"], bios: ["psx=bios/scph5502.bin"] });
check("rerun reuses", r2.counts.reused === 11 && r2.counts.written === 0, r2.counts);
// a changed file, a removed game, a new hint
fs.writeFileSync(path.join(lib, "psx", "Alpha (Europe).bin"), Buffer.alloc(8192));
fs.rmSync(path.join(lib, "cdi"), { recursive: true });
fs.writeFileSync(path.join(hints, "dos", "Other (1992).zip.json"), JSON.stringify({ run: "KEEN\\KEEN4E.EXE" }));
const r3 = await build({ games: lib, out, hints, quiet: true, map: ["mine=dos"] });
const L3 = JSON.parse(fs.readFileSync(path.join(out, "library.json"), "utf8"));
check("rerun rebuilt changed", r3.counts.written === 2 && r3.counts.reused === 8, r3.counts);
check("rerun new size", L3.games.find((g) => g.id === "psx/Alpha (Europe).cue").size === 8192 + fs.statSync(path.join(lib, "psx", "Alpha (Europe).cue")).size);
check("removed game's manifest deleted", !fs.existsSync(path.join(out, "manifests", "cdi", "Pac.json")));
check("new hint picked up", L3.games.find((g) => g.id === "dos/Other (1992).zip").hint === true);
check("systems filter", (await build({ games: lib, out: path.join(tmp, "site2"), quiet: true, systems: "dos" })).library.systems.length === 1);
// remote games URL
const r4 = await build({ games: lib, out: path.join(tmp, "site3"), quiet: true, systems: "psx", gamesUrl: "https://cdn.example/roms" });
const m4 = JSON.parse(fs.readFileSync(path.join(tmp, "site3", r4.library.games[0].manifest), "utf8"));
check("remote base absolute", m4.base.startsWith("https://cdn.example/roms/psx/"), m4.base);
await throws("remote + index needs site url", () => build({ games: lib, out: path.join(tmp, "site4"), quiet: true, systems: "dos", gamesUrl: "https://cdn.example/roms", indexDir: idx }), /index-url/);
const r5 = await build({ games: lib, out: path.join(tmp, "site5"), quiet: true, systems: "dos", gamesUrl: "https://cdn.example/roms", indexDir: idx, indexUrl: "https://site.example/idx/" });
const m5 = JSON.parse(fs.readFileSync(path.join(tmp, "site5", r5.library.games.find((g) => g.index).manifest), "utf8"));
check("absolute index url", m5.files.some((f) => f.url === "https://site.example/idx/dos/Keen%204%20(1991).zip.esidx"), m5.files.map((f) => f.url));
// --copy-data
const r6 = await build({ games: lib, out: path.join(tmp, "site6"), quiet: true, systems: "cdi,amigacdtv", copyData: true });
check("copy data", fs.existsSync(path.join(tmp, "site6", "data", "loader.js")) && !r6.notes.some((n) => n.includes("loader.js")));

// Doom: IWADs found in the folder go into library.doomIwads
const dlib = path.join(tmp, "doomlib");
const dw = (p, data) => { const f = path.join(dlib, ...p.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const wad = (type) => { const b = Buffer.alloc(12); b.write(type, 0, "latin1"); b.writeInt32LE(0, 4); b.writeInt32LE(12, 8); return b; };
dw("doom/Doom II (v1.9).zip", storedZip([{ name: "DOOM2.WAD", data: wad("IWAD") }, { name: "README.TXT", data: new Uint8Array(4) }]));
dw("doom/DOOM V1.2.WAD", wad("IWAD"));
dw("doom/The Ultimate Doom.zip", storedZip([{ name: "DOOM.WAD", data: wad("IWAD") }]));
dw("doom/NERVE.WAD", wad("PWAD"));
dw("doom/Master Levels.zip", storedZip([{ name: "ATTACK.WAD", data: wad("PWAD") }, { name: "TEETH.WAD", data: wad("PWAD") }]));
dw("doom/Evilution/TNT.WAD", wad("IWAD"));
const fd = await findDoomIwads((await findGames(path.join(dlib, "doom"))).games);
const fk = Object.fromEntries(fd.map((f) => [f.kind, f.rel]));
check("doom: zip member IWAD", fk.doom2 === "Doom II (v1.9).zip", fd);
check("doom: Ultimate before v1.2", fk.doom === "The Ultimate Doom.zip", fd);
check("doom: folder game IWAD", fk.tnt === "Evilution/TNT.WAD", fd);
check("doom: PWADs not listed", fd.length === 3, fd);
await throws("doom-iwad bad kind", () => parseDoomIwads(["quake=x.wad"]), /KIND=URL/);
check("doom-iwad parsed", parseDoomIwads(["Heretic=https://x/HERETIC.WAD"]).heretic === "https://x/HERETIC.WAD");
const rd = await build({ games: dlib, out: path.join(tmp, "site7"), quiet: true, doomIwad: ["heretic=iwads/HERETIC.WAD"] });
const di = rd.library.doomIwads.doom;
check("library doomIwads", di.doom2 === "games/doom/Doom%20II%20(v1.9).zip" && di.tnt === "games/doom/Evilution/TNT.WAD" && di.heretic === "iwads/HERETIC.WAD", di);
const rd2 = await build({ games: dlib, out: path.join(tmp, "site8"), quiet: true, map: ["doom=doom"], gamesUrl: "https://cdn.example/roms" });
check("library doomIwads absolute", rd2.library.doomIwads.doom.doom === "https://cdn.example/roms/doom/The%20Ultimate%20Doom.zip", rd2.library.doomIwads);
check("no doom folder → empty doomIwads", Object.keys(r6.library.doomIwads).length === 0, r6.library.doomIwads);
check("play page sets EJS_doomIwads", fs.readFileSync(path.join(tmp, "site7", "play.html"), "utf8").includes("window.EJS_doomIwads"));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
