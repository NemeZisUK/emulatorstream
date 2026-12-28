#!/usr/bin/env node
// Tests check-install.mjs against fake data/ folders and pages in a temp folder.
// node tools/emulatorstream/test-check-install.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkInstall, findCoreSettings, resolveCore } from "./check-install.mjs";
import * as CONSTS from "../../data/src/consts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function check(name, cond) {
    if (cond) pass++;
    else { fail++; console.log("FAIL " + name); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-check-"));
const write = (rel, text = "") => {
    const p = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
};

try {
    // EmulatorStream-like folder with a few cores
    const es = "site/data-emustream";
    write(es + "/loader.js", "//");
    write(es + "/emulator.min.js", "var n=\"EmulatorStream.js\";");
    write(es + "/compression/extract7z.js");
    write(es + "/localization/en.json", "{}");
    write(es + "/src/consts.js", fs.readFileSync(path.join(here, "../../data/src/consts.js"), "utf8"));
    for (const f of ["fceumm-wasm.data", "fceumm-legacy-wasm.data", "pcsx_rearmed-wasm.data", "snes9x-wasm.data", "ppsspp-wasm.data", "dosbox_pure-thread-wasm.data", "bsnes-wasm.data"]) write(es + "/cores/" + f, "x");
    write(es + "/cores/reports/fceumm.json", "{}");

    // Pages
    write("site/nes.html", "<script>EJS_core = \"nes\";</script>");
    write("site/psx.php", "<?php ?><script>window.EJS_core='psx'; if (EJS_core == 'x') {}</script>");
    write("site/js/play.js", "EJS_core = `snes`;\nEJS_core = pickCore(game);\nwindow.EJS_core = \"bsnes\";");
    write("site/sat.html", "<script>EJS_core = \"segaSaturn\";</script>");
    write("site/psp.html", "<script>EJS_core = \"psp\";</script>");
    write("site/dos.html", "<script>EJS_core = \"dosbox_pure\";</script>");
    write("site/odd.html", "<script>EJS_core = \"notacore\";</script>");
    write("site/node_modules/x/index.html", "<script>EJS_core = \"segaCD\";</script>");
    write("site/readme.txt", "EJS_core = \"jaguar\"");

    // resolveCore
    check("system resolves to default core", resolveCore("nes", CONSTS.cores).core === "fceumm");
    check("system alternates", resolveCore("nes", CONSTS.cores).alternates.join() === "nestopia,mesen");
    check("core name resolves to itself", resolveCore("bsnes", CONSTS.cores).system === "snes" && resolveCore("bsnes", CONSTS.cores).core === "bsnes");
    check("unknown name", resolveCore("notacore", CONSTS.cores).known === false);

    // findCoreSettings
    const found = findCoreSettings([path.join(tmp, "site")]);
    const values = found.filter((f) => !f.dynamic).map((f) => f.value).sort();
    check("finds literal values", values.join() === "bsnes,dosbox_pure,nes,notacore,psp,psx,segaSaturn,snes");
    check("skips == comparisons", !found.some((f) => f.value === "x"));
    check("skips node_modules", !values.includes("segaCD"));
    check("skips non-page files", !values.includes("jaguar"));
    check("flags dynamic values", found.some((f) => f.dynamic && f.value.startsWith("pickCore")));
    check("line numbers", found.find((f) => f.value === "bsnes").line === 3);

    // checkInstall
    const r = await checkInstall(path.join(tmp, es), [path.join(tmp, "site")]);
    const errs = r.errors.join("\n"), warns = r.warnings.join("\n"), notes = r.notes.join("\n");
    check("kind emulatorstream", r.folder.kind === "emulatorstream");
    check("version from folder consts", r.folder.version === CONSTS.streamVersion);
    check("core count", Object.keys(r.folder.cores).length === 6);
    check("variants", r.folder.cores.fceumm.join() === "legacy,plain");
    check("missing Saturn core is an error", /segaSaturn.*yabause.*isn't in cores/.test(errs));
    check("unknown core is an error", /"notacore" is not a system or core/.test(errs));
    check("present cores not errors", !/"nes"|"psx"|"snes"|"bsnes"/.test(errs));
    check("ppsspp without thread build warned", /ppsspp needs threads but cores\/ has no ppsspp-thread-wasm\.data/.test(warns));
    check("threads warning for dos", /dosbox_pure \(dosbox_pure\) only runs on a cross-origin isolated page/.test(warns));
    check("non-commercial warning for snes9x", /snes9x \(snes\) is licensed for non-commercial use only/.test(warns));
    check("no NC warning for fceumm", !/fceumm.*non-commercial/.test(warns));
    check("no-state note for bsnes", /bsnes \(bsnes\) has no save states/.test(notes));
    check("alternates note", /nes: players can switch to nestopia, mesen/.test(notes));
    check("dynamic note", /set from code/.test(notes));

    // Stock EmulatorJS folder
    write("old/data/loader.js", "//");
    write("old/data/emulator.min.js", "var n=\"EmulatorJS\";");
    write("old/data/compression/a.js");
    write("old/data/localization/en.json", "{}");
    write("old/data/cores/fceumm-wasm.data", "x");
    const old = await checkInstall(path.join(tmp, "old/data"), []);
    check("stock folder detected", old.folder.kind === "emulatorjs" && /stock EmulatorJS/.test(old.errors.join()));
    check("repo consts used as fallback", !/no src\/consts\.js/.test(old.errors.join()));

    // Not a player folder
    write("empty/readme.txt", "hi");
    const bad = await checkInstall(path.join(tmp, "empty"), []);
    check("not a player folder", !bad.folder.ok && /no loader\.js/.test(bad.errors.join()));

    // CLI exit codes
    const cli = (args) => spawnSync(process.execPath, [path.join(here, "check-install.mjs"), ...args], { encoding: "utf8" });
    write("ok/nes.html", "<script>EJS_core = \"nes\";</script>");
    const okRun = cli([path.join(tmp, es), path.join(tmp, "ok")]);
    check("cli exit 0 when fine", okRun.status === 0 && /No problems found/.test(okRun.stdout));
    const missRun = cli([path.join(tmp, es), path.join(tmp, "site/sat.html")]);
    check("cli exit 1 when a core is missing", missRun.status === 1 && /MISSING/.test(missRun.stdout));
    check("cli exit 2 for a non-player folder", cli([path.join(tmp, "empty")]).status === 2);
    check("cli exit 2 without args", cli([]).status === 2);
    const json = cli([path.join(tmp, es), path.join(tmp, "ok"), "--json"]);
    let parsed = null;
    try { parsed = JSON.parse(json.stdout); } catch {}
    check("cli --json", parsed && parsed.used.length === 1 && parsed.used[0].core === "fceumm");

    // Real repo data/ folder: every core in consts has a build, except the ones not built yet
    const notBuilt = ["azahar", "genesis_plus_gx_wide"];
    const real = await checkInstall(path.join(here, "../../data"), []);
    const allCores = [...new Set(Object.values(CONSTS.cores).flat())];
    const missing = allCores.filter((c) => !real.folder.cores[c]);
    check("repo data/ has every listed core except " + notBuilt.join() + " (missing: " + missing.join() + ")", missing.every((c) => notBuilt.includes(c)));
    check("repo threaded cores have thread builds", !real.warnings.some((w) => /needs threads but/.test(w)));
    check("NC list matches THIRD_PARTY.md", CONSTS.nonCommercialCores.every((c) => fs.readFileSync(path.join(here, "../../THIRD_PARTY.md"), "utf8").includes(c)));
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`test-check-install: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
