#!/usr/bin/env node
// Unit tests for the streaming status helpers and badge logic (data/src/streamstatus.js).
// node tools/emulatorstream/test-streamstatus.mjs
import {
    pauseNoticeMs, badgeState, formatMbit, formatSize, formatMs, loadingSuffix, streamInfoLines,
    EJS_StallTracker, EJS_StreamStatus, AMBER_MS, AMBER_HOLD_MS, PAUSE_NOTICE_MS, PAUSE_NOTICE_GAP_MS, STALL_JOIN_MS
} from "../../data/src/streamstatus.js";
import { streamSettings, SETTING_IDS, SETTING_KEYS } from "../../data/src/streampolicy.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// pause notice threshold
check("notice default", pauseNoticeMs(undefined) === PAUSE_NOTICE_MS);
check("notice true = default", pauseNoticeMs(true) === PAUSE_NOTICE_MS);
check("notice false = off", pauseNoticeMs(false) === 0);
check("notice 0 = off", pauseNoticeMs(0) === 0);
check("notice '0' = off", pauseNoticeMs("0") === 0);
check("notice 2500", pauseNoticeMs(2500) === 2500);
check("notice min 100", pauseNoticeMs(20) === 100);
check("notice junk = default", pauseNoticeMs("abc") === PAUSE_NOTICE_MS);
check("notice negative = default", pauseNoticeMs(-5) === PAUSE_NOTICE_MS);

// badge state
const b = (o) => badgeState(Object.assign({ mode: "auto", slowLink: false, amber: false, error: false, streaming: true, active: false }, o));
check("auto ok hidden", b({}).visible === false && b({}).level === "ok");
check("auto slow link visible", b({ slowLink: true }).visible && b({ slowLink: true }).level === "slow");
check("auto amber visible as wait", b({ amber: true }).visible && b({ amber: true }).level === "wait");
check("slow link beats wait", b({ amber: true, slowLink: true }).level === "slow");
check("wait spins only when active", b({ amber: true }).spin === false && b({ amber: true, active: true }).spin === true);
check("auto error visible red", b({ error: true }).visible && b({ error: true }).level === "error");
check("error beats slow", b({ error: true, slowLink: true }).level === "error");
check("on ok visible", b({ mode: "on" }).visible);
check("on not streaming hidden", !b({ mode: "on", streaming: false }).visible);
check("off hides error", !b({ mode: "off", error: true }).visible);
check("off hides slow", !b({ mode: "off", slowLink: true }).visible);
check("spin when slow", b({ slowLink: true }).spin === true);
check("spin when active and on", b({ mode: "on", active: true }).spin === true);
check("no spin idle on", b({ mode: "on" }).spin === false);
check("no spin on error", b({ error: true, active: true }).spin === false);
check("no spin hidden", b({ active: true }).spin === false);

// formatting
check("mbit 0", formatMbit(0) === "0 Mbit/s");
check("mbit small", formatMbit(12.345) === "12.3 Mbit/s", formatMbit(12.345));
check("mbit big", formatMbit(412.6) === "413 Mbit/s");
check("size B", formatSize(512) === "512 B");
check("size KB", formatSize(2048) === "2 KB");
check("size MB", formatSize(27.1 * 1048576) === "27.1 MB");
check("size GB", formatSize(5.8 * 1073741824) === "5.80 GB");
check("size 0", formatSize(0) === "0 B");
check("ms", formatMs(340.4) === "340 ms");
check("s", formatMs(1430) === "1.4 s");
check("suffix small = percent", loadingSuffix(100000, 400000) === " 25%", loadingSuffix(100000, 400000));
check("suffix bytes", loadingSuffix(12.3 * 1048576, 27.1 * 1048576) === " 45% (12.3 MB / 27.1 MB)", loadingSuffix(12.3 * 1048576, 27.1 * 1048576));
check("suffix capped 100", loadingSuffix(5, 4) === " 100%");
check("suffix total 0", loadingSuffix(0, 0) === " 0%");

// stall tracker: joins waits, amber, notice threshold + gap
{
    const t = new EJS_StallTracker(1000);
    t.add(400, 1000);
    check("open while waits come", t.flush(1000 + STALL_JOIN_MS - 1) === null && t.open());
    t.add(700, 1200);
    const r = t.flush(1200 + STALL_JOIN_MS);
    check("joined 1100", r && r.ms === 1100, r);
    check("joined amber", r && r.amber);
    check("joined notice", r && r.notice);
    check("amber held", t.amber(1200 + STALL_JOIN_MS + AMBER_HOLD_MS - 1));
    check("amber ends", !t.amber(1200 + STALL_JOIN_MS + AMBER_HOLD_MS + 1));
    check("closed after flush", !t.open() && t.flush(99999) === null);
    t.add(1500, 3000);
    const r2 = t.flush(3000 + STALL_JOIN_MS);
    check("second within gap: no notice", r2 && !r2.notice && r2.ms === 1500, r2);
    check("pauses counted anyway", t.pauses === 2);
    t.add(1200, 1500 + PAUSE_NOTICE_GAP_MS);
    const r3 = t.flush(1500 + PAUSE_NOTICE_GAP_MS + STALL_JOIN_MS);
    check("after gap: notice", r3 && r3.notice, r3);
    check("longest", t.longest === 1500);
    t.add(100, 50000);
    const r4 = t.flush(50000 + STALL_JOIN_MS);
    check("short wait: no amber/notice", r4 && !r4.amber && !r4.notice);
    t.add(AMBER_MS, 60000);
    const r5 = t.flush(60000 + STALL_JOIN_MS);
    check("amber at threshold, no notice", r5.amber && !r5.notice);
    const off = new EJS_StallTracker(0);
    off.add(5000, 0);
    const r6 = off.flush(STALL_JOIN_MS);
    check("notice off", r6 && !r6.notice && r6.amber && off.pauses === 0);
}

// settings: badge setting in streamSettings
check("badge in keys", SETTING_KEYS.includes("badge") && SETTING_IDS.badge === "ejs_stream_badge");
check("badge default auto", streamSettings({}, {}).badge === "auto");
check("badge host", streamSettings({ streamBadge: "on" }, {}).badge === "on");
check("badge host junk", streamSettings({ streamBadge: "yes" }, {}).badge === "auto");
check("badge player wins", streamSettings({ streamBadge: "on" }, { badge: "off" }).badge === "off");
check("badge lock", streamSettings({ streamBadge: "on", streamLock: ["badge"] }, { badge: "off" }).badge === "on");
check("badge lock all", streamSettings({ streamLock: true }, { badge: "off" }).badge === "auto");
check("badge source", streamSettings({}, { badge: "on" }).source.badge === "player");

// info lines
{
    const stats = {
        files: [{ path: "Alien.chd", size: 261 * 1048576, mbit: 38.2, rttMs: 42, error: null }],
        fetchedBytes: 18 * 1048576, syncMs: 2300, syncMaxMs: 340, syncSlow: 4,
        cache: { limit: 64 * 1048576, bytes: 30 * 1048576, blocks: 900, hits: 90, misses: 10, evicted: 0 },
        budget: { bytes: 2 * 1073741824, reason: "deviceMemory 8 GB" },
        link: { mbit: 38.2, needMbit: 11.3, slow: false, checked: true },
        preload: null,
        settings: { mode: "auto" }
    };
    const lines = streamInfoLines(stats, [{ path: "Alien.chd", mode: "stream", reason: "x" }, { path: "z/a.bin", mode: "stream", member: true }], { mbit: 4.2, active: true, pauses: 1 });
    const m = new Map(lines);
    check("info mode", m.get("Streaming mode") === "Auto");
    check("info status reading", m.get("Status") === "Reading");
    check("info now", m.get("Now") === "4.2 Mbit/s");
    check("info link", m.get("Link speed") === "38.2 Mbit/s", m.get("Link speed"));
    check("info wants", m.get("This system wants") === "11.3 Mbit/s");
    check("info latency", m.get("Latency") === "42 ms");
    check("info fetched", m.get("Fetched") === "18.0 MB / 261.0 MB", m.get("Fetched"));
    check("info waits", m.get("Waiting for data") === "2.3 s total, longest 340 ms", m.get("Waiting for data"));
    check("info pauses", m.get("Pauses over notice limit") === "1");
    check("info cache", m.get("Block cache") === "30.0 MB / 64.0 MB, 90% hits", m.get("Block cache"));
    check("info budget", m.get("Memory limit") === "2.00 GB (deviceMemory 8 GB)", m.get("Memory limit"));
    check("info file", m.get("Alien.chd") === "streamed");
    check("info skips members", !m.has("a.bin"));
    const slow = new Map(streamInfoLines(Object.assign({}, stats, { link: { mbit: 3, needMbit: 11.3, slow: true } }), [], {}));
    check("info slow link", /slow/.test(slow.get("Link speed")));
    const err = new Map(streamInfoLines(Object.assign({}, stats, { files: [Object.assign({}, stats.files[0], { error: "network" })] }), [], {}));
    check("info error", err.get("Status") === "Error (network)");
    const none = new Map(streamInfoLines({ files: [], settings: { mode: "whole" } }, [{ path: "g/Sonic.zip", mode: "whole", reason: "small", fallback: "server ignored Range" }]));
    check("info not streaming", none.get("Status") === "Not streaming" && none.get("Streaming mode") === "Load whole into memory");
    check("info whole + fallback", none.get("Sonic.zip") === "whole (server ignored Range)");
    check("info null stats", streamInfoLines(null).length === 1);
    const pre = new Map(streamInfoLines(Object.assign({}, stats, { preload: { state: "running", total: 100 * 1048576, bytes: 25 * 1048576 } })));
    check("info preload", pre.get("Preload") === "running, 25.0 MB / 100.0 MB", pre.get("Preload"));
}

// EJS_StreamStatus without a DOM: stalls -> notice, error, rate
{
    const messages = [];
    const files = [{ stats: { syncBytes: 0, aheadBytes: 0 }, bytesPerMs: 2500, rttMs: 30, inflight: new Set(), aheadRunning: 0 }];
    const emu = {
        config: { streamPauseNotice: 500 },
        streamFiles: files,
        streamLink: null,
        debug: false,
        streamSettings: () => ({ badge: "auto" }),
        frontend: { localization: (s) => s, displayMessage: (m) => messages.push(m) }
    };
    const st = new EJS_StreamStatus(emu);
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = () => 0;
    st.start();
    globalThis.setInterval = realSetInterval;
    check("onStall hooked", typeof files[0].onStall === "function");
    check("hidden when ok", st.state().visible === false);
    st.stall.add(800, 0);
    st.stall.lastAt = -STALL_JOIN_MS - 1;
    clearTimeout(st.flushTimer);
    st.flushStall();
    check("pause notice shown", messages.length === 1 && /^Paused 800 ms waiting for data$/.test(messages[0]), messages);
    check("amber after pause", st.state().level === "wait" && st.state().visible);
    check("last amber wait kept", st.stall.lastAmberMs === 800, st.stall.lastAmberMs);
    files[0].stats.aheadBytes = 1250000;
    st.lastAt -= 1000;
    st.tick();
    check("rate measured", st.mbit > 0, st.mbit);
    check("link mbit from file", Math.round(st.linkMbit()) === 20, st.linkMbit());
    files[0].inflight.add(3);
    st.tick();
    check("active from inflight", st.active === true);
    st.setError();
    check("error red", st.state().level === "error");
    st.setMode("off");
    check("off hides", !st.state().visible);
    st.stop();
    check("unhooked on stop", files[0].onStall === null);
}

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
