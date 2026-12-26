#!/usr/bin/env node
// Unit tests for DOSBox Pure launch hints (data/src/doslaunch.js) and the RomM hint lookup.
// node tools/emulatorstream/test-doslaunch.mjs
import { parseDosLaunch, dosYml, storedZip, buildDosc, launchNames, describeHint, SETTING_KEYS } from "../../data/src/doslaunch.js";
import { rommDosLaunchUrl, rommDosLaunch, HOST_PROFILES } from "../../data/src/hostprofile.js";
import { crc32 } from "../../data/src/inflate.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// Minimal zip reader: EOCD → central directory → local headers, checks CRCs
function readZip(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("no EOCD");
    const count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff + cdSize !== eocd) throw new Error("central directory size/offset wrong");
    const out = [];
    let p = cdOff;
    for (let n = 0; n < count; n++) {
        if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central header");
        const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
        const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
        const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
        if (dv.getUint32(lho, true) !== 0x04034b50) throw new Error("bad local header");
        const lnlen = dv.getUint16(lho + 26, true), lxlen = dv.getUint16(lho + 28, true);
        if (new TextDecoder().decode(buf.subarray(lho + 30, lho + 30 + lnlen)) !== name) throw new Error("local name differs");
        const data = buf.subarray(lho + 30 + lnlen + lxlen, lho + 30 + lnlen + lxlen + csize);
        if ((data.length ? crc32(data) >>> 0 : 0) !== crc) throw new Error("crc mismatch " + name);
        out.push({ name, method, size, csize, text: new TextDecoder().decode(data) });
        p += 46 + nlen + xlen + clen;
    }
    return out;
}

// parse: simple hint
{
    const { hint, errors } = parseDosLaunch({ run: "C:\\COMCONRA\\REDALERT\\RA.EXE", mount: "COMCONRA/CD/Red Alert (Soviet Disc).cue" });
    check("simple: no errors", errors.length === 0, errors);
    check("simple: run kept", hint.run === "C:\\COMCONRA\\REDALERT\\RA.EXE", hint);
    check("simple: mount backslashes", hint.mount === "COMCONRA\\CD\\Red Alert (Soviet Disc).cue", hint);
    check("simple: no variants", hint.variants.length === 0);
}
{
    const { hint } = parseDosLaunch({ run: "GAME\\GO.BAT", mount: "C:\\CD\\x.cue" });
    check("run without drive gets C:\\", hint.run === "C:\\GAME\\GO.BAT", hint);
    check("mount drive letter dropped", hint.mount === "CD\\x.cue", hint);
}
{
    const { hint, errors } = parseDosLaunch({ run: "\\FT\\THROTTLE.EXE" });
    check("leading backslash run", hint.run === "C:\\FT\\THROTTLE.EXE" && !errors.length, hint);
}
{
    check("run upper-cased", parseDosLaunch({ run: "CKeen4/keen4.exe" }).hint.run === "C:\\CKEEN4\\KEEN4.EXE");
    check("run args keep case", parseDosLaunch({ run: "d:\\setup.exe /Auto x" }).hint.run === "D:\\SETUP.EXE /Auto x");
    check("mount keeps case", parseDosLaunch({ mount: "cd/Game (Disc 1).cue" }).hint.mount === "cd\\Game (Disc 1).cue");
}
// parse: errors
check("not object", parseDosLaunch(null).hint === null && parseDosLaunch(null).errors.length === 1);
check("array refused", parseDosLaunch([]).hint === null);
check("empty object -> null", parseDosLaunch({}).hint === null);
{
    const { hint, errors } = parseDosLaunch({ run: "C:\\A.EXE\nrun_path: C:\\EVIL.EXE" });
    check("newline refused", hint === null && /control character/.test(errors[0]), errors);
}
{
    const { hint, errors } = parseDosLaunch({ run: "C:\\A.EXE #x" });
    check("comment marker refused", hint === null && /comment/.test(errors[0]), errors);
}
{
    const { hint, errors } = parseDosLaunch({ run: 5 });
    check("non-string run refused", hint === null && errors.length === 1, errors);
}
{
    const { errors } = parseDosLaunch({ run: "C:\\" + "A".repeat(200) + ".EXE" });
    check("long run refused", /longer/.test(errors[0]), errors);
}
{
    const { hint, errors } = parseDosLaunch({ run: "C:\\A.EXE", settings: { cpu_year: 1994, sound_card: "sb16", mem_xms: true, bogus: "x", sound_irq: "7 #" } });
    check("settings: number/bool to string", hint.settings.cpu_year === "1994" && hint.settings.mem_xms === "true", hint.settings);
    check("settings: string kept", hint.settings.sound_card === "sb16");
    check("settings: unknown key reported", errors.some((e) => /bogus/.test(e)), errors);
    check("settings: comment in value reported", errors.some((e) => /sound_irq/.test(e)) && hint.settings.sound_irq === undefined, errors);
}
check("settings array refused", parseDosLaunch({ run: "C:\\A.EXE", settings: [] }).errors.length === 1);
check("all setting keys are snake case", SETTING_KEYS.every((k) => /^[a-z]+_[a-z_]+$/.test(k)));

// parse: variants
{
    const { hint, errors } = parseDosLaunch({
        settings: { cpu_year: 1996 },
        variants: [
            { name: "Allied", mount: "COMCONRA\\CD\\Red Alert (Allied Disc).cue", run: "C:\\COMCONRA\\REDALERT\\RA.EXE" },
            { name: "Soviet", mount: "COMCONRA\\CD\\Red Alert (Soviet Disc).cue", run: "C:\\COMCONRA\\REDALERT\\RA.EXE" },
            { name: "soviet", run: "C:\\X.EXE" },
            { name: "Bad/Name", run: "C:\\X.EXE" },
            { name: "Empty" },
            "nope"
        ]
    });
    check("variants: 2 kept", hint.variants.length === 2, hint.variants);
    check("variants: duplicate name reported", errors.some((e) => /used twice/.test(e)), errors);
    check("variants: bad name reported", errors.some((e) => /variants\[3\]\.name/.test(e)), errors);
    check("variants: empty reported", errors.some((e) => /nothing to do/.test(e)), errors);
    check("variants: non-object reported", errors.some((e) => /variants\[5\] must be an object/.test(e)), errors);
    check("variants: root settings kept", hint.settings.cpu_year === "1996");
    check("describe", describeHint(hint) === "1 setting(s), 2 variant(s): Allied, Soviet", describeHint(hint));
}
{
    const many = Array.from({ length: 20 }, (_, i) => ({ name: "V" + i, run: "C:\\A.EXE" }));
    const { hint, errors } = parseDosLaunch({ variants: many });
    check("variants capped at 16", hint.variants.length === 16 && errors.some((e) => /first 16/.test(e)), errors);
}
check("variants not array", parseDosLaunch({ run: "C:\\A.EXE", variants: {} }).errors[0] === "variants must be an array");

// DOS.YML text
{
    const yml = dosYml({ run: "C:\\FT\\THROTTLE.EXE", mount: "CD\\a.cue", input: "(WAIT:300)1", settings: { sound_card: "sb16", cpu_year: "1995" } });
    const lines = yml.split("\r\n");
    check("yml: header comment", lines[0].startsWith("# "));
    check("yml: settings in key order", lines[1] === "cpu_year: 1995" && lines[2] === "sound_card: sb16", lines);
    check("yml: mount before run", lines.indexOf("run_mount: CD\\a.cue") < lines.indexOf("run_path: C:\\FT\\THROTTLE.EXE"), lines);
    check("yml: input", lines.includes("run_input: (WAIT:300)1"));
    check("yml: CRLF + trailing newline", yml.endsWith("\r\n") && !/[^\r]\n/.test(yml));
    // every non-comment line matches DOSBox Pure's "key: value" rule (no space before colon, one space after)
    check("yml: DBP syntax", lines.filter((l) => l && !l.startsWith("#")).every((l) => /^[a-z_]+: \S/.test(l)), lines);
}

// stored zip
{
    const z = storedZip([{ name: "A.TXT", data: new TextEncoder().encode("hello") }, { name: "D/" }, { name: "D/B.TXT", data: new Uint8Array(0) }]);
    const e = readZip(z);
    check("zip: 3 entries", e.length === 3, e.map((x) => x.name));
    check("zip: stored", e.every((x) => x.method === 0 && x.size === x.csize));
    check("zip: content", e[0].text === "hello");
    check("zip: folder entry", e[1].name === "D/" && e[1].size === 0);
}

// .dosc
{
    const { hint } = parseDosLaunch({ run: "C:\\COMCONRA\\REDALERT\\RA.EXE", settings: { cpu_year: 1996 },
        variants: [{ name: "Soviet", mount: "COMCONRA\\CD\\Red Alert (Soviet Disc).cue", run: "C:\\COMCONRA\\REDALERT\\RA.EXE" }] });
    const e = readZip(buildDosc(hint));
    check("dosc: names", JSON.stringify(e.map((x) => x.name)) === JSON.stringify(["DOS.YML", "[Soviet]/", "[Soviet]/DOS.YML"]), e.map((x) => x.name));
    check("dosc: root yml", /run_path: C:\\COMCONRA\\REDALERT\\RA.EXE/.test(e[0].text) && /cpu_year: 1996/.test(e[0].text), e[0].text);
    check("dosc: variant yml", /run_mount: COMCONRA\\CD\\Red Alert \(Soviet Disc\)\.cue/.test(e[2].text), e[2].text);
}
{
    const { hint } = parseDosLaunch({ variants: [{ name: "A", run: "C:\\A.EXE" }] });
    const e = readZip(buildDosc(hint));
    check("dosc: variants only -> no root yml", e[0].name === "[A]/" && e.length === 2, e.map((x) => x.name));
}

// names
{
    const n = launchNames("Red Alert (1996).zip");
    check("names: dosz", n.dosz === "Red Alert (1996).dosz" && n.dosc === "Red Alert (1996).dosc", n);
    check("names: index", n.zipIndex === "Red Alert (1996).zip.esidx" && n.doszIndex === "Red Alert (1996).dosz.esidx", n);
    check("names: upper case ZIP", launchNames("GAME.ZIP").dosc === "GAME.dosc");
    check("names: subfolder", launchNames("dos/x.zip").dosz === "dos/x.dosz");
    check("names: not zip", launchNames("x.iso") === null && launchNames("x.dosz") === null && launchNames(null) === null);
}

// RomM lookup
{
    const rom = { fullPath: "dos/Red Alert (1996).zip", multiFile: false };
    const cfg = { gameUrl: "https://retro.example/api/roms/5/content/x.zip", gameId: 5 };
    check("romm url", rommDosLaunchUrl(cfg, rom) === "https://retro.example/emulatorstream/hints/dos/Red%20Alert%20(1996).zip.json", rommDosLaunchUrl(cfg, rom));
    check("romm url custom base", rommDosLaunchUrl({ ...cfg, dosLaunchBase: "/h" }, rom) === "https://retro.example/h/dos/Red%20Alert%20(1996).zip.json");
    check("romm url off", rommDosLaunchUrl({ ...cfg, dosLaunchBase: false }, rom) === null);
    check("romm url multi-file", rommDosLaunchUrl(cfg, { ...rom, multiFile: true }) === null);
    check("romm url not zip", rommDosLaunchUrl(cfg, { fullPath: "psx/a.chd" }) === null);
    check("romm url no rom", rommDosLaunchUrl(cfg, null) === null);
    check("romm url dot segments dropped", rommDosLaunchUrl(cfg, { fullPath: "dos/../../etc/x.zip" }) === "https://retro.example/emulatorstream/hints/dos/etc/x.zip.json");
    check("profile has dosLaunch", HOST_PROFILES.romm.dosLaunch === rommDosLaunch);
    let asked = null;
    const ok = await rommDosLaunch(cfg, rom, async (u, o) => { asked = { u, o }; return { ok: true, status: 200, json: async () => ({ run: "C:\\RA.EXE" }) }; });
    check("romm fetch ok", ok && ok.run === "C:\\RA.EXE" && asked.o.credentials === "same-origin" && asked.o.cache === "no-store", asked);
    check("romm 404 -> null", (await rommDosLaunch(cfg, rom, async () => ({ ok: false, status: 404 }))) === null);
    let threw = false;
    try { await rommDosLaunch(cfg, rom, async () => ({ ok: false, status: 401 })); } catch (e) { threw = /401/.test(e.message); }
    check("romm 401 throws", threw);
    check("romm no url -> no fetch", (await rommDosLaunch({ ...cfg, dosLaunchBase: false }, rom, async () => { throw new Error("fetched"); })) === null);
}

console.log((fail ? "FAILED " : "OK ") + pass + "/" + (pass + fail));
process.exit(fail ? 1 : 0);
