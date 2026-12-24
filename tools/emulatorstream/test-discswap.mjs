#!/usr/bin/env node
// Unit tests for auto disc switching (data/src/discswap.js) and the manifest tool's autoSwap checks.
// node tools/emulatorstream/test-discswap.mjs
import { parseAutoSwap, EJS_DiscSwapper, EJS_DiskPromptDetector, CHECK_BYTES } from "../../data/src/discswap.js";
import { validate } from "./manifest.mjs";

let pass = 0, fail = 0;
function ok(cond, name) {
    if (cond) pass++;
    else { fail++; console.error("FAIL", name); }
}

const files = [{ path: "d1.chd", size: 1000000 }, { path: "d2.chd", size: 2000000 }, { path: "game.cue", size: 100 }];

// ---- parseAutoSwap ----
{
    const { rules, errors } = parseAutoSwap([{ from: 0, to: 1, file: "d1.chd", offset: 5000, length: 100, label: "x" }], files, 2);
    ok(errors.length === 0 && rules.length === 1, "good rule parses");
    ok(rules[0].start === 5000 && rules[0].end === 5100 && rules[0].delayMs === 1000 && rules[0].label === "x", "rule fields + default delay");
}
ok(parseAutoSwap(undefined, files, 2).rules.length === 0, "no autoSwap = no rules");
ok(parseAutoSwap({}, files, 2).errors.length === 1, "not an array");
ok(parseAutoSwap([{ to: 2, file: "d1.chd", offset: 0 }], files, 2).errors[0].includes("to must"), "to out of range");
ok(parseAutoSwap([{ from: 1, to: 1, file: "d1.chd", offset: 0 }], files, 2).errors[0].includes("from must"), "from == to");
ok(parseAutoSwap([{ to: 1, file: "nope.chd", offset: 0 }], files, 2).errors[0].includes("files[]"), "unknown file");
ok(parseAutoSwap([{ to: 1, file: "d1.chd", offset: -1 }], files, 2).errors[0].includes("offset"), "negative offset");
ok(parseAutoSwap([{ to: 1, file: "d1.chd", offset: 0, length: 0 }], files, 2).errors[0].includes("length"), "zero length");
ok(parseAutoSwap([{ to: 1, file: "d1.chd", offset: 999990, length: 20 }], files, 2).errors[0].includes("past the end"), "range past end");
ok(parseAutoSwap([{ to: 1, file: "d1.chd", offset: 0, delayMs: 70000 }], files, 2).errors[0].includes("delayMs"), "delay too long");
{
    const { rules, errors } = parseAutoSwap([{ to: 1, file: "d1.chd", offset: 0 }, { to: 9, file: "d1.chd", offset: 0 }], files, 2);
    ok(rules.length === 1 && errors.length === 1 && rules[0].end === 1, "bad rule dropped, good kept, length default 1");
}

// ---- EJS_DiscSwapper ----
function rig(list, start = 0) {
    const { rules } = parseAutoSwap(list, files, 2);
    const st = { cur: start, t: 0, queue: [], inserts: [] };
    const sw = new EJS_DiscSwapper(rules, {
        getCurrent: () => st.cur,
        insert: (i, r) => { st.inserts.push([i, r.index]); st.cur = i; },
        schedule: (fn, ms) => st.queue.push({ fn, ms }),
        now: () => st.t
    });
    st.run = () => { const q = st.queue.splice(0); q.forEach((x) => x.fn()); return q; };
    return { sw, st };
}
{
    const { sw, st } = rig([{ from: 0, to: 1, file: "d1.chd", offset: 5000, length: 100, delayMs: 250 }]);
    const w = sw.watcher("d1.chd");
    ok(sw.watcher("d2.chd") === null && sw.watcher("game.cue") === null, "no watcher for unwatched files");
    w(0, 4999);
    w(5100, 10);
    ok(st.queue.length === 0, "reads outside the range don't fire");
    w(4990, 11);
    ok(st.queue.length === 1 && st.queue[0].ms === 250 && st.inserts.length === 0, "overlapping read queues a swap (deferred)");
    w(5000, 1);
    ok(st.queue.length === 1, "no second queue while pending");
    st.run();
    ok(st.inserts.length === 1 && st.inserts[0][0] === 1 && st.cur === 1, "swap runs after the delay");
    ok(sw.fired.length === 1 && sw.fired[0].from === 0, "fired log");
}
{
    const { sw, st } = rig([{ from: 0, to: 1, file: "d1.chd", offset: 0, length: 10 }], 1);
    sw.watcher("d1.chd")(0, 1);
    ok(st.queue.length === 0, "doesn't fire when disc 'to' is already in");
}
{
    const { sw, st } = rig([{ to: 1, file: "d1.chd", offset: 0, length: 10 }]);
    const w = sw.watcher("d1.chd");
    w(0, 1); st.run();
    ok(st.cur === 1, "rule without from fires");
    st.cur = 0; st.t = 1000;
    w(0, 1);
    ok(st.queue.length === 0, "cooldown blocks a re-fire within 5 s");
    st.t = 6000;
    w(0, 1); st.run();
    ok(st.cur === 1 && st.inserts.length === 2, "fires again after the cooldown");
}
{
    const { sw, st } = rig([{ from: 0, to: 1, file: "d1.chd", offset: 0, length: 10 }]);
    sw.watcher("d1.chd")(0, 1);
    st.cur = 1;
    st.run();
    ok(st.inserts.length === 0, "player swapped during the delay: rule does nothing");
}
{
    const { sw, st } = rig([{ from: 0, to: 1, file: "d1.chd", offset: 0, length: 10 }]);
    sw.enabled = false;
    sw.watcher("d1.chd")(0, 1);
    ok(st.queue.length === 0, "disabled: no swap");
    sw.enabled = true;
    sw.watcher("d1.chd")(0, 1);
    sw.enabled = false;
    st.run();
    ok(st.inserts.length === 0, "disabled during the delay: no swap");
}
{
    const { sw, st } = rig([
        { from: 0, to: 1, file: "d1.chd", offset: 0, length: 10 },
        { from: 1, to: 0, file: "d2.chd", offset: 100, length: 10 }
    ]);
    sw.watcher("d1.chd")(5, 1); st.run();
    ok(st.cur === 1, "rule 0 → disc 2");
    sw.watcher("d2.chd")(105, 1); st.run();
    ok(st.cur === 0 && st.inserts.map((x) => x[1]).join() === "0,1", "rule 1 → back to disc 1");
}

// ---- EJS_DiskPromptDetector (floppy "insert disk N") ----
// Fake clock + timer queue: run(ms) advances time and fires due timers in order
function drig(count = 4) {
    const st = { cur: 0, t: 0, timers: [], inserts: [] };
    const d = new EJS_DiskPromptDetector({
        getCurrent: () => st.cur,
        count: () => count,
        insert: (i, info) => { st.inserts.push([i, info.index]); st.cur = i; },
        schedule: (fn, ms) => st.timers.push({ at: st.t + ms, fn }),
        now: () => st.t
    });
    const w = Array.from({ length: count }, (_, i) => d.watcher(i));
    const run = (ms) => {
        const end = st.t + ms;
        for (;;) {
            st.timers.sort((a, b) => a.at - b.at);
            if (!st.timers.length || st.timers[0].at > end) break;
            const x = st.timers.shift();
            st.t = x.at;
            x.fn();
        }
        st.t = end;
    };
    // A disk check like MK2's: cylinder 0 in 511/1024-byte stdio reads (last one runs past the cylinder)
    const check = (disk) => { for (let p = 0; p < CHECK_BYTES; p += 512) { w[disk](p, 511); w[disk](p + 511, 1024); } run(300); };
    const load = (disk, from = 200000) => { for (let i = 0; i < 20; i++) w[disk](from + i * 5632, 5632); run(100); };
    return { d, st, w, run, check, load };
}
{
    const { st, run, check, load } = drig();
    check(0); load(0); run(2000);
    ok(st.inserts.length === 0, "detector: boot (check then load) = no swap");
    check(0); run(1500);
    ok(JSON.stringify(st.inserts) === '[[1,"detector"]]', "detector: isolated cylinder-0 check after boot = next disk");
    check(1); run(1500);
    ok(JSON.stringify(st.inserts.map((x) => x[0])) === "[1,2]", "detector: wrong guess corrected on the next check");
    check(2); load(2); run(1500);
    ok(st.inserts.length === 2, "detector: right disk (check then load) = stays");
}
{
    const { st, run, check } = drig();
    check(0); run(1500);
    ok(st.inserts.length === 0, "detector: no swap before the game is past boot");
}
{
    const { st, run, check, load, w } = drig();
    load(0); run(2000);
    w[0](300000, 512); check(0); run(1500);
    ok(st.inserts.length === 0, "detector: check right after other reads (not quiet before) = no swap");
    load(0, 400000); run(2000);
    check(0); w[0](500000, 512); run(1500);
    ok(st.inserts.length === 0, "detector: check followed by more reads in the same burst = no swap");
}
{
    const { st, run, check, load } = drig(2);
    load(0); run(2000);
    check(0); run(1500); check(1); run(1500);
    ok(JSON.stringify(st.inserts.map((x) => x[0])) === "[1,0]", "detector: wraps to disk 1 after the last disk");
}
{
    const { d, st, run, check, load } = drig();
    load(0); run(2000);
    d.enabled = false;
    check(0); run(1500);
    ok(st.inserts.length === 0, "detector: disabled = no swap");
}
{
    const { st, run, check, load, w } = drig();
    load(0); run(2000);
    w[3](0, 511); w[3](300000, 512); run(1500);
    ok(st.inserts.length === 0, "detector: reads of a disk not in the drive (multi-drive) never swap");
}

// ---- manifest tool ----
const base = {
    emulatorstream: 1, boot: "g.m3u", generated: { "g.m3u": "d1.chd\nd2.chd\n" },
    discs: [{ name: "Disc 1", path: "d1.chd" }, { name: "Disc 2", path: "d2.chd" }],
    files: [{ path: "d1.chd", size: 100000000 }, { path: "d2.chd", size: 100000000 }, { path: "small.bin", size: 1000 }]
};
{
    const r = validate({ ...base, autoSwap: [{ from: 0, to: 1, file: "d1.chd", offset: 1000, length: 2048 }] });
    ok(r.errors.length === 0 && r.warnings.length === 0, "manifest: good autoSwap");
}
{
    const r = validate({ ...base, autoSwap: [{ to: 5, file: "d1.chd", offset: 0 }] });
    ok(r.errors.some((e) => e.includes("autoSwap[0]: to must")), "manifest: bad to");
}
{
    const r = validate({ ...base, autoSwap: [{ to: 1, file: "small.bin", offset: 0 }] });
    ok(r.errors.length === 0 && r.warnings.some((w) => w.includes("isn't streamed")), "manifest: rule on a non-streamed file warns");
}
{
    const r = validate({ ...base, discs: undefined, autoSwap: [{ to: 1, file: "d1.chd", offset: 0 }] });
    ok(r.errors.some((e) => e.includes("at least 2 discs")), "manifest: autoSwap without discs");
}

console.log(`test-discswap: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
