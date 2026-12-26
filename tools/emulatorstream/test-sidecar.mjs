#!/usr/bin/env node
// Unit tests for sidecar lookups on any host (data/src/sidecar.js).
// node tools/emulatorstream/test-sidecar.mjs
import { libraryPath, sidecarUrl, seekIndexSidecar, dosLaunchSidecar, fetchSidecarJson } from "../../data/src/sidecar.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

globalThis.location = { href: "https://games.example/play/index.html?g=1" };
const RA = "/games/dos/Red Alert (1996).zip";
const RA_ENC = "dos/Red%20Alert%20(1996).zip";

// library path
check("whole path without base", libraryPath({ gameUrl: RA }) === "games/" + RA_ENC, libraryPath({ gameUrl: RA }));
check("base cut", libraryPath({ gameUrl: RA, libraryBase: "/games/" }) === RA_ENC);
check("base without slash", libraryPath({ gameUrl: RA, libraryBase: "/games" }) === RA_ENC);
check("absolute base same origin", libraryPath({ gameUrl: RA, libraryBase: "https://games.example/games/" }) === RA_ENC);
check("base other origin -> whole path", libraryPath({ gameUrl: RA, libraryBase: "https://cdn.example/games/" }) === "games/" + RA_ENC);
check("game not under base -> whole path", libraryPath({ gameUrl: RA, libraryBase: "/other/" }) === "games/" + RA_ENC);
check("base is a name prefix only", libraryPath({ gameUrl: "/gamesx/a.zip", libraryBase: "/games" }) === "gamesx/a.zip");
check("relative game url", libraryPath({ gameUrl: "roms/a.zip" }) === "play/roms/a.zip");
check("relative base", libraryPath({ gameUrl: "roms/dos/a.zip", libraryBase: "roms/" }) === "dos/a.zip");
check("query dropped", libraryPath({ gameUrl: RA + "?token=x#y", libraryBase: "/games/" }) === RA_ENC);
check("dot segments resolved", libraryPath({ gameUrl: "/games/dos/../../etc/a.zip", libraryBase: "/games/" }) === "etc/a.zip");
check("cross-origin game", libraryPath({ gameUrl: "https://cdn.example/lib/dos/a.zip", libraryBase: "https://cdn.example/lib/" }) === "dos/a.zip");
check("blob url -> null", libraryPath({ gameUrl: "blob:https://games.example/1" }) === null);
check("data url -> null", libraryPath({ gameUrl: "data:application/zip;base64,AA" }) === null);
check("File object -> null", libraryPath({ gameUrl: { name: "a.zip" } }) === null);
check("no url -> null", libraryPath({}) === null);
check("base is the game -> null", libraryPath({ gameUrl: "/games/", libraryBase: "/games/" }) === null);

// sidecar URL
const cfg = { gameUrl: RA, libraryBase: "/games/" };
check("index url", sidecarUrl(cfg, "/extras/idx/", ".esidx") === "https://games.example/extras/idx/" + RA_ENC + ".esidx");
check("base without slash", sidecarUrl(cfg, "/extras/idx", ".esidx") === "https://games.example/extras/idx/" + RA_ENC + ".esidx");
check("relative base", sidecarUrl(cfg, "idx/", ".esidx") === "https://games.example/play/idx/" + RA_ENC + ".esidx");
check("other origin base", sidecarUrl(cfg, "https://idx.example:3000/emulatorstream/idx/", ".esidx") === "https://idx.example:3000/emulatorstream/idx/" + RA_ENC + ".esidx");
check("not a zip -> null", sidecarUrl({ gameUrl: "/games/psx/a.chd" }, "/idx/", ".esidx") === null);
check("ZIP upper case", sidecarUrl({ gameUrl: "/g/A.ZIP", libraryBase: "/g/" }, "/i/", ".esidx") === "https://games.example/i/A.ZIP.esidx");
check("empty base -> null", sidecarUrl(cfg, "", ".esidx") === null);
check("false base -> null", sidecarUrl(cfg, false, ".esidx") === null);
check("only=null allows any file", sidecarUrl({ gameUrl: "/g/a.chd", libraryBase: "/g/" }, "/i/", ".json", null) === "https://games.example/i/a.chd.json");

// seek index rule
check("index unset -> standard", seekIndexSidecar(cfg) === undefined);
check("index false -> none", seekIndexSidecar({ ...cfg, seekIndexBase: false }) === null);
check("index empty string -> standard", seekIndexSidecar({ ...cfg, seekIndexBase: "" }) === undefined);
check("index base", seekIndexSidecar({ ...cfg, seekIndexBase: "/idx/" }) === "https://games.example/idx/" + RA_ENC + ".esidx");
check("index base, not zip -> none", seekIndexSidecar({ gameUrl: "/g/a.chd", seekIndexBase: "/idx/" }) === null);
check("index base, blob -> none", seekIndexSidecar({ gameUrl: "blob:x", seekIndexBase: "/idx/" }) === null);
check("index non-string -> standard", seekIndexSidecar({ ...cfg, seekIndexBase: 5 }) === undefined);

// hint rule
check("hint unset -> none", dosLaunchSidecar(cfg) === null);
check("hint false -> none", dosLaunchSidecar({ ...cfg, dosLaunchBase: false }) === null);
check("hint base", dosLaunchSidecar({ ...cfg, dosLaunchBase: "/hints/" }) === "https://games.example/hints/" + RA_ENC + ".json");
check("hint base no library base", dosLaunchSidecar({ gameUrl: RA, dosLaunchBase: "/hints/" }) === "https://games.example/hints/games/" + RA_ENC + ".json");

// fetch
{
    let asked = null;
    const hint = await fetchSidecarJson("https://games.example/h/a.zip.json", {}, async (u, o) => { asked = { u, o }; return { ok: true, status: 200, json: async () => ({ run: "C:\\A.EXE" }) }; });
    check("fetch returns json", hint && hint.run === "C:\\A.EXE");
    check("fetch no-store", asked.o.cache === "no-store");
    check("fetch same-origin default", asked.o.credentials === "same-origin");
    check("fetch no headers default", Object.keys(asked.o.headers).length === 0);
    await fetchSidecarJson("https://games.example/h/a.zip.json", { headers: { Authorization: "Bearer t" }, credentials: "include" }, async (u, o) => { asked = { u, o }; return { ok: true, status: 200, json: async () => ({}) }; });
    check("fetch passes auth", asked.o.headers.Authorization === "Bearer t" && asked.o.credentials === "include");
    check("404 -> null", (await fetchSidecarJson("u", {}, async () => ({ ok: false, status: 404 }))) === null);
    let threw = false;
    try { await fetchSidecarJson("u", {}, async () => ({ ok: false, status: 500 })); } catch (e) { threw = /500/.test(e.message); }
    check("500 throws", threw);
    check("no url -> null, no fetch", (await fetchSidecarJson(null, {}, async () => { throw new Error("fetched"); })) === null);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
