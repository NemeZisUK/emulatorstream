#!/usr/bin/env node
// Unit tests for the EmulatorJS 4.2 member forwarding (data/src/legacyapi.js).
// node tools/emulatorstream/test-legacyapi.mjs
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { LEGACY_FRONTEND_MEMBERS, forwardLegacyMembers } from "../../data/src/legacyapi.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

class Front {
    constructor() { this.settings = { "ff-ratio": "3.0" }; this.controlMenu = { kind: "menu" }; this.calls = []; }
    changeSettingOption(k, v) { this.calls.push([k, v]); this.settings[k] = v; return this; }
}
class Emu {
    constructor() { this.paused = true; }
    pause() { return "own"; }
}

{
    const front = new Front();
    const emu = new Emu();
    emu.frontend = front;
    const added = forwardLegacyMembers(emu, () => emu.frontend, ["settings", "controlMenu", "changeSettingOption", "paused", "pause", "missingLang"]);
    check("own members not forwarded", !added.includes("paused") && !added.includes("pause"), added);
    check("forwarded names", added.join() === "settings,controlMenu,changeSettingOption,missingLang", added);
    check("field read", emu.settings === front.settings && emu.controlMenu === front.controlMenu);
    check("own method kept", emu.pause() === "own");
    const ret = emu.changeSettingOption("ff-ratio", "4.0");
    check("method bound to frontend", ret === front && front.calls.length === 1 && front.settings["ff-ratio"] === "4.0");
    check("undefined on frontend", emu.missingLang === undefined && "missingLang" in emu);
    check("not enumerable", !Object.keys(emu).includes("settings"));
    emu.frontend = new Front();
    check("follows a replaced frontend", emu.controlMenu === emu.frontend.controlMenu);
    emu.settings = { own: true };
    check("assignment makes own property", emu.settings.own === true && emu.frontend.settings.own === undefined);
    check("assigned property enumerable", Object.keys(emu).includes("settings"));
    emu.frontend = null;
    check("no frontend -> undefined", emu.controlMenu === undefined);
}

{
    const emu = {};
    const added = forwardLegacyMembers(emu, () => new Front());
    check("default list used", added.length === LEGACY_FRONTEND_MEMBERS.length);
    check("Retrom's members covered", ["changeSettingOption", "controlMenu", "checkGamepadInputs", "settings", "elements"].every((k) => LEGACY_FRONTEND_MEMBERS.includes(k)));
    check("list has no duplicates", new Set(LEGACY_FRONTEND_MEMBERS).size === LEGACY_FRONTEND_MEMBERS.length);
}

// Every listed name is a member of EJS_Frontend and not of EmulatorJS
{
    const src = (f) => fs.readFileSync(fileURLToPath(new URL("../../data/src/" + f, import.meta.url)), "utf8");
    const names = (s) => {
        const out = new Set();
        for (const m of s.matchAll(/this\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) out.add(m[1]);
        for (const m of s.matchAll(/^\s{4}(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)) out.add(m[1]);
        return out;
    };
    const fe = names(src("frontend.js"));
    const emu = names(src("emulator.js"));
    const notOnFrontend = LEGACY_FRONTEND_MEMBERS.filter((k) => !fe.has(k));
    const onEmulator = LEGACY_FRONTEND_MEMBERS.filter((k) => emu.has(k));
    check("all on EJS_Frontend", notOnFrontend.length === 0, notOnFrontend);
    check("none on EmulatorJS", onEmulator.length === 0, onEmulator);
    check("emulator.js installs the forwarding", /forwardLegacyMembers\(this, \(\) => this\.frontend\)/.test(src("emulator.js")));
}

console.log(`test-legacyapi: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
