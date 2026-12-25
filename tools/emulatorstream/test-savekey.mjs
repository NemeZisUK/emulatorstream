#!/usr/bin/env node
// Unit tests for per-game save folders (data/src/savekey.js).
// node tools/emulatorstream/test-savekey.mjs
import * as K from "../../data/src/savekey.js";

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) pass++;
    else {
        fail++;
        console.log("FAIL " + name + (extra !== undefined ? " → " + JSON.stringify(extra) : ""));
    }
}

const SHA = "a9993e364706816aba3e25717850c26c9cd0d89d";
const base = "https://games.example/play/index.html";

// hash + slug
check("hash 14 hex", /^[0-9a-f]{14}$/.test(K.hash("x")), K.hash("x"));
check("hash stable", K.hash("abc") === K.hash("abc"));
check("hash differs", K.hash("abc") !== K.hash("abd"));
check("hash empty", /^[0-9a-f]{14}$/.test(K.hash("")));
check("slug spaces", K.slug("Final Fight CD (Europe)") === "Final_Fight_CD_Europe", K.slug("Final Fight CD (Europe)"));
check("slug no leading dot", K.slug("..secret") === "secret", K.slug("..secret"));
check("slug empty → game", K.slug("///") === "game");
check("slug max", K.slug("a".repeat(100)).length === 40);
check("slug unicode", K.slug("ドラゴン") === "game");
check("slug keeps dash/dot", K.slug("tos-1.04") === "tos-1.04");

// stableUrl
check("url drops query", K.stableUrl("https://a.b/g/x.chd?sig=1&exp=2") === "https://a.b/g/x.chd");
check("url drops hash", K.stableUrl("https://a.b/g/x.chd#t") === "https://a.b/g/x.chd");
check("url relative", K.stableUrl("roms/x.zip", base) === "https://games.example/play/roms/x.zip");
check("url blob null", K.stableUrl("blob:https://a.b/123") === null);
check("url data null", K.stableUrl("data:application/octet-stream;base64,AA") === null);
check("url empty null", K.stableUrl("") === null);
check("url non-string", K.stableUrl(5) === null);

// priority
const all = { hostKey: "host-1", manifestId: "romm:4512", gameId: 77, bootSha1: SHA, url: "https://a.b/x.chd", name: "X" };
check("host wins", K.saveIdentity(all).kind === "host");
check("manifest id next", K.saveIdentity({ ...all, hostKey: undefined }).kind === "id");
check("gameId next", K.saveIdentity({ ...all, hostKey: "", manifestId: null }).kind === "gameid");
check("gameId string", K.saveIdentity({ gameId: "abc" }).kind === "gameid");
check("gameId 0 counts", K.saveIdentity({ gameId: 0 }).kind === "gameid");
check("gameId NaN ignored", K.saveIdentity({ gameId: NaN, name: "n" }).kind === "name");
check("sha1 next", K.saveIdentity({ bootSha1: SHA, url: "https://a.b/x.chd" }).kind === "sha1");
check("bad sha1 ignored", K.saveIdentity({ bootSha1: "1234", url: "https://a.b/x.chd" }).kind === "url");
check("sha1 case-insensitive", K.saveIdentity({ bootSha1: SHA.toUpperCase() }).key === K.saveIdentity({ bootSha1: SHA }).key);
check("url next", K.saveIdentity({ url: "https://a.b/x.chd", name: "X" }).kind === "url");
check("blob url → name", K.saveIdentity({ url: "blob:https://a.b/1", name: "Sonic.md" }).kind === "name");
check("nothing → game", K.saveIdentity({}).source === "name:game");

// keys
const romm = K.saveIdentity({ manifestId: "romm:4512" });
check("key readable", romm.key.startsWith("romm_4512-"), romm.key);
check("dir under root", romm.dir === "/data/saves/" + romm.key, romm.dir);
check("source", romm.source === "id:romm:4512");
check("gameId label", K.saveIdentity({ gameId: 12 }).key.startsWith("game12-"));
check("sha1 label", K.saveIdentity({ bootSha1: SHA }).key.startsWith("a9993e364706-"));
const u1 = K.saveIdentity({ url: "https://one.example/psx/Disc%201.cue" });
const u2 = K.saveIdentity({ url: "https://two.example/psx/Disc%201.cue" });
const u3 = K.saveIdentity({ url: "https://one.example/other/Disc%201.cue" });
check("url label decoded", u1.key.startsWith("Disc_1-"), u1.key);
check("same name, other server → other key", u1.key !== u2.key);
check("same name, other folder → other key", u1.key !== u3.key);
check("signed URL query ignored", K.saveIdentity({ url: "https://one.example/psx/Disc%201.cue?sig=9" }).key === u1.key);
check("gameId 1 vs '1' same", K.saveIdentity({ gameId: 1 }).key === K.saveIdentity({ gameId: "1" }).key);
check("kinds don't collide", K.saveIdentity({ gameId: "x" }).key !== K.saveIdentity({ manifestId: "x" }).key);
check("key is one path segment", !K.saveIdentity({ manifestId: "a/b/../c" }).key.includes("/"));
check("key no dots-only", !/^\.+-/.test(K.saveIdentity({ manifestId: "..." }).key));

// accounts
const a1 = K.saveIdentity({ manifestId: "romm:1", account: "simon" });
const a2 = K.saveIdentity({ manifestId: "romm:1", account: "kelly" });
check("account folder", a1.dir === "/data/saves/" + a1.account + "/" + a1.key, a1.dir);
check("account prefix", a1.account.startsWith("u-simon-"), a1.account);
check("two accounts, same game → other dirs", a1.dir !== a2.dir && a1.key === a2.key);
check("no account → null", K.saveIdentity({ manifestId: "romm:1" }).account === null);
check("numeric account", K.saveIdentity({ manifestId: "x", account: 5 }).account.startsWith("u-5-"));
check("empty account ignored", K.saveIdentity({ manifestId: "x", account: " " }).account === null);
check("account slash safe", !K.saveIdentity({ manifestId: "x", account: "a/b" }).account.includes("/"));

// state keys
check("state key", K.stateKey(romm) === romm.key + ".state");
check("state key account", K.stateKey(a1) === a1.account + "/" + a1.key + ".state");

// legacy file names
const names = ["Sonic.srm", "Sonic.state", "Sonic.Disc2.srm", "Sonic 2.srm", "Sonic.pure.zip", "Sonics.srm", "Sonic", "Sonic.", "Other.srm", "Sonic.srm.bak"];
const got = K.legacySaveNames(names, "/Sonic.md");
check("legacy match", JSON.stringify(got) === JSON.stringify(["Sonic.srm", "Sonic.state", "Sonic.pure.zip"]), got);
check("legacy cue stem", JSON.stringify(K.legacySaveNames(["Game (Disc 1).srm", "Game (Disc 1).mcr"], "/Game (Disc 1).cue")) === JSON.stringify(["Game (Disc 1).srm", "Game (Disc 1).mcr"]));
check("legacy dotted stem", JSON.stringify(K.legacySaveNames(["tos-1.04.nvr", "tos-1.srm"], "tos-1.04.st")) === JSON.stringify(["tos-1.04.nvr"]));
check("legacy none", K.legacySaveNames([], "/x.md").length === 0);
check("contentStem no ext", K.contentStem("/RUN") === "RUN");
check("contentStem path", K.contentStem("/a/b/Game.v2.chd") === "Game.v2");

// shared core folders vs game/account folders
check("core folder shared", K.isSharedSaveFolder("PCSX-ReARMed") && K.isSharedSaveFolder("Genesis Plus GX") && K.isSharedSaveFolder("DOSBox-pure"));
check("game folder not shared", !K.isSharedSaveFolder(romm.key) && !K.isSharedSaveFolder(K.saveIdentity({}).key));
check("account folder not shared", !K.isSharedSaveFolder(a1.account));

console.log(`test-savekey: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
