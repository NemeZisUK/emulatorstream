#!/usr/bin/env node
// Unit tests for the save store + sync (data/src/savestore.js) and the reference REST store (savestore-server.mjs).
// node tools/emulatorstream/test-savestore.mjs
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as S from "../../data/src/savestore.js";
import { createSaveStoreHandler } from "./savestore-server.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}
async function throws(name, fn, re) {
    try {
        await fn();
        check(name, false, "no error");
    } catch (e) {
        check(name, !re || re.test(e.message), e.message);
    }
}
const bytes = (s) => new TextEncoder().encode(s);
const text = (b) => b ? new TextDecoder().decode(b) : null;
const scope = { kind: "save", game: "Game-0123456789abcd", account: null };

// cleanPath
check("cleanPath plain", S.cleanPath("a.srm") === "a.srm");
check("cleanPath nested", S.cleanPath("PSP/SAVEDATA/X/DATA.BIN") === "PSP/SAVEDATA/X/DATA.BIN");
check("cleanPath backslash", S.cleanPath("a\\b") === "a/b");
check("cleanPath ..", S.cleanPath("../x") === null);
check("cleanPath abs", S.cleanPath("/x") === null);
check("cleanPath empty part", S.cleanPath("a//b") === null);
check("cleanPath non-string", S.cleanPath(5) === null);

// createSaveStore selection + notice
{
    let r = S.createSaveStore({}, { indexedDB: null });
    check("default local", r.mode === "local" && r.store instanceof S.EJS_LocalSaveStore);
    check("guest notice", r.notice === "Not signed in: saves stay on this device" && r.signedIn === false);
    r = S.createSaveStore({ saveAccount: "simon" }, { indexedDB: null });
    check("signed in: no notice", r.notice === null && r.signedIn === true);
    r = S.createSaveStore({ saveAccount: 7 }, { indexedDB: null });
    check("numeric account signed in", r.signedIn === true);
    r = S.createSaveStore({ saveAccount: "  " }, { indexedDB: null });
    check("blank account = guest", r.signedIn === false && r.notice !== null);
    r = S.createSaveStore({ saveNotice: false }, { indexedDB: null });
    check("notice off", r.notice === null);
    r = S.createSaveStore({ saveStorage: "none" });
    check("none mode", r.mode === "none" && r.notice === null);
    r = S.createSaveStore({ storageUrl: "https://x/saves", saveStorage: "none" });
    check("url beats none", r.mode === "rest");
    const host = { list: async () => [], get: async () => null, put: async () => {}, remove: async () => {} };
    r = S.createSaveStore({ storage: host, storageUrl: "https://x/saves" });
    check("host beats url", r.mode === "host" && r.notice === null);
    let err = null;
    try { S.createSaveStore({ storage: { list() {} } }); } catch (e) { err = e; }
    check("host missing methods throws", err && /list, get, put and remove/.test(err.message));
}

// Store contract, shared by memory / host / rest
async function contract(label, store) {
    check(label + " empty list", (await store.list(scope)).length === 0);
    check(label + " get missing", (await store.get(scope, "x.srm")) === null);
    await store.put(scope, "x.srm", bytes("one"), { mtime: 1700000000000 });
    await store.put(scope, "PSP/SAVEDATA/A/DATA.BIN", bytes("deep"), { mtime: 1700000001000 });
    const l = (await store.list(scope)).sort((a, b) => a.path.localeCompare(b.path));
    check(label + " list 2", l.length === 2 && l[0].path === "PSP/SAVEDATA/A/DATA.BIN" && l[1].path === "x.srm", l);
    check(label + " list size", l[1].size === 3, l);
    check(label + " list mtime", l[1].mtime === 1700000000000, l);
    check(label + " get", text(await store.get(scope, "x.srm")) === "one");
    check(label + " get nested", text(await store.get(scope, "PSP/SAVEDATA/A/DATA.BIN")) === "deep");
    await store.put(scope, "x.srm", bytes("two"));
    check(label + " overwrite", text(await store.get(scope, "x.srm")) === "two");
    const other = { ...scope, game: "Other-0123456789abcd" };
    check(label + " other game empty", (await store.list(other)).length === 0);
    const acct = { ...scope, account: "u-simon-0123456789abcd" };
    if (label !== "rest") check(label + " other account empty", (await store.list(acct)).length === 0);
    const st = { ...scope, kind: "state" };
    check(label + " other kind empty", (await store.list(st)).length === 0);
    await store.remove(scope, "x.srm");
    check(label + " removed", (await store.get(scope, "x.srm")) === null && (await store.list(scope)).length === 1);
    await store.remove(scope, "never.srm");
    check(label + " remove missing ok", true);
    await throws(label + " bad path", () => store.put(scope, "../evil", bytes("x")), /Bad save path/);
    await throws(label + " bad kind", () => store.list({ kind: "cheat", game: "g" }), /Bad save scope/);
    // Store keeps its own copy
    const buf = bytes("mutable");
    await store.put(scope, "m.srm", buf);
    buf[0] = 0x58;
    check(label + " copy on put", text(await store.get(scope, "m.srm")) === "mutable");
}

await contract("memory", new S.EJS_MemorySaveStore());
{
    const files = new Map();
    const k = (s, p) => s.kind + "|" + (s.account || "") + "|" + s.game + "|" + (p || "");
    const host = new S.EJS_HostSaveStore({
        list: async (s) => [...files].filter(([key]) => key.startsWith(k(s))).map(([key, v]) => ({ path: key.slice(k(s).length), size: v.data.length, mtime: v.mtime })),
        get: async (s, p) => files.has(k(s, p)) ? files.get(k(s, p)).data.buffer : null,   // ArrayBuffer is accepted
        put: async (s, p, data, meta) => { files.set(k(s, p), { data, mtime: meta.mtime }); },
        remove: async (s, p) => { files.delete(k(s, p)); }
    });
    await contract("host", host);
    const bad = new S.EJS_HostSaveStore({ list: async () => "nope", get: async () => null, put: async () => {}, remove: async () => {} });
    await throws("host bad list", () => bad.list(scope), /must return an array/);
    const unsafe = new S.EJS_HostSaveStore({ list: async () => [{ path: "../x" }, { path: "ok.srm", size: "3" }], get: async () => null, put: async () => {}, remove: async () => {} });
    const ul = await unsafe.list(scope);
    check("host list drops unsafe paths", ul.length === 1 && ul[0].path === "ok.srm" && ul[0].size === 3, ul);
}

// REST store against the reference server
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-savestore-"));
const handler = createSaveStoreHandler({ dir: tmp });
let lastAuth = [];
const server = http.createServer((req, res) => {
    lastAuth.push(req.headers.authorization || "");
    let p;
    try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400).end(); return; }
    if (p.startsWith("/fail/")) { res.writeHead(503).end(); return; }
    if (!handler(req, res, p, { "Access-Control-Allow-Origin": "*" })) res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
try {
    await contract("rest", new S.EJS_RestSaveStore({ url: base + "/saves/" }));
    check("rest guest folder", fs.existsSync(path.join(tmp, "guest", "save", scope.game, "PSP", "SAVEDATA", "A", "DATA.BIN")));
    check("rest mtime kept", Math.floor(fs.statSync(path.join(tmp, "guest", "save", scope.game, "PSP", "SAVEDATA", "A", "DATA.BIN")).mtimeMs) === 1700000001000);
    // Token = account folder
    const a = new S.EJS_RestSaveStore({ url: base + "/saves", token: "simon" });
    await a.put(scope, "t.srm", bytes("simon's"));
    const b = new S.EJS_RestSaveStore({ url: base + "/saves", token: "kelly" });
    check("rest account isolation", (await b.get(scope, "t.srm")) === null && text(await a.get(scope, "t.srm")) === "simon's");
    check("rest sends bearer", lastAuth.includes("Bearer simon"));
    // getToken: 401 → refresh once
    const tokHandler = createSaveStoreHandler({ dir: tmp, tokens: new Map([["good", "simon"]]) });
    const s2 = http.createServer((req, res) => {
        const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
        if (!tokHandler(req, res, p, {})) res.writeHead(404).end();
    });
    await new Promise((r) => s2.listen(0, "127.0.0.1", r));
    const base2 = "http://127.0.0.1:" + s2.address().port + "/saves";
    let calls = [];
    const refresh = new S.EJS_RestSaveStore({ url: base2, token: "stale", getToken: async (force) => { calls.push(force); return "good"; } });
    check("rest 401 refresh", text(await refresh.get(scope, "t.srm")) === "simon's" && calls.length === 1 && calls[0] === true, calls);
    const noTok = new S.EJS_RestSaveStore({ url: base2 });
    await throws("rest 401 message", () => noTok.list(scope), /HTTP 401 \(not signed in\?\)/);
    s2.close();
    await throws("rest 503", () => new S.EJS_RestSaveStore({ url: base + "/fail" }).list(scope), /HTTP 503/);
    await throws("rest unreachable", () => new S.EJS_RestSaveStore({ url: "http://127.0.0.1:1/saves" }).list(scope), /unreachable/);
    let thrown = null;
    try { new S.EJS_RestSaveStore({ url: "" }); } catch (e) { thrown = e; }
    check("rest empty url throws", thrown && /empty/.test(thrown.message));
    // Server refuses traversal
    const r = await fetch(base + "/saves/save/" + encodeURIComponent("..") + "/x");
    check("server rejects ..", r.status === 400);
    const r2 = await fetch(base + "/saves/cheat/g/");
    check("server rejects kind", r2.status === 400);
} finally {
    server.close();
}

// Sync with a fake folder
function fakeFS() {
    const files = new Map();
    let clock = 1000;
    return {
        files,
        tick: () => clock++,
        list: () => [...files].map(([p, v]) => ({ path: p, size: v.data.length, mtime: v.mtime })),
        read: (p) => files.get(p).data,
        write: (p, data) => files.set(p, { data: new Uint8Array(data), mtime: clock++ }),
        remove: (p) => files.delete(p)
    };
}
{
    const store = new S.EJS_MemorySaveStore();
    await store.put(scope, "game.srm", bytes("stored"), { mtime: 5 });
    await store.put(scope, "sub/bram.brm", bytes("bram"), { mtime: 6 });
    const f = fakeFS();
    const sync = new S.EJS_SaveSync({ store, scope, fs: f, intervalMs: 0 });
    const got = await sync.pull();
    check("pull count", got.files === 2 && got.bytes === 10, got);
    check("pull wrote", text(f.read("game.srm")) === "stored" && text(f.read("sub/bram.brm")) === "bram");
    await sync.check();
    check("no change no push", sync.stats.pushed === 0, sync.stats);
    // Same bytes rewritten (new mtime): no push
    f.write("game.srm", bytes("stored"));
    await sync.check();
    check("same content no push", sync.stats.pushed === 0, sync.stats);
    f.write("game.srm", bytes("changed"));
    await sync.check();
    check("changed pushed", sync.stats.pushed === 1 && text(await store.get(scope, "game.srm")) === "changed", sync.stats);
    f.write("new.sav", bytes("n"));
    await sync.check();
    check("new pushed", text(await store.get(scope, "new.sav")) === "n");
    f.remove("sub/bram.brm");
    await sync.check();
    check("delete pushed", (await store.get(scope, "sub/bram.brm")) === null && sync.stats.removed === 1);
    // Queued data is a copy: later writes to the folder don't change what's stored
    f.files.get("game.srm").data[0] = 0x43;
    check("stored copy untouched", text(await store.get(scope, "game.srm")) === "changed");
}
{
    // Failure → retry with backoff, error reported once per streak, nothing lost
    const store = new S.EJS_MemorySaveStore();
    let down = true, now = 0;
    const flaky = {
        list: (s) => store.list(s), get: (s, p) => store.get(s, p), remove: (s, p) => store.remove(s, p),
        put: async (s, p, d, m) => { if (down) throw new S.EJS_SaveStoreError("Save server unreachable"); return store.put(s, p, d, m); }
    };
    const f = fakeFS();
    const errors = [], stored = [];
    const sync = new S.EJS_SaveSync({ store: flaky, scope, fs: f, intervalMs: 0, retryMs: 100, now: () => now, onError: (e, n) => errors.push(n), onStored: (p) => stored.push(p) });
    await sync.pull();
    f.write("a.srm", bytes("A1"));
    await sync.check();
    check("fail reported", errors.length === 1 && errors[0] === 1 && sync.pending() === 1, { errors, p: sync.pending() });
    await sync.check();
    check("backoff: no retry yet", errors.length === 1);
    now = 150;
    f.write("a.srm", bytes("A2"));
    await sync.check();
    check("retry after backoff fails again", errors.length === 2 && errors[1] === 2 && sync.retryAt === 150 + 200, { errors, at: sync.retryAt });
    check("newest data queued", text(sync.queue.get("a.srm").data) === "A2");
    down = false;
    now = 400;
    await sync.check();
    check("recovered", text(await store.get(scope, "a.srm")) === "A2" && sync.failures === 0 && stored.includes("a.srm") && sync.pending() === 0);
    check("status", sync.status().pushed === 1 && sync.status().errors === 2 && sync.status().lastError === null, sync.status());
    // finish() forces the push even inside a backoff window
    down = true;
    f.write("b.srm", bytes("B"));
    await sync.check();
    down = false;
    await sync.finish();
    check("finish forces push", text(await store.get(scope, "b.srm")) === "B");
}
{
    // Pull failure propagates (caller then turns pushing off)
    const sync = new S.EJS_SaveSync({ store: { list: async () => { throw new S.EJS_SaveStoreError("Listing saves failed: HTTP 500"); } }, scope, fs: fakeFS(), intervalMs: 0 });
    await throws("pull error", () => sync.pull(), /HTTP 500/);
}
{
    // Legacy reader without IndexedDB
    check("legacy no idb", (await S.readLegacySaves(null, () => true)).length === 0);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`savestore: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
