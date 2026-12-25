# Save storage API

Where EmulatorStream.js keeps a player's saves between visits. Saves are the player's own data, so they are the one
thing allowed to persist (game data never is). How games are told apart is in [saves.md](saves.md).

## Scope

Every call names a scope:

```js
{ kind: "save", game: "Alien_Trilogy_USA-1dbcbe8e5d1c42", account: "u-simon-1149cf91f6e157" }
```

| Field | Meaning |
|---|---|
| `kind` | `save` (in-game saves: SRAM, memory cards, NVRAM, drive changes), `state` (save state slots: `slot-<n>.state` + `.webp`/`.jpg` picture + `.json` meta, n = 1-9 or `auto`, see [saves.md](saves.md#save-states)), `disk` (disk write overlays: `<disk path>.esov`, the changed pages of a floppy/hard disk image, see [saves.md](saves.md#disk-writes)). |
| `game` | the game's save key (`EJS_emulator.saveIdentity().key`) |
| `account` | account folder from `EJS_saveAccount`, or `null` |

A game's saves are a set of files with relative paths (`PCSX-ReARMed/Alien Trilogy (USA).srm`,
`PPSSPP/PSP/SAVEDATA/ULUS10062DATA/DATA.BIN`). Paths use `/`, never start with `/` and never contain `.` or `..`
parts.

## Choosing a store (host page)

First match wins:

```js
// 1. Your own object (any backend: your API, a WebSocket, a file picker, ...)
window.EJS_storage = {
    async list(scope)                    { return [{ path, size, mtime }]; },
    async get(scope, path)               { return bytes; },      // Uint8Array / ArrayBuffer / Blob, or null
    async put(scope, path, data, meta)   { /* data: Uint8Array copy, meta.mtime: ms */ },
    async remove(scope, path)            { }
};

// 2. A REST server (spec below)
window.EJS_storageUrl = "https://example.com/api/emulatorstream/saves";
window.EJS_storageToken = "…";                         // optional bearer token
window.EJS_storageGetToken = async (refresh) => "…";   // optional; called again with refresh=true after a 401
window.EJS_storageCredentials = true;                  // send cookies cross-origin (fetch credentials "include")

// 3. Nothing kept after the visit (Export / Import buttons still work)
window.EJS_saveStorage = "none";

// 4. Default: this browser (IndexedDB database "EmulatorStream-saves")
```

Saves belong to the signed-in account: when the host has a login, give the store for that account (1 or 2) and set
`EJS_saveAccount`. With the browser store and no account, the player is shown "Not signed in: saves stay on this
device" (`EJS_saveNotice = false` hides it).

Errors: throw (or reject) from any method. A failed `list`/`get` at start means the game runs without writing back
for that visit; a failed `put`/`remove` is retried after 5 s, doubling up to 1 min, and the player is told once.

## REST server

`<base>` = `EJS_storageUrl` without a trailing `/`. Path parts are URL-encoded. The server works out the account
from the request (session cookie or bearer token); the account is not in the URL.

| Request | Answer |
|---|---|
| `GET <base>/<kind>/<game>/` | `200 {"files":[{"path":"…","size":123,"mtime":1767000000000}]}`; `404` = no files |
| `GET <base>/<kind>/<game>/<path>` | `200` file bytes; `404` = missing |
| `PUT <base>/<kind>/<game>/<path>` | body = file bytes, `Content-Type: application/octet-stream`, `X-EJS-Mtime: <ms>` → `2xx` |
| `DELETE <base>/<kind>/<game>/<path>` | `2xx`, or `404` if it wasn't there |
| `401` | with `EJS_storageGetToken`: token refreshed and the request sent once more |

Requests use `cache: "no-store"`. Cross-origin servers must answer the preflight: `Access-Control-Allow-Methods:
GET, HEAD, PUT, DELETE`, `Access-Control-Allow-Headers: Authorization, Content-Type, X-EJS-Mtime` (and
`Access-Control-Allow-Credentials: true` + an exact origin when cookies are used).

Reference server: `tools/emulatorstream/savestore-server.mjs`, run by the dev server with `--save-dir DIR`
(`/saves/`, files in `DIR/<account>/<kind>/<game>/<path>`, account = bearer token or `guest`). It is for testing:
it has no real login.

## How syncing works

1. Before the core starts: `list` + `get` every file into the game folder (memory).
2. Every 2 s, after each RetroArch save, when the tab is hidden and on exit: the folder is compared with what was
   last loaded/stored (size + time, then CRC32), and only new/changed files are `put`, removed files `remove`d.
3. Writes run one at a time in the background; the newest data for a path wins.

`EJS_emulator.saveStorage()` shows the mode and counters; `await EJS_emulator.flushSaves()` waits until everything
is stored.
