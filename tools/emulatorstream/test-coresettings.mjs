#!/usr/bin/env node
// Unit tests for the core options file text (GameManager.withPackageDefaults).
// node tools/emulatorstream/test-coresettings.mjs
import { EJS_GameManager } from "../../data/src/GameManager.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
const run = (settings, text) => EJS_GameManager.prototype.withPackageDefaults.call({ EJS: { defaultCoreOpts: settings === undefined ? {} : { settings } } }, text);

// A host's own getCoreSettings() text without the package default gets it added
const host = 'save-state-location = "browser"\nrewindEnabled = "enabled"\n';
let out = run({ theodore_autorun: "enabled" }, host);
check("host text kept", out.startsWith(host), out);
check("package default added", out.includes('theodore_autorun = "enabled"\n'), out);

// A value the host or player already set wins
out = run({ theodore_autorun: "enabled" }, 'theodore_autorun = "disabled"\n');
check("host value wins", out === 'theodore_autorun = "disabled"\n', out);
out = run({ beetle_psx_hw_renderer: "software" }, "beetle_psx_hw_renderer=hardware\n");
check("no spaces around = still counts", out === "beetle_psx_hw_renderer=hardware\n", out);

// No package defaults: text unchanged
check("no defaults", run(undefined, host) === host);
check("empty defaults", run({}, host) === host);

// Empty or missing host text
check("empty host text", run({ a: "1" }, "") === 'a = "1"\n');
check("null host text", run({ a: "1" }, null) === 'a = "1"\n');
check("both empty", run({}, "") === "");

// Host text without a final newline
out = run({ b: "2" }, 'a = "1"');
check("newline added before defaults", out === 'a = "1"\nb = "2"\n', out);

// Several defaults, some present
out = run({ a: "1", b: "2", c: "3" }, 'b = "x"\n');
check("only missing ones added", out === 'b = "x"\na = "1"\nc = "3"\n', out);

console.log(`test-coresettings: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
