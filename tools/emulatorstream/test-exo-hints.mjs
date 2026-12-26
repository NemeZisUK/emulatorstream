#!/usr/bin/env node
// Unit tests for the eXoDOS → DOS launch hint converter (tools/emulatorstream/exo-hints.mjs).
// node tools/emulatorstream/test-exo-hints.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { openZip, indexMetadata, parseConf, confSettings, runAutoexec, buildHint, scummvmOnly, convertGame, MAX_FIXED_CYCLES } from "./exo-hints.mjs";
import { parseDosLaunch } from "../../data/src/doslaunch.js";
import { crc32 } from "../../data/src/inflate.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// In-memory zip view: { "path": "text" }
function view(files) {
    const byLower = new Map(Object.keys(files).map((k) => [k.toLowerCase(), k]));
    return {
        list: () => Object.keys(files),
        read: (n) => (byLower.has(n.toLowerCase()) ? Buffer.from(files[byLower.get(n.toLowerCase())], "latin1") : null),
        close() {}
    };
}
const bat = (...lines) => lines.join("\r\n");

// ---------- dosbox.conf ----------
{
    const c = parseConf(bat("[dosbox]", "machine=hercules", "memsize=32", "[cpu]", "cycles=6000", "[sblaster]", "sbtype=gb", "irq=5",
        "[gus]", "gus=true", "[speaker]", "tandy=on", "[dos]", "ems=false", "# comment", "[autoexec]", "@echo off", "mount c .\\eXoDOS\\X", "", "c:"));
    check("conf autoexec lines", c.autoexec.length === 3 && c.autoexec[1] === "mount c .\\eXoDOS\\X", c.autoexec);
    const s = confSettings(c.sections);
    check("mem_size in KB", s.mem_size === "32768", s);
    check("video_card hercules", s.video_card === "generic_hercules", s);
    check("fixed cycles", s.cpu_cycles === "6000", s);
    check("sound_card gameblaster", s.sound_card === "gameblaster", s);
    check("sound_irq 5", s.sound_irq === "5", s);
    check("sound_gus", s.sound_gus === "true", s);
    check("sound_tandy", s.sound_tandy === "true", s);
    check("mem_ems false", s.mem_ems === "false" && s.mem_xms === undefined, s);
    check("settings pass parseDosLaunch", parseDosLaunch({ run: "A.EXE", settings: s }).errors.length === 0);
    const notes = [];
    const d = confSettings(parseConf(bat("[dosbox]", "machine=svga_s3", "[cpu]", "cycles=auto", "[sblaster]", "sbtype=sb16", "irq=7")).sections, notes);
    check("defaults left out", Object.keys(d).length === 0, d);
    const hi = confSettings(parseConf(bat("[cpu]", "cpu_cycles=" + (MAX_FIXED_CYCLES + 1))).sections, notes);
    check("high fixed cycles left to auto + note", !hi.cpu_cycles && notes.some((n) => /left to auto/.test(n)), notes);
    check("cycles max/fixed N", confSettings(parseConf(bat("[cpu]", "cycles=max")).sections).cpu_cycles === undefined
        && confSettings(parseConf(bat("[cpu]", "cycles=fixed 3000")).sections).cpu_cycles === "3000");
}

// ---------- metadata index ----------
{
    const m = view({ "eXo/eXoDOS/!dos/keen/Keen 4 (1991).bat": "", "eXo/eXoDOS/!dos/keen/dosbox.conf": "", "eXo/eXoDOS/!dos/keen/install.bat": "",
        "eXo/eXoDOS/!dos/keen/Extras/Alternate Launcher.bat": "" });
    const idx = indexMetadata(m);
    check("index by game bat", idx.get("keen 4 (1991)") === "eXo/eXoDOS/!dos/keen/" && idx.size === 1, [...idx]);
}

// ---------- interpreter: direct start ----------
{
    const g = view({ "CKeen4/KEEN4.EXE": "", "CKeen4/GAMEMAPS.CK4": "" });
    const r = runAutoexec(["@echo off", "mount c .\\eXoDOS\\CKeen4", "c:", "@cd CKeen4", "@cls", "@keen4", "exit"], g);
    check("direct: one branch", r.branches.length === 1, r);
    check("direct: run path", r.branches[0].run === "C:\\CKEEN4\\KEEN4.EXE", r.branches[0]);
    const r2 = runAutoexec(["cd ..", "@cd ..", "mount c .\\eXoDOS\\fullt", "imgmount d .\\eXoDOS\\fullt\\cd\\fullt.cue -t cdrom", "c:", "cd throttle", "@THROTTLE"],
        view({ "fullt/throttle/THROTTLE.EXE": "", "fullt/cd/fullt.cue": "" }));
    check("cd before mount ignored + mount", r2.branches[0].run === "C:\\FULLT\\THROTTLE\\THROTTLE.EXE" && r2.branches[0].mount === "fullt/cd/fullt.cue", r2.branches);
    const r3 = runAutoexec(["mount c .\\eXoDOS\\", "imgmount d .\\eXoDOS\\u8\\cd\\U8.cue -t cdrom", "c:", "cd u8", "run.bat"],
        view({ "u8/run.bat": bat("@U8"), "u8/U8.EXE": "", "u8/cd/U8.cue": "" }));
    check("C: = whole zip + bat by name", r3.branches[0] && r3.branches[0].run === "C:\\U8\\U8.EXE", r3);
    const r4 = runAutoexec(["mount c .\\eXoDOS\\G", "c:", "call run"], view({ "G/A.EXE": "" }));
    check("missing run.bat → no branch + note", r4.branches.length === 0 && r4.notes.some((n) => /call target not found/.test(n)), r4);
}

// ---------- interpreter: menus ----------
const menuGame = view({
    "G/run.bat": bat(":menu", "@echo off", "cls", "echo.", "echo Press 1 for Game w/ SoundBlaster", "echo Press 2 for Game w/ MT-32",
        "echo Press 3 to launch Setup", "echo Press 4 to Quit", "choice /C:1234 /N Please Choose:", "",
        "if errorlevel = 4 goto quit", "if errorlevel = 3 goto setup", "if errorlevel = 2 goto MT32", "if errorlevel = 1 goto SB16",
        ":SB16", "CONFIG -set \"mididevice=default\"", "copy .\\sb16\\*.* .\\", "cls", "@GAME", "goto quit",
        ":MT32", "CONFIG -set \"mididevice=mt32\"", "cls", "@GAME", "goto quit",
        ":setup", "@setup", "goto menu",
        ":quit", "exit"),
    "G/GAME.EXE": "", "G/SETUP.EXE": ""
});
{
    const r = runAutoexec(["mount c .\\eXoDOS\\G", "c:", "call run"], menuGame);
    check("menu: setup loops back → dropped", r.branches.length === 2, r.branches.map((b) => b.names));
    const sb = r.branches.find((b) => b.midi === "default");
    check("menu: names from Press lines", sb && sb.names[0] === "Game w/ SoundBlaster", sb);
    check("menu: copy recorded as effect", sb && sb.effects.some((e) => /^copy/.test(e)), sb);
    const report = { guessed: [], dropped: [], effects: [], notes: [] };
    const h = buildHint({ mem_size: "16384" }, r.branches, report);
    check("menu: mt32 dropped", report.dropped.some((d) => /needs mt32/.test(d)), report);
    check("menu: single entry flattened", h && h.run === "C:\\G\\GAME.EXE" && !h.variants && h.settings.mem_size === "16384", h);
}
{
    const g = view({
        "W/run.bat": bat("@echo off", ":menu1", "cls", "echo Do you want to enable cheats?", "choice /C:NY /N (Y)es or (N)o",
            "if errorlevel = 2 goto cy", "if errorlevel = 1 goto cn", ":cy", "SET CHEAT=Y", "goto menu", ":cn", "SET CHEAT=N", "goto menu",
            ":menu", "D:", "IF %CHEAT%==Y wc3 -mitchell", "IF %CHEAT%==N wc3", "goto quit", ":quit", "exit"),
        "W/cd/cd1.iso": "", "W/cd/cd2.iso": ""
    });
    const r = runAutoexec(["mount c .\\eXoDOS\\W", "imgmount d \".\\eXoDOS\\W\\cd\\cd1.iso\" \".\\eXoDOS\\W\\cd\\cd2.iso\" -t cdrom", "c:", "call run"], g);
    check("unnamed choice → first key only", r.branches.length === 1, r.branches);
    check("D: program + env if", r.branches[0] && r.branches[0].run === "D:\\WC3.EXE" && r.branches[0].unverified, r.branches[0]);
    check("multi-image imgmount → first", r.branches[0] && r.branches[0].mount === "W/cd/cd1.iso", r.branches[0]);
}
{
    const g = view({
        "P/run.bat": bat("set cheats=no", ":menu", "@echo off", "cls", "echo Press 1 for v1.1 w/ Game Blaster", "echo Press 2 for v1.3 w/ Sound Blaster",
            "if %cheats%==no echo Press 3 to Enable Cheats", "echo Press 4 to Quit", "choice /C:1234 /N Please Choose:",
            "if errorlevel = 4 goto quit", "if errorlevel = 3 goto cheats", "if errorlevel = 2 goto SB16", "if errorlevel = 1 goto GB",
            ":cheats", "set cheats=yes", "goto menu",
            ":SB16", "cls", "if %cheats%==no prince sblast", "if %cheats%==yes prince sblast improved", "goto quit",
            ":GB", "CONFIG -set \"sbtype=gb\"", "cd prince11", "if %cheats%==no prince1 gblast", "cd ..", "goto quit", ":quit", "exit"),
        "P/PRINCE.EXE": "", "P/prince11/PRINCE1.EXE": ""
    });
    const r = runAutoexec(["mount c .\\eXoDOS\\P", "c:", "@call run"], g);
    const report = { guessed: [], dropped: [], effects: [], notes: [] };
    const h = buildHint({}, r.branches, report);
    check("cheat toggle loops back → no cheat start", r.branches.length === 2 && !r.branches.some((b) => /improved|cheat/i.test(b.run + b.names.join())), r.branches);
    check("2 variants, sound suffix stripped", h && h.variants && h.variants.length === 2 && h.variants[0].name === "v1.1" && h.variants[1].name === "v1.3", h);
    check("CONFIG sbtype → variant setting", h && h.variants[0].settings && h.variants[0].settings.sound_card === "gameblaster" && !h.variants[1].settings, h);
    check("args kept, sub-folder program", h && h.variants[0].run === "C:\\P\\PRINCE11\\PRINCE1.EXE gblast" && h.variants[1].run === "C:\\P\\PRINCE.EXE sblast", h);
    check("variants hint passes parseDosLaunch", h && parseDosLaunch(h).errors.length === 0, parseDosLaunch(h || {}).errors);
}
{
    const g = view({
        "D/run.bat": bat("@echo off", ":start", "if not exist *.sel goto menu", "choice", "if errorlevel = 2 goto N", "if errorlevel = 1 goto menu",
            ":N", "@DOOM", "goto quit", ":menu", "cls", "echo Press 1 for Doom w/ GUS", "echo Press 2 for Doom w/ SoundBlaster",
            "choice /C:12 /N", "if errorlevel = 2 goto SB", "if errorlevel = 1 goto GUS",
            ":GUS", "cd ultrasnd", "ultramid", "cd ..", "type .>GUS.SEL", "@DOOM", "goto quit",
            ":SB", "type .>SB16.SEL", "@DOOM", "goto quit", ":quit", "exit"),
        "D/DOOM.EXE": "", "D/ultrasnd/ULTRAMID.EXE": ""
    });
    const r = runAutoexec(["mount c .\\eXoDOS\\D", "c:", "call run"], g);
    check("if not exist wildcard → menu", r.branches.length === 2, r.branches.map((b) => b.names));
    check("last program wins (TSR first)", r.branches.every((b) => b.run === "C:\\D\\DOOM.EXE"), r.branches.map((b) => b.run));
    const report = { guessed: [], dropped: [], effects: [], notes: [] };
    const h = buildHint({}, r.branches, report);
    check("same start deduped", h && !h.variants && h.run === "C:\\D\\DOOM.EXE" && report.dropped.some((d) => /same start/.test(d)), { h, report });
    const g2 = view(Object.assign({ "D/GUS.SEL": "" }, { "D/run.bat": g.read("D/run.bat").toString("latin1"), "D/DOOM.EXE": "", "D/ultrasnd/ULTRAMID.EXE": "" }));
    const r2 = runAutoexec(["mount c .\\eXoDOS\\D", "c:", "call run"], g2);
    check("if not exist with file present → yes/no choice → menu", r2.branches.length === 2, r2.branches.map((b) => b.names));
}
{
    const g = view({
        "R/run.bat": bat(":menu", "cls", "echo Press 1 for Red Alert: Allied", "echo Press 2 for Red Alert: Soviet", "choice /C:12 /N",
            "if errorlevel = 2 goto S", "if errorlevel = 1 goto A",
            ":A", "@imgmount d \".\\eXoDOS\\R\\cd\\Allied.cue\" \".\\eXoDOS\\R\\cd\\Soviet.cue\" -t cdrom", "cd redalert", "@ra", "goto quit",
            ":S", "@imgmount d \".\\eXoDOS\\R\\cd\\Soviet.cue\" \".\\eXoDOS\\R\\cd\\Allied.cue\" -t cdrom", "cd redalert", "@ra", "goto quit", ":quit", "exit"),
        "R/redalert/RA.EXE": "", "R/cd/Allied.cue": "", "R/cd/Soviet.cue": ""
    });
    const r = runAutoexec(["mount c .\\eXoDOS\\R", "c:", "call run"], g);
    const h = buildHint({}, r.branches, { guessed: [], dropped: [], effects: [], notes: [] });
    check("variants differ by mount, run hoisted", h && h.run === "C:\\R\\REDALERT\\RA.EXE" && h.variants.length === 2 && h.variants[1].mount === "R/cd/Soviet.cue" && !h.variants[0].run, h);
    check("':' in names → ' - '", h && h.variants[0].name === "Red Alert - Allied", h && h.variants);
}
{
    const g = view({
        "F/run.bat": bat("cls", "echo Press 1 for Floppy", "echo Press 2 for CD", "choice /C:12", "if errorlevel = 2 goto CD", "if errorlevel = 1 goto FL",
            ":FL", "cd Floppy", "@FB", "goto quit", ":CD", "cd FB", "@call go", "goto quit", ":quit", "exit"),
        "F/Floppy/FB.EXE": "", "F/FB/go.bat": bat("D:\\FB"), "F/CD/f.cue": ""
    });
    const r = runAutoexec(["mount c .\\eXoDOS\\F", "imgmount d .\\eXoDOS\\F\\CD\\f.cue -t cdrom", "c:", "call run"], g);
    const runs = r.branches.map((b) => b.run).sort();
    check("nested call + drive-qualified program", JSON.stringify(runs) === JSON.stringify(["C:\\F\\FLOPPY\\FB.EXE", "D:\\FB.EXE"]), runs);
    const r2 = runAutoexec(["mount c .\\eXoDOS\\F", "c:", "echo.", "echo C:\\X > PATH.TXT", "if exist PATH.TXT cd Floppy", "FB"], g);
    check("echo. builtin + created file seen by if exist", r2.branches[0] && r2.branches[0].run === "C:\\F\\FLOPPY\\FB.EXE" && !r2.notes.length, r2);
}

// ---------- ScummVM-only + convertGame ----------
{
    const files = ["T/DOTT.CD/TENTACLE.EXE", "T/DOTT.CD/MONSTER.SOF", "T/DOTT.CD/TENTACLE.000"];
    check("scummvmOnly .SOF without .SOU", scummvmOnly(files, "C:\\T\\DOTT.CD\\TENTACLE.EXE a"));
    check("scummvmOnly false with .SOU", !scummvmOnly(files.concat("T/DOTT.CD/MONSTER.SOU"), "C:\\T\\DOTT.CD\\TENTACLE.EXE"));
    check("scummvmOnly false on D:", !scummvmOnly(files, "D:\\X.EXE"));
    check("scummvmOnly .SOF in a parent folder", scummvmOnly(["dott/monster.sof", "dott/DOTT/DOTT.CD/TENTACLE.EXE"], "C:\\DOTT\\DOTT\\DOTT.CD\\TENTACLE.EXE"));
    check("scummvmOnly ignores .SOF in another branch", !scummvmOnly(["other/monster.sof", "dott/T.EXE"], "C:\\DOTT\\T.EXE"));
    const meta = view({ "eXo/eXoDOS/!dos/dott/Tentacle (1993).bat": "", "eXo/eXoDOS/!dos/dott/dosbox.conf": bat("[autoexec]", "mount c .\\eXoDOS\\T", "c:", "cd dott.cd", "tentacle") });
    const res = convertGame(meta, "eXo/eXoDOS/!dos/dott/", view(Object.fromEntries(files.map((f) => [f, ""]))));
    check("convertGame drops ScummVM-only game", res.hint === null && res.report.dropped.some((d) => /ScummVM/.test(d)), res);
}
{
    const meta = view({
        "eXo/eXoDOS/!dos/dw/Disc (1995).bat": "",
        "eXo/eXoDOS/!dos/dw/dosbox.conf": bat("[dosbox]", "memsize=32", "[autoexec]", "mount c .\\eXoDOS\\dw", "imgmount d \".\\eXoDOS\\dw\\cd\\Disc I.iso\" -t cdrom", "C:", "@call run"),
        "eXo/eXoDOS/!dos/ph/Phant (1995).bat": "",
        "eXo/eXoDOS/!dos/ph/dosbox.conf": bat("[autoexec]", "mount c .\\eXoDOS\\ph", "c:", "cd S", "SIERRA SE.CFG"),
        "eXo/eXoDOS/!dos/ph/dosboxT.conf": ""
    });
    const dw = convertGame(meta, "eXo/eXoDOS/!dos/dw/", view({ "dw/DISC.CD/DWB.EXE": "", "dw/DISC.CD/SETSOUND.EXE": "", "dw/cd/Disc I.iso": "" }));
    check("fallback: only game exe + autoexec mount", dw.hint && dw.hint.run === "C:\\DW\\DISC.CD\\DWB.EXE" && dw.hint.mount === "dw/cd/Disc I.iso" && dw.hint.settings.mem_size === "32768", dw);
    check("fallback reported as guessed", dw.report.guessed.length === 1, dw.report);
    const ph = convertGame(meta, "eXo/eXoDOS/!dos/ph/", view({ "ph/S/SIERRA.EXE": "", "ph/CD/P (Disc 2).cue": "", "ph/CD/P (Disc 1).cue": "", "ph/CD/P (Disc 10).cue": "" }));
    check("fallback: first CD image (natural order)", ph.hint && ph.hint.mount === "ph/CD/P (Disc 1).cue" && ph.hint.run === "C:\\PH\\S\\SIERRA.EXE SE.CFG", ph.hint);
    check("other configs noted", ph.report.notes.some((n) => /dosboxT\.conf/.test(n)), ph.report.notes);
    const none = convertGame(meta, "eXo/eXoDOS/!dos/nope/", view({}));
    check("no dosbox.conf → null", none.hint === null);
}

// ---------- openZip on real files ----------
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exohints-"));
    const entries = [{ name: "G/RUN.BAT", data: Buffer.from(bat("@GAME", "exit")), deflate: true }, { name: "G/GAME.EXE", data: Buffer.from("MZ"), deflate: false }];
    const parts = [], central = [];
    let off = 0;
    for (const e of entries) {
        const body = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
        const name = Buffer.from(e.name);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
        lh.writeUInt32LE(crc32(e.data) >>> 0, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
        parts.push(lh, name, body);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
        ch.writeUInt32LE(crc32(e.data) >>> 0, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
        central.push(ch, name);
        off += 30 + name.length + body.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 8); end.writeUInt16LE(2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    const file = path.join(dir, "g.zip");
    fs.writeFileSync(file, Buffer.concat([...parts, cd, end]));
    const z = openZip(file);
    check("openZip lists files", JSON.stringify(z.list()) === JSON.stringify(["G/RUN.BAT", "G/GAME.EXE"]), z.list());
    check("openZip reads deflate member (any case)", z.read("g/run.bat").toString() === bat("@GAME", "exit"));
    check("openZip reads stored member", z.read("G/GAME.EXE").toString() === "MZ");
    check("openZip missing → null", z.read("nope") === null);
    const r = runAutoexec(["mount c .\\eXoDOS\\G", "c:", "call run"], z);
    check("interpreter over a real zip", r.branches[0] && r.branches[0].run === "C:\\G\\GAME.EXE", r);
    z.close();
    fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`exo-hints: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
