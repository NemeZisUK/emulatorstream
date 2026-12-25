#!/usr/bin/env node
// Unit tests for the save state slots (data/src/statestore.js) over the memory, host and REST stores.
// node tools/emulatorstream/test-statestore.mjs
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as S from "../../data/src/savestore.js";
import { EJS_StateSlots, slotId, SLOT_IDS } from "../../data/src/statestore.js";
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
const game = { game: "Alien-0123456789abcd", account: null };

// slotId
check("slotId 1", slotId(1) === "1");
check("slotId '9'", slotId("9") === "9");
check("slotId auto", slotId("AUTO") === "auto");
check("slotId 0", slotId(0) === null);
check("slotId 10", slotId(10) === null);
check("slotId junk", slotId("../x") === null);
check("slotId null", slotId(null) === null);
check("SLOT_IDS 10", SLOT_IDS.length === 10);

async function contract(label, makeStore) {
    const store = await makeStore();
    const slots = new EJS_StateSlots(store, game, { core: "pcsx_rearmed", game: "Alien Trilogy" });
    check(label + " empty list", (await slots.list()).length === 0);
    check(label + " empty load", (await slots.load(1)) === null);
    check(label + " empty thumb", (await slots.thumbnail(1)) === null);
    check(label + " remove empty", (await slots.remove(1)) === false);

    const m1 = await slots.save(1, bytes("state-one"), { data: bytes("PNG1"), type: "image/png", width: 320, height: 240 }, 1000);
    check(label + " meta slot", m1.slot === "1" && m1.size === 9 && m1.time === 1000, m1);
    check(label + " meta thumb", m1.thumb === "slot-1.png" && m1.thumbType === "image/png" && m1.width === 320);
    check(label + " meta info", m1.core === "pcsx_rearmed" && m1.game === "Alien Trilogy");
    check(label + " load 1", text(await slots.load("1")) === "state-one");
    const t1 = await slots.thumbnail(1);
    check(label + " thumb 1", t1 && text(t1.data) === "PNG1" && t1.type === "image/png");

    await slots.save(3, bytes("state-three"), null, 3000);
    await slots.save("auto", bytes("state-auto"), { data: bytes("JPG"), type: "image/jpeg" }, 2000);
    let list = await slots.list();
    check(label + " list 3", list.length === 3, list.map((x) => x.slot));
    check(label + " list newest first", list.map((x) => x.slot).join(",") === "3,auto,1", list.map((x) => x.slot));
    check(label + " list no thumb", list[0].thumb === null && list[0].thumbType === null);
    check(label + " list auto jpg", list[1].thumbType === "image/jpeg" && list[1].thumb === "slot-auto.jpg");
    check(label + " list size", list[2].size === 9);

    // Overwrite with a different thumbnail type: old thumbnail removed
    await slots.save(1, bytes("state-one-b"), { data: bytes("WEBP"), type: "image/webp", width: 160, height: 120 }, 4000);
    const files = (await store.list({ kind: "state", ...game })).map((f) => f.path).sort();
    check(label + " old thumb gone", !files.includes("slot-1.png") && files.includes("slot-1.webp"), files);
    check(label + " overwrite load", text(await slots.load(1)) === "state-one-b");
    list = await slots.list();
    check(label + " overwrite first", list[0].slot === "1" && list[0].time === 4000 && list[0].width === 160, list[0]);

    // Overwrite without thumbnail: thumbnail removed
    await slots.save(1, bytes("state-one-c"), null, 5000);
    check(label + " thumb removed", (await slots.thumbnail(1)) === null);

    // Bad type thumbnail ignored
    const mBad = await slots.save(2, bytes("s2"), { data: bytes("GIF"), type: "image/gif" }, 6000);
    check(label + " gif ignored", mBad.thumb === null);

    // Remove
    check(label + " remove 3", (await slots.remove(3)) === true);
    check(label + " removed load", (await slots.load(3)) === null);
    check(label + " removed list", !(await slots.list()).some((x) => x.slot === "3"));

    // Errors
    await throws(label + " bad slot save", () => slots.save(0, bytes("x")), /slot/);
    await throws(label + " bad slot load", () => slots.load("x"), /slot/);
    await throws(label + " empty state", () => slots.save(4, new Uint8Array(0)), /Empty/);

    // Slots of another game / account are separate
    const other = new EJS_StateSlots(store, { game: "Other-0123456789abcd", account: null });
    check(label + " other game empty", (await other.list()).length === 0);
    // REST servers take the account from the token, not the scope
    if (label !== "rest") {
        const acct = new EJS_StateSlots(store, { game: game.game, account: "u-simon-1234" });
        check(label + " other account empty", (await acct.list()).length === 0);
        await acct.save(1, bytes("acct"), null, 1);
        check(label + " account kept apart", text(await slots.load(1)) === "state-one-c" && text(await acct.load(1)) === "acct");
    }

    // Saves (kind save) don't show up as states
    await store.put({ kind: "save", ...game }, "slot-5.state", bytes("not a state"));
    check(label + " save kind apart", !(await slots.list()).some((x) => x.slot === "5"));

    // Concurrent save + load: load sees the whole new state
    const p1 = slots.save(6, bytes("first"), null, 7000);
    const p2 = slots.load(6);
    const p3 = slots.save(6, bytes("second"), null, 8000);
    const p4 = slots.load(6);
    await Promise.all([p1, p3]);
    check(label + " queued load 1", text(await p2) === "first");
    check(label + " queued load 2", text(await p4) === "second");
}

// Memory store
await contract("memory", () => new S.EJS_MemorySaveStore());

// Host object store (wraps a memory store)
await contract("host", () => {
    const inner = new S.EJS_MemorySaveStore();
    return new S.EJS_HostSaveStore({
        list: (s) => inner.list(s), get: (s, p) => inner.get(s, p),
        put: (s, p, d, m) => inner.put(s, p, d, m), remove: (s, p) => inner.remove(s, p)
    });
});

// REST store against the reference server
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "es-statestore-"));
const handler = createSaveStoreHandler({ dir });
const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (!handler(req, res, p, {})) res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port + "/saves";
await contract("rest", () => new S.EJS_RestSaveStore({ url: base, token: "simon" }));

// Missing meta: slot still listed from the state file
{
    const store = new S.EJS_MemorySaveStore();
    await store.put({ kind: "state", ...game }, "slot-7.state", bytes("raw"), { mtime: 123 });
    await store.put({ kind: "state", ...game }, "slot-7.png", bytes("P"), { mtime: 123 });
    await store.put({ kind: "state", ...game }, "slot-8.json", bytes("{}"), { mtime: 1 });
    await store.put({ kind: "state", ...game }, "junk.txt", bytes("x"));
    const list = await new EJS_StateSlots(store, game).list();
    check("no meta listed", list.length === 1 && list[0].slot === "7" && list[0].time === 123 && list[0].thumbType === "image/png", list);
}
// Broken meta JSON
{
    const store = new S.EJS_MemorySaveStore();
    await store.put({ kind: "state", ...game }, "slot-2.state", bytes("raw"), { mtime: 55 });
    await store.put({ kind: "state", ...game }, "slot-2.json", bytes("{not json"), { mtime: 55 });
    const list = await new EJS_StateSlots(store, game).list();
    check("broken meta", list.length === 1 && list[0].time === 55, list);
}

server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(pass + "/" + (pass + fail) + " passed");
process.exit(fail ? 1 : 0);
