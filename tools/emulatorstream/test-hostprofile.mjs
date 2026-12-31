#!/usr/bin/env node
// Unit tests for host profiles (data/src/hostprofile.js).
// node tools/emulatorstream/test-hostprofile.mjs
import { detectHost, applyHostProfile, HOST_PROFILES, romHints, rommRomInfo, rommFirmware, pureZipPath, wrapPureSave, unwrapPureSave, syncPureSave, PURE_SAVE_MAGIC, dsgFolderPath, packDsgSaves, unpackDsgSaves, syncDsgSaves, zdsFolderPath, DSG_SAVE_MAGIC, newestCoreSave, rommPureSave, reloadForIsolation, clearIsolationReload, pickHostRestoredSave, prepareLegacyPage, findRommQuitButton, rommExitUrl, rommQuit, zipMemberNames, rommRomIwadKind, rommDoomIwads, linuxserverDoomIwads, rommDoomCoreMigration, DOOM_CORE_MIGRATED } from "../../data/src/hostprofile.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

const ROMM_URL = "/api/roms/1234/content/Alien%20Trilogy%20(USA).chd?file_ids=5&purpose=play";

// detection
check("romm by url + id", detectHost({ gameUrl: ROMM_URL, gameId: 1234 }) === "romm");
check("romm absolute url", detectHost({ gameUrl: "https://retro.example" + ROMM_URL, gameId: 7 }) === "romm");
check("romm id 0 still counts", detectHost({ gameUrl: ROMM_URL, gameId: 0 }) === "romm");
check("no id -> none", detectHost({ gameUrl: ROMM_URL }) === null);
check("other url -> none", detectHost({ gameUrl: "/games/psx/x.chd", gameId: 3 }) === null);
check("api without number -> none", detectHost({ gameUrl: "/api/roms/abc/content/x", gameId: 3 }) === null);
check("blob url -> none", detectHost({ gameUrl: "blob:https://x/1", gameId: 3 }) === null);
check("no url -> none", detectHost({}) === null);
check("EJS_host romm", detectHost({ host: "romm" }) === "romm");
check("EJS_host case", detectHost({ host: "RomM" }) === "romm");
check("EJS_host none turns detection off", detectHost({ host: "none", gameUrl: ROMM_URL, gameId: 1 }) === null);
check("EJS_host unknown -> none", detectHost({ host: "other", gameUrl: ROMM_URL, gameId: 1 }) === null);

// Gaseous Server game URLs (rom and rom group, API v1.0/v1.1)
const GASEOUS_URL = "/api/v1.1/Games/3/roms/5/Mortal%20Kombat%203%20(USA).zip";
check("gaseous rom url", detectHost({ gameUrl: GASEOUS_URL }) === "gaseous");
check("gaseous rom group url", detectHost({ gameUrl: "/api/v1.1/Games/12/romgroup/4/Final%20Fantasy%20VII.zip" }) === "gaseous");
check("gaseous v1.0 url", detectHost({ gameUrl: "https://gs.example/api/v1.0/Games/1/roms/2/x.chd" }) === "gaseous");
check("gaseous id not a number -> none", detectHost({ gameUrl: "/api/v1.1/Games/x/roms/2/y" }) === null);
check("EJS_host gaseous", detectHost({ host: "Gaseous" }) === "gaseous");
{
    const c = { gameUrl: GASEOUS_URL };
    const p = applyHostProfile(c);
    check("gaseous profile", p === HOST_PROFILES.gaseous);
    check("gaseous threads when needed", p.threadsWhenNeeded === true);
    check("gaseous store none", c.saveStorage === "none" && c.saveNotice === false && c.autoSaveState === false, c);
    check("gaseous no romm extras", !p.romInfo && !p.dosLaunch && !p.reloadForIsolation);
}

// Retrom game URLs: <api>/rest/file/<file id>, with the game id set
const RETROM_URL = "http://retrom.lan:5101/rest/file/42";
check("retrom file url", detectHost({ gameUrl: RETROM_URL, gameId: 7 }) === "retrom");
check("retrom relative url", detectHost({ gameUrl: "/api/rest/file/3", gameId: 1 }) === "retrom");
check("retrom url with query", detectHost({ gameUrl: "/rest/file/3?x=1", gameId: 1 }) === "retrom");
check("retrom no game id -> none", detectHost({ gameUrl: RETROM_URL }) === null);
check("retrom path after id -> none", detectHost({ gameUrl: "/rest/file/3/game.zip", gameId: 1 }) === null);
check("retrom id not a number -> none", detectHost({ gameUrl: "/rest/file/abc", gameId: 1 }) === null);
check("EJS_host retrom", detectHost({ host: "Retrom" }) === "retrom");
{
    const c = { gameUrl: RETROM_URL, gameId: 7, threads: true };
    const p = applyHostProfile(c);
    check("retrom profile", p === HOST_PROFILES.retrom);
    check("retrom store none", c.saveStorage === "none" && c.saveNotice === false && c.autoSaveState === false, c);
    check("retrom keeps host threads", c.threads === true && !p.threadsWhenNeeded);
    check("retrom no romm extras", !p.romInfo && !p.dosLaunch && !p.reloadForIsolation && !p.firmware);
    check("retrom restores by path", p.restoresByPath === true && !HOST_PROFILES.romm.restoresByPath && !HOST_PROFILES.gaseous.restoresByPath);
}

// linuxserver/emulatorjs frontend: relative user/<system>/roms/<file> URLs, saves stay in the browser
const LSIO_URL = "user/segaMD/roms/Mortal%20Kombat%203%20(USA).zip";
check("linuxserver rom url", detectHost({ gameUrl: LSIO_URL }) === "linuxserver");
check("linuxserver ./ url", detectHost({ gameUrl: "./user/psx/roms/Gex%20(USA).chd" }) === "linuxserver");
check("linuxserver absolute path -> none", detectHost({ gameUrl: "/user/psx/roms/x.chd" }) === null);
check("linuxserver other folder -> none", detectHost({ gameUrl: "user/psx/bios/scph1001.bin" }) === null);
check("linuxserver empty name -> none", detectHost({ gameUrl: "user/psx/roms/" }) === null);
check("EJS_host linuxserver", detectHost({ host: "LinuxServer" }) === "linuxserver");
check("EJS_host none beats linuxserver url", detectHost({ host: "none", gameUrl: LSIO_URL }) === null);
{
    const c = { gameUrl: LSIO_URL };
    const p = applyHostProfile(c);
    check("linuxserver profile", p === HOST_PROFILES.linuxserver);
    check("linuxserver keeps browser saves", c.saveStorage === undefined && c.saveNotice === undefined && !p.ownSaves, c);
    check("linuxserver starts on load", c.startOnLoad === true);
    check("linuxserver optional bios + legacy page", p.optionalBios === true && p.legacyPage === true && !HOST_PROFILES.romm.optionalBios);
    const c2 = { gameUrl: LSIO_URL, startOnLoad: false };
    applyHostProfile(c2);
    check("linuxserver keeps host startOnLoad", c2.startOnLoad === false);
    const c3 = { gameUrl: ROMM_URL, gameId: 1 };
    applyHostProfile(c3);
    check("romm doesn't start on load", c3.startOnLoad === undefined);
}
{
    const handlers = {};
    const saves = [];
    const enter = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const parent = { style: {}, getBoundingClientRect: () => ({ height: 45 }) };
    const ejs = {
        started: false, gameManager: { saveSaveFiles: () => saves.push(1) },
        frontend: { elements: { parent, bottomBar: { fullscreen: [enter] } } },
        on(ev, f) { (handlers[ev] = handlers[ev] || []).push(f); }
    };
    const backs = [];
    const win = { location: { hash: "#game" }, history: { back: () => backs.push(1) } };
    prepareLegacyPage(ejs, win);
    check("legacy page fills the window", parent.style.position === "fixed" && parent.style.height === "100%", parent.style);
    check("legacy page Module shim", typeof win.Module._cmd_savefiles === "function");
    win.Module._cmd_savefiles();
    check("shim doesn't save before start", saves.length === 0);
    ejs.started = true;
    win.Module._cmd_savefiles();
    check("shim saves after start", saves.length === 1);
    handlers.start.forEach((f) => f());
    check("fullscreen button tagged at start", enter.attrs["data-btn"] === "fullscreen");
    handlers.exit.forEach((f) => f());
    check("exit goes back from #game", backs.length === 1);
    win.location.hash = "#psx---0";
    handlers.exit.forEach((f) => f());
    check("exit after leaving #game doesn't go back again", backs.length === 1);
    const tall = { style: {}, getBoundingClientRect: () => ({ height: 600 }) };
    const own = { _cmd_savefiles() {} };
    const win2 = { Module: own, location: { hash: "" }, history: { back() {} } };
    prepareLegacyPage({ ...ejs, frontend: { elements: { parent: tall } } }, win2);
    check("sized player left alone", tall.style.position === undefined);
    check("existing Module kept", win2.Module === own);
    check("no window ok", prepareLegacyPage(ejs, null) === undefined);
}

// Save a host wrote back to an older player's path
{
    const T = "/data/saves/game1-1adcb4a7c7d7e7/PCSX-ReARMed/Gex (USA).srm";
    const stock = { path: "/data/saves/PCSX-ReARMed/1.srm", mtime: 2000 };
    check("stock path adopted", pickHostRestoredSave([stock], T, 1000) === stock.path);
    check("written before start ignored", pickHostRestoredSave([stock], T, 3000) === null);
    check("other extension ignored", pickHostRestoredSave([{ path: "/data/saves/PCSX-ReARMed/1.state", mtime: 2000 }], T, 1000) === null);
    check("extension case-insensitive", pickHostRestoredSave([{ path: "/data/saves/X/1.SRM", mtime: 2000 }], T, 1000) === "/data/saves/X/1.SRM");
    check("target itself ignored", pickHostRestoredSave([{ path: T, mtime: 2000 }], T, 1000) === null);
    check("newest wins", pickHostRestoredSave([stock, { path: "/data/saves/a.srm", mtime: 2500 }, { path: "/data/saves/b.srm", mtime: 1500 }], T, 1000) === "/data/saves/a.srm");
    check("older than core's own save ignored", pickHostRestoredSave([stock], T, 1000, 2500) === null);
    check("newer than core's own save adopted", pickHostRestoredSave([stock], T, 1000, 1500) === stock.path);
    check("relative host path adopted", pickHostRestoredSave([{ path: "/home/web_user/data/saves/Genesis Plus GX/Mortal Kombat 3 (USA).srm", mtime: 2000 }], "/data/saves/game2-0/Genesis Plus GX/Mortal Kombat 3 (USA).srm", 1000) !== null);
    check("no extension target: dotted names ignored", pickHostRestoredSave([{ path: "/data/saves/x.srm", mtime: 2000 }, { path: "/data/saves/nvram", mtime: 2000 }], "/data/saves/g-0/nvram2", 1000) === "/data/saves/nvram");
    check("bad input", pickHostRestoredSave(null, T, 0) === null && pickHostRestoredSave([stock], "", 0) === null);
}

// defaults
{
    const c = { gameUrl: ROMM_URL, gameId: 1 };
    const p = applyHostProfile(c);
    check("profile returned", p === HOST_PROFILES.romm);
    check("own saves", p.ownSaves === true);
    check("threads when needed", p.threadsWhenNeeded === true);
    check("store none", c.saveStorage === "none", c);
    check("notice off", c.saveNotice === false);
    check("auto state off", c.autoSaveState === false);
}
{
    const c = { gameUrl: ROMM_URL, gameId: 1, saveStorage: "local", saveNotice: true, autoSaveState: true };
    applyHostProfile(c);
    check("explicit store kept", c.saveStorage === "local");
    check("explicit notice kept", c.saveNotice === true);
    check("explicit auto state kept", c.autoSaveState === true);
}
{
    const c = { gameUrl: ROMM_URL, gameId: 1, storageUrl: "/saves" };
    applyHostProfile(c);
    check("REST store kept", c.saveStorage === undefined && c.storageUrl === "/saves");
}
{
    const c = { gameUrl: ROMM_URL, gameId: 1, storage: { get() {}, put() {} } };
    applyHostProfile(c);
    check("host store kept", c.saveStorage === undefined);
}
{
    const c = { gameUrl: "/games/x.zip" };
    check("no profile -> null", applyHostProfile(c) === null);
    check("no profile -> config untouched", Object.keys(c).length === 1);
}

// rom hints
{
    const h = romHints({ platform: "amiga-cd32", raHash: "abc" }, {});
    check("cd32 model", h.model === "CD32");
    check("cd32 no option", Object.keys(h.options).length === 0);
    check("raHash taken", h.raHash === "abc");
    const t = romHints({ platform: "commodore-cdtv" });
    check("cdtv model", t.model === "CDTV");
    check("cdtv option", t.options.puae_model_cd === "CDTV");
    check("host raHash wins", romHints({ platform: "psx", raHash: "abc" }, { raHash: "page" }).raHash === null);
    const p = romHints({ platform: "psx", raHash: null });
    check("psx no model", p.model === null && Object.keys(p.options).length === 0 && p.raHash === null);
    check("null rom", romHints(null).model === null);
}

// RomM rom record
{
    const calls = [];
    const fake = (body, ok = true, status = 200) => async (url, opts) => { calls.push({ url, opts }); return { ok, status, json: async () => body }; };
    const r = await rommRomInfo({ gameId: 1191, gameUrl: "https://retro.example/api/roms/1191/content/x.zip" }, fake({ platform_slug: "amiga-cd32", ra_hash: "h1", other: 1 }));
    check("record url", calls[0].url === "https://retro.example/api/roms/1191", calls[0].url);
    check("record cookie", calls[0].opts.credentials === "same-origin");
    check("record platform", r.platform === "amiga-cd32" && r.raHash === "h1", r);
    check("record no id", (await rommRomInfo({ gameUrl: "/x" }, fake({}))) === null);
    let threw = false;
    try { await rommRomInfo({ gameId: 1, gameUrl: "https://retro.example/a" }, fake({}, false, 403)); } catch (e) { threw = /403/.test(e.message); }
    check("record error", threw);
    check("romm profile has romInfo", typeof HOST_PROFILES.romm.romInfo === "function");
}

// RomM firmware list
{
    const calls = [];
    const list = [
        { id: 73, file_name: "iplrom.dat", missing_from_fs: false },
        { id: 76, file_name: "cgrom.dat", missing_from_fs: false },
        { id: 77, file_name: "gone.dat", missing_from_fs: true },
        { id: 78, file_name: "a b#.rom", missing_from_fs: false }
    ];
    const fake = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, json: async () => list }; };
    const cfg = { gameUrl: "https://retro.example/api/roms/9629/content/x.dim", biosUrl: "/api/firmware/73/content/iplrom.dat" };
    const urls = await rommFirmware(cfg, { platformId: 76 }, fake);
    check("firmware list url", calls[0].url === "https://retro.example/api/firmware?platform_id=76&missing=false", calls[0].url);
    check("firmware cookie", calls[0].opts.credentials === "same-origin");
    check("firmware skips given + missing", urls.length === 2 && urls[0] === "https://retro.example/api/firmware/76/content/cgrom.dat", urls);
    check("firmware name encoded", urls[1] === "https://retro.example/api/firmware/78/content/a%20b%23.rom", urls[1]);
    check("firmware no platform", (await rommFirmware(cfg, { platformId: null }, fake)).length === 0);
    check("firmware no rom", (await rommFirmware(cfg, null, fake)).length === 0);
    const r = await rommRomInfo({ gameId: 1, gameUrl: "https://retro.example/a" }, async () => ({ ok: true, json: async () => ({ platform_slug: "x", platform_id: 0 }) }));
    check("record platform id 0", r.platformId === 0);
}

// RomM seek index URL
{
    const fake = (body) => async () => ({ ok: true, status: 200, json: async () => body });
    const cfg = { gameId: 10068, gameUrl: "https://retro.example/api/roms/10068/content/Full%20Throttle%20(1995).zip" };
    const rom = await rommRomInfo(cfg, fake({ platform_slug: "dos", full_path: "roms/dos/Full Throttle (1995).zip", has_multiple_files: false }));
    check("record full path", rom.fullPath === "roms/dos/Full Throttle (1995).zip" && rom.multiFile === false, rom);
    const u = HOST_PROFILES.romm.seekIndexUrl;
    check("index url", u(cfg, rom) === "https://retro.example/emulatorstream/idx/roms/dos/Full%20Throttle%20(1995).zip.esidx", u(cfg, rom));
    check("index url own base", u({ ...cfg, seekIndexBase: "https://idx.example/x" }, rom) === "https://idx.example/x/roms/dos/Full%20Throttle%20(1995).zip.esidx");
    check("index url base off", u({ ...cfg, seekIndexBase: false }, rom) === null);
    check("index url multi-file rom", u(cfg, { ...rom, multiFile: true }) === null);
    check("index url not an archive", u(cfg, { ...rom, fullPath: "roms/psx/a.chd" }) === null);
    check("index url 7z + rar", u(cfg, { ...rom, fullPath: "roms/pce/a.7z" }) === "https://retro.example/emulatorstream/idx/roms/pce/a.7z.esidx" && u(cfg, { ...rom, fullPath: "roms/pce/b.RAR" }) === "https://retro.example/emulatorstream/idx/roms/pce/b.RAR.esidx");
    check("index url no record", u(cfg, null) === null);
    check("index url no path", u(cfg, { ...rom, fullPath: null }) === null);
    check("index url drops dot segments", u(cfg, { ...rom, fullPath: "roms/../dos/./a#b.zip" }) === "https://retro.example/emulatorstream/idx/roms/dos/a%23b.zip.esidx");
}

{
    check("romm syncs one save file", HOST_PROFILES.romm.singleSaveFile === true);
    check("pure path in core folder", pureZipPath("/data/saves/g/DOSBox-pure/DOOM (1993).srm") === "/data/saves/g/DOSBox-pure/DOOM (1993).pure.zip");
    check("pure path flat folder", pureZipPath("/data/saves/g/DOOM (1993).srm") === "/data/saves/g/DOSBox-pure/DOOM (1993).pure.zip");
    check("pure path empty", pureZipPath("") === null && pureZipPath(undefined) === null);
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const w = wrapPureSave(zip);
    check("wrap starts with magic", w.length === zip.length + PURE_SAVE_MAGIC.length && new TextDecoder().decode(w.subarray(0, 8)) === "ESPURE1\n");
    check("unwrap round trip", Buffer.from(unwrapPureSave(w)).equals(Buffer.from(zip)));
    check("unwrap plain srm", unwrapPureSave(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])) === null && unwrapPureSave(null) === null);
    // Small in-memory FS with the calls syncPureSave uses
    const files = new Map();
    const FS = { analyzePath: (p) => ({ exists: files.has(p) }), readFile: (p) => files.get(p) };
    let writes = 0;
    const write = (p, d) => { writes++; files.set(p, new Uint8Array(d)); };
    const srm = "/data/saves/g/DOSBox-pure/DOOM (1993).srm", pz = "/data/saves/g/DOSBox-pure/DOOM (1993).pure.zip";
    check("out with no zip does nothing", syncPureSave(FS, srm, "out", write) === false && writes === 0);
    files.set(pz, zip);
    check("out writes wrapped srm", syncPureSave(FS, srm, "out", write) === true && Buffer.from(files.get(srm)).equals(Buffer.from(w)));
    check("out unchanged skips write", syncPureSave(FS, srm, "out", write) === false && writes === 1);
    files.delete(pz);
    check("in restores zip", syncPureSave(FS, srm, "in", write) === true && Buffer.from(files.get(pz)).equals(Buffer.from(zip)));
    check("in unchanged skips write", syncPureSave(FS, srm, "in", write) === false && writes === 2);
    files.set(srm, new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9, 9]));
    check("in ignores a plain srm", syncPureSave(FS, srm, "in", write) === false && Buffer.from(files.get(pz)).equals(Buffer.from(zip)));
}

{
    // PrBoom slot files through one save file
    check("dsg folder", dsgFolderPath("/data/saves/g/PrBoom/DOOM2.dsg") === "/data/saves/g/PrBoom/DOOM2" && dsgFolderPath("/a.b/c") === "/a.b/c.d" && dsgFolderPath("") === null);
    const a = new Uint8Array([1, 2, 3]), b = new Uint8Array(70000).fill(7);
    const bundle = packDsgSaves([{ name: "prbmsav0.dsg", data: a }, { name: "prbmsav3.dsg", data: b }]);
    check("dsg bundle magic", new TextDecoder().decode(bundle.subarray(0, 7)) === "ESDSG1\n" && bundle.length === 7 + 2 * (6 + 12) + 3 + 70000);
    const back = unpackDsgSaves(bundle);
    check("dsg round trip", back && back.length === 2 && back[0].name === "prbmsav0.dsg" && Buffer.from(back[1].data).equals(Buffer.from(b)));
    check("dsg empty bundle", unpackDsgSaves(DSG_SAVE_MAGIC).length === 0);
    check("dsg rejects plain, cut, null", unpackDsgSaves(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])) === null && unpackDsgSaves(bundle.subarray(0, bundle.length - 1)) === null && unpackDsgSaves(null) === null);
    const evil = packDsgSaves([{ name: "../../x.dsg", data: a }]);
    check("dsg rejects path names", unpackDsgSaves(evil) === null);
    const files = new Map();
    const dirs = new Set(["/s/PrBoom/DOOM2"]);
    const FS = {
        analyzePath: (p) => ({ exists: files.has(p) || dirs.has(p) }),
        readFile: (p) => files.get(p),
        readdir: (d) => [".", ".."].concat([...files.keys()].filter((p) => p.startsWith(d + "/")).map((p) => p.slice(d.length + 1))),
        stat: (p) => ({ mode: files.has(p) ? 1 : 2 }),
        isFile: (m) => m === 1
    };
    let writes = 0;
    const write = (p, d) => { writes++; files.set(p, new Uint8Array(d)); };
    const save = "/s/PrBoom/DOOM2.dsg";
    check("dsg out with no slots does nothing", syncDsgSaves(FS, save, "out", write) === false && writes === 0);
    files.set("/s/PrBoom/DOOM2/prbmsav3.dsg", b);
    files.set("/s/PrBoom/DOOM2/prbmsav0.dsg", a);
    files.set("/s/PrBoom/DOOM2/notes.txt", a);
    check("dsg out packs slots in name order", syncDsgSaves(FS, save, "out", write) === true && Buffer.from(files.get(save)).equals(Buffer.from(bundle)));
    check("dsg out unchanged skips write", syncDsgSaves(FS, save, "out", write) === false && writes === 1);
    files.delete("/s/PrBoom/DOOM2/prbmsav0.dsg");
    files.set("/s/PrBoom/DOOM2/prbmsav3.dsg", a);
    files.set("/s/PrBoom/DOOM2/prbmsav5.dsg", b);
    check("dsg in restores and overwrites", syncDsgSaves(FS, save, "in", write) === true && Buffer.from(files.get("/s/PrBoom/DOOM2/prbmsav0.dsg")).equals(Buffer.from(a)) && Buffer.from(files.get("/s/PrBoom/DOOM2/prbmsav3.dsg")).equals(Buffer.from(b)));
    check("dsg in keeps other slots", files.has("/s/PrBoom/DOOM2/prbmsav5.dsg"));
    const w0 = writes;
    check("dsg in unchanged skips write", syncDsgSaves(FS, save, "in", write) === false && writes === w0);
    files.set(save, new Uint8Array([9, 9, 9]));
    check("dsg in ignores a foreign save", syncDsgSaves(FS, save, "in", write) === false);

    check("zds folder", zdsFolderPath("/data/saves/g/UZDoom/DOOM2.srm") === "/data/saves/g/UZDoom/uzdoom/savegames" && zdsFolderPath("") === null);
    const zsave = "/s/UZDoom/DOOM2.srm";
    const zdir = "/s/UZDoom/uzdoom/savegames";
    dirs.add(zdir);
    check("zds out with no saves does nothing", syncDsgSaves(FS, zsave, "out", write, "uzdoom") === false);
    files.set(zdir + "/save1.zds", b);
    files.set(zdir + "/auto0.zds", a);
    files.set("/s/UZDoom/uzdoom/uzdoom.ini", a);
    const zbundle = packDsgSaves([{ name: "auto0.zds", data: a }, { name: "save1.zds", data: b }]);
    check("zds out packs savegames only", syncDsgSaves(FS, zsave, "out", write, "uzdoom") === true && Buffer.from(files.get(zsave)).equals(Buffer.from(zbundle)));
    files.delete(zdir + "/auto0.zds");
    files.set(zdir + "/save1.zds", a);
    check("zds in restores", syncDsgSaves(FS, zsave, "in", write, "uzdoom") === true && Buffer.from(files.get(zdir + "/auto0.zds")).equals(Buffer.from(a)) && Buffer.from(files.get(zdir + "/save1.zds")).equals(Buffer.from(b)));
    files.set(zsave, packDsgSaves([{ name: "prbmsav0.dsg", data: a }]));
    const w1 = writes;
    check("zds in skips other extensions", syncDsgSaves(FS, zsave, "in", write, "uzdoom") === false && writes === w1 && !files.has(zdir + "/prbmsav0.dsg"));
    check("unknown core does nothing", syncDsgSaves(FS, zsave, "out", write, "fceumm") === false);
}

{
    const cfg = { gameUrl: "https://retro.example/api/roms/10063/content/DOOM.zip", gameId: 10063 };
    const record = { platform_slug: "dos", full_path: "roms/dos/DOOM.zip", user_saves: [
        { id: 3, emulator: "dosbox_pure", updated_at: "2026-12-26T10:00:00+00:00", download_path: "/api/saves/3/content?name=a" },
        { id: 7, emulator: "dosbox_pure", updated_at: "2026-12-26T12:00:00+00:00", download_path: "/api/saves/7/content?name=b" },
        { id: 9, emulator: "genesis_plus_gx", updated_at: "2026-12-27T00:00:00+00:00", download_path: "/api/saves/9/content" },
        { id: 11, emulator: "dosbox_pure", updated_at: "2026-12-28T00:00:00+00:00" }
    ] };
    const json = (body) => async () => ({ ok: true, status: 200, json: async () => body });
    const rom = await rommRomInfo(cfg, json(record));
    check("record saves kept", rom.saves.length === 3 && rom.saves[1].id === 7, rom.saves);
    check("newest core save", newestCoreSave(rom, "dosbox_pure").id === 7);
    check("newest core save none", newestCoreSave(rom, "puae") === null && newestCoreSave(null, "dosbox_pure") === null);
    check("romm has pureSave", HOST_PROFILES.romm.pureSave === rommPureSave);
    const zip = new Uint8Array([0x50, 0x4b, 5, 6]);
    let asked = null;
    const bytes = (body, status = 200) => async (url) => { asked = url; return { ok: status === 200, status, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }; };
    const got = await rommPureSave(cfg, rom, bytes(wrapPureSave(zip)));
    check("pure save fetched + unwrapped", got && Buffer.from(got).equals(Buffer.from(zip)) && asked === "https://retro.example/api/saves/7/content?name=b", asked);
    check("pure save plain bytes ignored", (await rommPureSave(cfg, rom, bytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])))) === null);
    check("pure save no saves", (await rommPureSave(cfg, { saves: [] }, bytes(wrapPureSave(zip)))) === null);
    let threw = false;
    try { await rommPureSave(cfg, rom, bytes(zip, 500)); } catch (e) { threw = /500/.test(e.message); }
    check("pure save http error throws", threw);
    const other = { saves: [{ id: 1, emulator: "dosbox_pure", updatedAt: "x", downloadPath: "https://evil.example/a" }] };
    check("pure save other origin refused", (await rommPureSave(cfg, other, bytes(wrapPureSave(zip)))) === null);
}

// one reload for cross-origin isolation
{
    const fakeWin = (o = {}) => {
        const data = new Map();
        const w = {
            isSecureContext: true, crossOriginIsolated: false, reloads: 0,
            location: { pathname: "/rom/1191/ejs", search: "", reload() { w.reloads++; } },
            sessionStorage: { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) },
            ...o
        };
        return w;
    };
    check("romm profile reloads for isolation", HOST_PROFILES.romm.reloadForIsolation === true);
    const w = fakeWin();
    check("first call reloads", reloadForIsolation(w) === true && w.reloads === 1);
    check("second call on same page gives up", reloadForIsolation(w) === false && w.reloads === 1);
    check("guard cleared after giving up", reloadForIsolation(w) === true && w.reloads === 2);
    const w2 = fakeWin();
    reloadForIsolation(w2);
    clearIsolationReload(w2);
    check("cleared guard allows a later reload", reloadForIsolation(w2) === true && w2.reloads === 2);
    const w3 = fakeWin();
    reloadForIsolation(w3);
    w3.location.pathname = "/rom/6/ejs";
    check("other page reloads again", reloadForIsolation(w3) === true && w3.reloads === 2);
    check("insecure page never reloads", reloadForIsolation(fakeWin({ isSecureContext: false })) === false);
    check("isolated page never reloads", reloadForIsolation(fakeWin({ crossOriginIsolated: true })) === false);
    const blocked = fakeWin();
    Object.defineProperty(blocked, "sessionStorage", { get() { throw new Error("blocked"); } });
    check("blocked storage never reloads", reloadForIsolation(blocked) === false && blocked.reloads === 0);
    check("no window", reloadForIsolation(null) === false);
}

// RomM exit: Quit button found by its icon, game page from the player path, quit syncs the save then clicks
{
    const el = (d) => ({ getAttribute: (k) => (k === "d" ? d : null) });
    const button = (paths) => ({ clicked: 0, querySelectorAll: () => paths.map(el), click() { this.clicked++; } });
    const other = button(["M0 0 L1 1"]), ours = button(["M 9.999939 12 L 21 12"]), rommQuitBtn = button(["M 14 7", "M 9.999939 12 L 21 12 M 21 12"]);
    const doc = { querySelector: (s) => (s === ".ejs_menu_bar" ? { querySelectorAll: () => [other, ours, rommQuitBtn] } : null) };
    check("romm quit button found (last)", findRommQuitButton(doc) === rommQuitBtn);
    check("romm quit button skips ours", findRommQuitButton({ querySelector: () => ({ querySelectorAll: () => [rommQuitBtn, ours] }) }, [ours]) === rommQuitBtn);
    check("romm quit button only ours", findRommQuitButton({ querySelector: () => ({ querySelectorAll: () => [other, ours] }) }, [ours]) === null);
    check("romm quit button missing", findRommQuitButton({ querySelector: () => null }) === null && findRommQuitButton(null) === null);
    check("romm exit url", rommExitUrl({ location: { pathname: "/rom/1234/ejs" } }) === "/rom/1234");
    check("romm exit url slash", rommExitUrl({ location: { pathname: "/sub/rom/77/ejs/" } }) === "/sub/rom/77");
    check("romm exit url other page", rommExitUrl({ location: { pathname: "/play/1" } }) === null);
    let saved = 0;
    const ejs = { started: true, gameManager: { saveSaveFiles: () => saved++ }, frontend: { elements: { bottomBar: { exit: [ours] } } } };
    check("romm quit clicks", rommQuit(ejs, doc) === true && rommQuitBtn.clicked === 1 && ours.clicked === 0 && saved === 1);
    check("romm quit without button", rommQuit(ejs, { querySelector: () => null }) === false && saved === 1);
    check("romm profile hooks", HOST_PROFILES.romm.quit === rommQuit && HOST_PROFILES.romm.exitUrl === rommExitUrl);
}

// RomM doomIwads: IWADs from the platform's firmware and base-game roms
{
    // Zip with stub local data and a real central directory + end record
    const makeZip = (names, { comment = 0, pad = 0 } = {}) => {
        const enc = new TextEncoder();
        const cds = names.map((n) => {
            const nb = enc.encode(n), e = new Uint8Array(46 + nb.length), v = new DataView(e.buffer);
            v.setUint32(0, 0x02014b50, true); v.setUint16(28, nb.length, true); e.set(nb, 46);
            return e;
        });
        const cdSize = cds.reduce((s, e) => s + e.length, 0);
        const out = new Uint8Array(pad + cdSize + 22 + comment);
        let p = pad;
        for (const e of cds) { out.set(e, p); p += e.length; }
        const v = new DataView(out.buffer);
        v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, names.length, true); v.setUint16(p + 10, names.length, true);
        v.setUint32(p + 12, cdSize, true); v.setUint32(p + 16, pad, true); v.setUint16(p + 20, comment, true);
        return out;
    };
    const wadHead = (id) => { const b = new Uint8Array(12); b.set(new TextEncoder().encode(id)); return b; };
    const files = {}, hits = [];
    const fake = async (url, opts = {}) => {
        const u = new URL(url);
        hits.push(u.pathname + u.search);
        const range = opts.headers && opts.headers.Range;
        const body = files[decodeURIComponent(u.pathname)];
        if (body !== undefined && !(body instanceof Uint8Array)) return { ok: true, status: 200, json: async () => body };
        if (!body) return { ok: false, status: 404, json: async () => ({}) };
        if (!range || body.noRange) return { ok: true, status: 200, arrayBuffer: async () => body.slice().buffer };
        const [, a, z] = /bytes=(\d+)-(\d+)/.exec(range).map(Number);
        return { ok: true, status: 206, headers: { get: (k) => (/^content-range$/i.test(k) ? `bytes ${a}-${z}/${body.length}` : null) }, arrayBuffer: async () => body.slice(a, z + 1).buffer };
    };
    const O = "https://retro.example";
    const z1 = makeZip(["DOOM2.WAD", "readme.txt"]);
    check("zip members", JSON.stringify(await zipMemberNames(O + "/z1", z1.length, async (u, o) => { files["/z1"] = z1; return fake(u, o); })) === '["DOOM2.WAD","readme.txt"]');
    const z2 = makeZip(["sub/TNT.WAD"], { comment: 65535, pad: 5000 });
    files["/z2"] = z2;
    hits.length = 0;
    check("zip members, central dir before the tail", JSON.stringify(await zipMemberNames(O + "/z2", z2.length, fake)) === '["sub/TNT.WAD"]' && hits.length === 2, hits);
    files["/z3"] = new Uint8Array(100);
    check("zip without end record", (await zipMemberNames(O + "/z3", 100, fake)) === null);
    const nr = makeZip(["DOOM2.WAD"]); nr.noRange = true; files["/z4"] = nr;
    let threw = false;
    try { await zipMemberNames(O + "/z4", nr.length, fake); } catch (e) { threw = true; }
    check("zip without Range throws", threw);

    files["/w/DOOM V1.9.WAD"] = wadHead("IWAD");
    files["/w/nerve.wad"] = wadHead("PWAD");
    check("plain iwad kind", (await rommRomIwadKind(O + "/w/DOOM%20V1.9.WAD", { fs_name: "DOOM V1.9.WAD" }, fake)) === "doom");
    check("plain pwad -> null", (await rommRomIwadKind(O + "/w/nerve.wad", { fs_name: "nerve.wad" }, fake)) === null);
    files["/w/hx.zip"] = makeZip(["HEXEN.WAD"]);
    check("zip iwad kind from member", (await rommRomIwadKind(O + "/w/hx.zip", { fs_name: "Hexen.zip", fs_size_bytes: files["/w/hx.zip"].length }, fake)) === "hexen");
    check("zip without size -> null", (await rommRomIwadKind(O + "/w/hx.zip", { fs_name: "Hexen.zip" }, fake)) === null);
    check("other type -> null", (await rommRomIwadKind(O + "/w/x.7z", { fs_name: "x.7z", fs_size_bytes: 9 }, fake)) === null);

    // Platform 85: the game is NRFTL (id 2); firmware has DOOM2.WAD
    const content = (id, name) => "/api/roms/" + id + "/content/" + name;
    const roms = [
        { id: 1, fs_name: "Doom II - Hell on Earth.zip", body: makeZip(["DOOM2.WAD"]) },
        { id: 2, fs_name: "Doom II - No Rest for the Living.zip", body: makeZip(["NERVE.WAD"]) },
        { id: 3, fs_name: "DOOM V1.2.WAD", body: wadHead("IWAD") },
        { id: 4, fs_name: "Ultimate Doom, The.zip", body: makeZip(["DOOM.WAD"]) },
        { id: 5, fs_name: "Hexen - Beyond Heretic.zip", body: makeZip(["HEXEN.WAD"]) },
        { id: 6, fs_name: "Final Doom - Evilution.zip", noRange: true, body: makeZip(["TNT.WAD"]) },
        { id: 7, fs_name: "batman.zip", body: makeZip(["BATMAN.WAD"]) },
        { id: 8, fs_name: "Master Levels for Doom II.zip", body: makeZip(["TEETH.WAD", "MANOR.WAD"]) }
    ];
    for (const r of roms) {
        if (r.noRange) r.body.noRange = true;
        files[content(r.id, r.fs_name)] = r.body;
        r.fs_size_bytes = r.body.length; r.updated_at = "2026-12-30";
    }
    files["/api/roms"] = { items: roms.map(({ body, noRange, ...r }) => r), total: roms.length };
    files["/api/firmware"] = [{ id: 9, file_name: "doom2.wad" }, { id: 10, file_name: "notes.txt" }];
    const store = { m: new Map(), getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }, setItem(k, v) { this.m.set(k, v); } };
    const cfg = { gameUrl: O + "/api/roms/2/content/x.zip", gameId: 2 };
    hits.length = 0;
    const got = await rommDoomIwads(cfg, { platformId: 85 }, fake, store);
    check("doomIwads firmware first", got.doom2 === O + "/api/firmware/9/content/doom2.wad", got);
    check("doomIwads ultimate before v1.2", got.doom === O + "/api/roms/4/content/Ultimate%20Doom%2C%20The.zip", got);
    check("doomIwads hexen from zip member", got.hexen === O + "/api/roms/5/content/Hexen%20-%20Beyond%20Heretic.zip", got);
    check("doomIwads no Range -> skipped", !("tnt" in got), got);
    check("doomIwads only iwad kinds", JSON.stringify(Object.keys(got).sort()) === '["doom","doom2","hexen"]', got);
    check("doomIwads own rom never probed", !hits.some((h) => h.startsWith("/api/roms/2/")), hits);
    check("doomIwads name filter skips batman", !hits.some((h) => h.startsWith("/api/roms/7/")), hits);
    check("doomIwads list asks the platform", hits.includes("/api/roms?platform_ids=85&limit=500"), hits);
    hits.length = 0;
    const again = await rommDoomIwads(cfg, { platformId: 85 }, fake, store);
    // Failed probes (rom 6) aren't cached, so they're tried again
    const probes = () => hits.filter((h) => /^\/api\/roms\/\d+\/content/.test(h) && !h.startsWith("/api/roms/6/"));
    check("doomIwads cache hit", JSON.stringify(again) === JSON.stringify(got) && probes().length === 0 && hits.some((h) => h.startsWith("/api/roms/6/")), hits);
    files["/api/roms"].items.find((r) => r.id === 4).updated_at = "2026-12-31";
    hits.length = 0;
    await rommDoomIwads(cfg, { platformId: 85 }, fake, store);
    check("doomIwads cache redone on change", probes().length > 0 && probes().every((h) => h.startsWith("/api/roms/4/")), hits);
    check("doomIwads no platform", JSON.stringify(await rommDoomIwads(cfg, { platformId: null }, fake, store)) === "{}");
    files["/api/firmware"] = [];
    const noFw = await rommDoomIwads({ ...cfg, gameId: 99 }, { platformId: 85 }, fake, null);
    check("doomIwads rom iwad without firmware", noFw.doom2 === O + "/api/roms/1/content/Doom%20II%20-%20Hell%20on%20Earth.zip", noFw);
    check("romm profile doomIwads hook", HOST_PROFILES.romm.doomIwads === rommDoomIwads);

    // linuxserver: the add-on's own game list, files under user/<path>/roms/ (relative to the frontend page)
    const L = (p) => "/user/" + p;
    files[L("doom/roms/Doom II - Hell on Earth.zip")] = makeZip(["DOOM2.WAD"]);
    files[L("doom/roms/Doom II - No Rest for the Living.zip")] = makeZip(["NERVE.WAD"]);
    files[L("doom/roms/DOOM V1.2.wad")] = wadHead("IWAD");
    files[L("doom/roms/Ultimate Doom #1.zip")] = makeZip(["DOOM.WAD"]);
    files[L("iwads/roms/Final Doom - Evilution.zip")] = makeZip(["TNT.WAD"]);
    files[L("doom/roms/Heretic.wad")] = wadHead("PWAD");
    files[L("config/doom.json")] = { defaults: { path: "doom", rom_extension: ".zip", emulator: "doom" }, items: {
        "Doom II - Hell on Earth": {}, "Doom II - No Rest for the Living": {}, "DOOM V1.2": { rom_extension: ".wad" },
        "Ultimate Doom #1": {}, "Final Doom - Evilution": { path: "iwads" }, Heretic: { rom_extension: ".wad" },
        batman: {}, "Doom 3": { rom_extension: ".pk4" } } };
    const lfake = (url, o) => fake(new URL(url, O + "/").href, o);
    const lcfg = { gameUrl: encodeURI("user/doom/roms/Doom II - No Rest for the Living.zip") };
    hits.length = 0;
    const ls = await linuxserverDoomIwads(lcfg, null, lfake, { location: { hash: "#game" } });
    check("linuxserver doomIwads zip member", ls.doom2 === "user/doom/roms/Doom%20II%20-%20Hell%20on%20Earth.zip", ls);
    check("linuxserver doomIwads ultimate first, # escaped", ls.doom === "user/doom/roms/Ultimate%20Doom%20%231.zip", ls);
    check("linuxserver doomIwads item path", ls.tnt === "user/iwads/roms/Final%20Doom%20-%20Evilution.zip", ls);
    check("linuxserver doomIwads PWAD named Heretic skipped", !("heretic" in ls), ls);
    check("linuxserver doomIwads own game + non-IWAD names not probed", !hits.some((h) => /No%20Rest|No Rest|batman|Doom%203/.test(h)), hits);
    check("linuxserver doomIwads reads the add-on's list", hits[0] === "/user/config/doom.json", hits);
    files[L("config/mydoom.json")] = files[L("config/doom.json")];
    hits.length = 0;
    await linuxserverDoomIwads(lcfg, null, lfake, { location: { hash: "#mydoom---3" } });
    check("linuxserver doomIwads list from the page hash", hits[0] === "/user/config/mydoom.json", hits);
    check("linuxserver doomIwads no list -> {}", JSON.stringify(await linuxserverDoomIwads({ gameUrl: "user/x/roms/a.wad" }, null, lfake, null)) === "{}");
    check("linuxserver doomIwads other URL -> {}", JSON.stringify(await linuxserverDoomIwads({ gameUrl: "/games/a.wad" }, null, lfake, null)) === "{}");
    check("linuxserver profile doomIwads hook", HOST_PROFILES.linuxserver.doomIwads === linuxserverDoomIwads);
}

// ---- RomM: a remembered "prboom" moves to UZDoom once
{
    const mk = (o) => { const m = new Map(Object.entries(o)); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m }; };
    const s1 = mk({ "user:1:player:doom:core": "prboom", "player:42:core": "prboom", "player:snes:core": "snes9x", "ejs-7-settings": JSON.stringify({ settings: { retroarch_core: "prboom", x: 1 } }) });
    const c1 = { system: "prboom" };
    check("doom migrate: switched", rommDoomCoreMigration(c1, s1) === true && c1.system === "uzdoom");
    check("doom migrate: keys", s1.getItem("user:1:player:doom:core") === "uzdoom" && s1.getItem("player:42:core") === "uzdoom" && s1.getItem("player:snes:core") === "snes9x");
    check("doom migrate: player setting", JSON.parse(s1.getItem("ejs-7-settings")).settings.retroarch_core === "uzdoom" && JSON.parse(s1.getItem("ejs-7-settings")).settings.x === 1);
    check("doom migrate: flag", s1.getItem(DOOM_CORE_MIGRATED) === "1");
    s1.setItem("user:1:player:doom:core", "prboom");
    const c2 = { system: "prboom" };
    check("doom migrate: only once (later PrBoom pick stays)", rommDoomCoreMigration(c2, s1) === false && c2.system === "prboom" && s1.getItem("user:1:player:doom:core") === "prboom");
    const s3 = mk({ "player:snes:core": "snes9x" });
    check("doom migrate: other system untouched", rommDoomCoreMigration({ system: "snes9x" }, s3) === false && s3.getItem(DOOM_CORE_MIGRATED) === null);
    const s4 = mk({});
    const c4 = { system: "prboom" };
    check("doom migrate: nothing remembered", rommDoomCoreMigration(c4, s4) === false && c4.system === "prboom");
    check("doom migrate: no storage", rommDoomCoreMigration({ system: "prboom" }, null) === false);
}
console.log(`test-hostprofile: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
