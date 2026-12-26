#!/usr/bin/env node
// Unit tests for host profiles (data/src/hostprofile.js).
// node tools/emulatorstream/test-hostprofile.mjs
import { detectHost, applyHostProfile, HOST_PROFILES, romHints, rommRomInfo, rommFirmware } from "../../data/src/hostprofile.js";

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
    check("index url not a zip", u(cfg, { ...rom, fullPath: "roms/psx/a.chd" }) === null);
    check("index url no record", u(cfg, null) === null);
    check("index url no path", u(cfg, { ...rom, fullPath: null }) === null);
    check("index url drops dot segments", u(cfg, { ...rom, fullPath: "roms/../dos/./a#b.zip" }) === "https://retro.example/emulatorstream/idx/roms/dos/a%23b.zip.esidx");
}

console.log(`test-hostprofile: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
