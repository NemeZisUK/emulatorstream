#!/usr/bin/env node
// Unit tests for the RetroAchievements glue (data/src/cheevos.js) and proxy (ra-proxy.mjs).
// node tools/emulatorstream/test-cheevos.mjs
import { EventEmitter } from "node:events";
import { EJS_Cheevos, EJS_CheevosError, ACCOUNT_KEY, HARDCORE_APPROVED, HARDCORE_BLOCKS, readStoredAccount, storeAccount, forgetAccount, pickAccount, hardcoreWanted, discForPath } from "../../data/src/cheevos.js";
import { checkTarget, clientUserAgent, createRaProxyHandler } from "./ra-proxy.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " -> " + JSON.stringify(extra) : ""));
    }
}

// checkTarget
check("target dorequest", checkTarget("http://retroachievements.org/dorequest.php") === "https://retroachievements.org/dorequest.php");
check("target https kept", checkTarget("https://retroachievements.org/dorequest.php?r=x") === "https://retroachievements.org/dorequest.php?r=x");
check("target badge", checkTarget("https://media.retroachievements.org/Badge/123_lock.png") !== null);
check("target other path", checkTarget("https://retroachievements.org/user/x") === null);
check("target other host", checkTarget("https://example.com/dorequest.php") === null);
check("target lookalike host", checkTarget("https://retroachievements.org.evil.com/dorequest.php") === null);
check("target userinfo", checkTarget("https://a:b@retroachievements.org/dorequest.php") === null);
check("target port", checkTarget("https://retroachievements.org:8443/dorequest.php") === null);
check("target ftp", checkTarget("ftp://retroachievements.org/dorequest.php") === null);
check("target junk", checkTarget("not a url") === null);
check("target badge not png", checkTarget("https://media.retroachievements.org/Badge/1.js") === null);

// clientUserAgent
check("ua ours kept", clientUserAgent("EmulatorStream.js/0.1 (Web) rcheevos genesis_plus_gx/1.7") === "EmulatorStream.js/0.1 (Web) rcheevos genesis_plus_gx/1.7");
check("ua retroarch replaced", clientUserAgent("RetroArch/1.19.1 (Linux)") === "EmulatorStream.js/0.1 (Web)");
check("ua empty", clientUserAgent(undefined) === "EmulatorStream.js/0.1 (Web)");
check("ua newline", clientUserAgent("EmulatorStream.js/0.1\r\nX: y") === "EmulatorStream.js/0.1 (Web)");
check("ua no version", clientUserAgent("EmulatorStream.js (Web)") === "EmulatorStream.js/0.1 (Web)");

// proxy handler with a fake upstream
function fakeReq(method, headers, body) {
    const r = new EventEmitter();
    r.method = method;
    r.headers = headers;
    setImmediate(() => { if (body) r.emit("data", Buffer.from(body)); r.emit("end"); });
    return r;
}
async function call(handler, method, headers, body) {
    let res;
    const done = new Promise((resolve) => { res = { writeHead(s, h) { this.s = s; this.h = h; return this; }, end(b) { resolve({ status: this.s, headers: this.h, body: b }); } }; });
    const handled = handler(fakeReq(method, headers, body), res, "/ra", { "Access-Control-Allow-Origin": "*" });
    return handled ? done : null;
}
const seen = [];
const logs = [];
const upstream = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ Success: true }), { status: 200, headers: { "content-type": "application/json" } });
};
const h = createRaProxyHandler({ fetchImpl: upstream, log: (m) => logs.push(m) });
check("other path not handled", h(fakeReq("GET", {}), {}, "/games/x", {}) === false);
let r = await call(h, "POST", { "x-ra-target": "http://retroachievements.org/dorequest.php", "x-ra-user-agent": "RetroArch/1.19" }, "r=login2&u=me&p=SECRETPW");
check("post 200", r.status === 200, r.status);
check("post upstream https", seen[0] && seen[0].url === "https://retroachievements.org/dorequest.php");
check("post ua forced honest", seen[0] && seen[0].init.headers["User-Agent"] === "EmulatorStream.js/0.1 (Web)");
check("post body passed", seen[0] && seen[0].init.body.toString() === "r=login2&u=me&p=SECRETPW");
check("post cors", r.headers["Access-Control-Allow-Origin"] === "*");
check("post no-store", r.headers["Cache-Control"] === "no-store");
check("log has no body", logs.length === 1 && !/SECRETPW|login2/.test(logs[0]), logs);
r = await call(h, "GET", { "x-ra-target": "https://evil.example/dorequest.php" });
check("bad target 403", r.status === 403 && seen.length === 1);
r = await call(h, "PUT", { "x-ra-target": "https://retroachievements.org/dorequest.php" });
check("put 405", r.status === 405);
r = await call(h, "OPTIONS", {});
check("options 204", r.status === 204);
r = await call(h, "POST", { "x-ra-target": "https://retroachievements.org/dorequest.php" }, "x".repeat(70000));
check("big body 413", r.status === 413);
const hDown = createRaProxyHandler({ fetchImpl: async () => { throw new Error("down"); } });
r = await call(hDown, "GET", { "x-ra-target": "https://media.retroachievements.org/Badge/1.png" });
check("upstream down 502", r.status === 502);

// EJS_Cheevos
const c0 = new EJS_Cheevos({ proxy: "https://host/ra" });
check("not configured", !c0.configured && c0.cfgLines() === "cheevos_enable = false\n");
const c = new EJS_Cheevos({ proxy: "https://host/ra", user: ' me"\n', token: "tok\\en", hash: "8E2C29A1E65111FE2078359E685E7943" });
check("configured", c.configured);
const cfg = c.cfgLines();
check("cfg enable", /^cheevos_enable = true$/m.test(cfg));
check("cfg softcore", /^cheevos_hardcore_mode_enable = false$/m.test(cfg));
check("cfg user cleaned", /^cheevos_username = "me"$/m.test(cfg), cfg);
check("cfg token cleaned", /^cheevos_token = "token"$/m.test(cfg), cfg);
check("cfg no password", !/password/.test(cfg));
check("hash lower", c.gameHash() === "8e2c29a1e65111fe2078359e685e7943");
check("hash fn", new EJS_Cheevos({ hash: () => "0123456789abcdef0123456789abcdef" }).gameHash() === "0123456789abcdef0123456789abcdef");
check("hash bad", new EJS_Cheevos({ hash: "xyz" }).gameHash() === null && new EJS_Cheevos({}).gameHash() === null);

// Manifest hashes + disc swaps
{
    const H = (n) => String(n).repeat(32).slice(0, 32);
    const set = { raHash: H(1), discs: [{ path: "Game (Disc 1).chd", raHash: H(1) }, { path: "sub/Game (Disc 2).chd", raHash: H(2) }, { path: "Game (Disc 3).chd" }] };
    const cm = new EJS_Cheevos({ manifest: () => set });
    check("manifest game hash", cm.gameHash() === H(1) && cm.gameHash("") === H(1));
    check("disc by rel path", cm.gameHash("/game/sub/Game (Disc 2).chd") === H(2));
    check("disc by name", cm.gameHash("/other/Game (Disc 2).chd") === H(2));
    check("disc by name, case", cm.gameHash("/x/GAME (DISC 1).CHD") === H(1));
    check("disc without hash = core hashes", cm.gameHash("/game/Game (Disc 3).chd") === null);
    check("unknown disc = core hashes", cm.gameHash("/game/Other.cue") === null);
    check("no top hash = first disc", new EJS_Cheevos({ manifest: () => ({ discs: set.discs }) }).gameHash() === H(1));
    const host = new EJS_Cheevos({ hash: H(9), manifest: () => set });
    check("host string wins for game", host.gameHash() === H(9));
    check("host string not used for discs of a set", host.gameHash("/game/sub/Game (Disc 2).chd") === H(2));
    check("host string, single image insert", new EJS_Cheevos({ hash: H(9) }).gameHash("/game/x.chd") === H(9));
    check("manifest single image insert", new EJS_Cheevos({ manifest: () => ({ raHash: H(3) }) }).gameHash("/game/x.chd") === H(3));
    let seen = null;
    const fnHost = new EJS_Cheevos({ hash: (p) => { seen = p; return p.includes("Disc 2") ? H(7) : null; }, manifest: () => set });
    check("host fn gets path", fnHost.gameHash("/g/Game (Disc 2).chd") === H(7) && seen === "/g/Game (Disc 2).chd");
    check("host fn null → manifest", fnHost.gameHash("/g/Game (Disc 1).chd") === H(1) && fnHost.gameHash() === H(1) && seen === "");
    check("manifest throws → none", new EJS_Cheevos({ manifest: () => { throw new Error("x"); } }).gameHash() === null);
    check("bad manifest hash ignored", new EJS_Cheevos({ manifest: () => ({ raHash: "nope" }) }).gameHash() === null);
    check("hook passes path", new EJS_Cheevos({ manifest: () => set }).moduleHooks().esCheevosHash("/g/Game (Disc 2).chd") === H(2));
    check("discForPath none", discForPath([{ path: "a.chd" }], "/b.chd") === null);
}

const calls = [];
const cf = new EJS_Cheevos({ proxy: "https://host/ra", user: "u", token: "t", fetch: async (url, init) => { calls.push({ url, init }); return new Response(new Uint8Array([1, 2, 3]), { status: 200 }); } });
let resp = await cf.request("http://retroachievements.org/dorequest.php", "r=ping", "EmulatorStream.js/0.1 (Web) x/1");
check("request post", calls[0].init.method === "POST" && calls[0].init.body === "r=ping" && calls[0].url === "https://host/ra");
check("request target header", calls[0].init.headers["X-RA-Target"] === "http://retroachievements.org/dorequest.php");
check("request ua header", calls[0].init.headers["X-RA-User-Agent"] === "EmulatorStream.js/0.1 (Web) x/1");
check("request no credentials", calls[0].init.credentials === "omit" && calls[0].init.cache === "no-store");
check("request body bytes", resp.status === 200 && resp.body.length === 3);
resp = await cf.request("https://media.retroachievements.org/Badge/1.png", null, "");
check("request get", calls[1].init.method === "GET" && calls[1].init.body === undefined);
check("request count", cf.requests === 2);
const hooks = cf.moduleHooks();
check("hooks", typeof hooks.esCheevosRequest === "function" && typeof hooks.esCheevosEvent === "function" && typeof hooks.esCheevosHash === "function");
let got = null;
const ce = new EJS_Cheevos({ onEvent: (e) => { got = e; } });
ce.moduleHooks().esCheevosEvent({ type: "unlock", id: 5, title: "T", description: "D", value: 10 });
check("event forwarded", got && got.type === "unlock" && ce.events.length === 1);
const cThrow = new EJS_Cheevos({ onEvent: () => { throw new Error("x"); } });
const warn = console.warn; console.warn = () => {};
cThrow.event({ type: "x" });
console.warn = warn;
check("event handler error contained", cThrow.events.length === 1);

// login
const ok = await EJS_Cheevos.login({ proxy: "https://host/ra", user: "me", password: "pw", fetch: async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ Success: true, User: "Me", Token: "abc" })); } });
check("login ok", ok.token === "abc" && ok.user === "Me");
check("login body", /r=login2/.test(calls[2].init.body) && calls[2].init.headers["X-RA-Target"] === "https://retroachievements.org/dorequest.php");
try {
    await EJS_Cheevos.login({ proxy: "p", user: "me", password: "bad", fetch: async () => new Response(JSON.stringify({ Success: false, Error: "Invalid user/password combination.", Code: "invalid_credentials" }), { status: 401 }) });
    check("login bad throws", false);
} catch (e) {
    check("login bad throws", e instanceof EJS_CheevosError && e.code === "invalid_credentials" && /Invalid/.test(e.message), e.message);
}
try {
    await EJS_Cheevos.login({ proxy: "p", user: "me", password: "x", fetch: async () => new Response("<html>", { status: 502 }) });
    check("login non-json throws", false);
} catch (e) {
    check("login non-json throws", e instanceof EJS_CheevosError && /HTTP 502/.test(e.message), e.message);
}

// account store + pick
class MemStorage {
    constructor() { this.m = new Map(); }
    getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
    setItem(k, v) { this.m.set(k, String(v)); }
    removeItem(k) { this.m.delete(k); }
}
const st = new MemStorage();
check("stored none", readStoredAccount(st) === null);
storeAccount(st, { user: " Me ", token: " tok " });
check("stored roundtrip", JSON.stringify(readStoredAccount(st)) === JSON.stringify({ user: "Me", token: "tok" }));
check("stored no password", !/password|pw/i.test(st.getItem(ACCOUNT_KEY)));
st.setItem(ACCOUNT_KEY, "{bad");
check("stored junk", readStoredAccount(st) === null);
st.setItem(ACCOUNT_KEY, JSON.stringify({ user: "a" }));
check("stored no token", readStoredAccount(st) === null);
storeAccount(st, { user: "Me", token: "tok" });
let a = pickAccount({}, st);
check("pick player", a.source === "player" && a.user === "Me" && a.token === "tok" && a.canSignIn);
a = pickAccount({ raUser: "Host", raToken: "ht" }, st);
check("pick host wins", a.source === "host" && a.user === "Host" && !a.canSignIn);
a = pickAccount({ raUser: "Host" }, st);
check("pick host user only → player", a.source === "player");
a = pickAccount({ raAccount: () => ({}) }, st);
check("pick host getter", a.source === "host" && a.user === "" && !a.canSignIn);
a = pickAccount({ raLogin: false }, st);
check("pick login off", a.source === "none" && !a.canSignIn && a.user === "");
a = pickAccount({}, null);
check("pick no storage", a.source === "none" && !a.canSignIn);
forgetAccount(st);
a = pickAccount({}, st);
check("pick after forget", a.source === "none" && a.canSignIn);
forgetAccount({ removeItem() { throw new Error("blocked"); } });
check("forget blocked ok", true);

// hardcore
check("hardcore off default", !hardcoreWanted({}));
check("hardcore not approved", HARDCORE_APPROVED === false && !hardcoreWanted({ raHardcore: true }));
check("hardcore test flag", hardcoreWanted({ raHardcore: true, raHardcoreTest: true }));
check("hardcore test flag alone", !hardcoreWanted({ raHardcoreTest: true }));
const hc = new EJS_Cheevos({ proxy: "p", user: "u", token: "t", hardcore: true });
check("hardcore cfg", /^cheevos_hardcore_mode_enable = true$/m.test(hc.cfgLines()) && hc.hardcoreActive);
check("hardcore inactive without account", !new EJS_Cheevos({ proxy: "p", hardcore: true }).hardcoreActive);
check("hardcore blocks list", ["loadState", "rewind", "slowMotion", "cheats"].every((k) => typeof HARDCORE_BLOCKS[k] === "string"));
check("badges default on", /^cheevos_badges_enable = true$/m.test(c.cfgLines()));
check("badges off", /^cheevos_badges_enable = false$/m.test(new EJS_Cheevos({ proxy: "p", user: "u", token: "t", badges: false }).cfgLines()));

// host getter
const cg = new EJS_Cheevos({ proxy: "p", source: "host", getAccount: async () => ({ user: " G ", token: "gt" }) });
check("getter before", !cg.configured);
check("getter resolves", (await cg.resolveAccount()) === true && cg.user === "G" && cg.token === "gt" && cg.getAccount === null);
const cgSync = new EJS_Cheevos({ proxy: "p", getAccount: () => ({ user: "S", token: "st" }) });
check("getter sync", (await cgSync.resolveAccount()) && cgSync.user === "S");
const cgBad = new EJS_Cheevos({ proxy: "p", user: "x", token: "y", getAccount: async () => { throw new Error("no link"); } });
check("getter error → off", (await cgBad.resolveAccount()) === false && cgBad.accountError === "no link" && cgBad.cfgLines() === "cheevos_enable = false\n");
const cgNull = new EJS_Cheevos({ proxy: "p", getAccount: async () => null });
check("getter null → off", (await cgNull.resolveAccount()) === false && !cgNull.accountError);
check("no getter keeps", (await new EJS_Cheevos({ proxy: "p", user: "u", token: "t" }).resolveAccount()) === true);

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
