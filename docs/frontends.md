# Other EmulatorJS frontends: Gaseous Server and Retrom

Drop-in notes for two self-hosted game libraries that embed stock EmulatorJS. Both read the same page API, so swapping
in our `data/` folder works the same way as on any EmulatorJS site ([embedding.md §2](embedding.md#2-already-running-emulatorjs)).
For RomM see [romm.md](romm.md).

**Status:** Gaseous Server was tested on a real install (2.0.1, 2026-12-30); its install guide and installer are in
[integrations/gaseous](../integrations/gaseous/README.md), and the Gaseous rows below are from that test. Retrom is
read from its source (main branch, 2026-12-26), not tested yet; things marked "check" need a test install.

## Summary

| | Gaseous Server | Retrom |
|---|---|---|
| Licence | AGPL-3.0 (.NET + MariaDB) | GPL-3.0 (Rust server, React web client) |
| EmulatorJS | git submodule, cores mirrored from the CDN at image build time | served from the server's public folder |
| Player data path | `/emulators/EmulatorJS/data/` | `<api>/rest/public/emulator-js/data/` |
| Game URL | `/api/v1.1/Games/<game>/roms/<rom>/<file name>` | `<api>/rest/file/<file id>` (no file name) |
| `Range` on game files | **no** (`FileStreamResult` without range processing) | **no** (streams the whole file, always 200) |
| BIOS URL | `Range` yes (`PhysicalFile`, range on) | none passed |
| Cross-origin isolation | COOP `same-origin` + COEP `require-corp` on the emulator page (works over HTTPS only) | yes: COOP `same-origin` + COEP `credentialless` on every response |
| Threads | `EJS_threads` = `requireThreads` from `cores.json` when SharedArrayBuffer exists (our release has no `cores.json`: the `gaseous` profile decides) | `EJS_threads` = SharedArrayBuffer exists |
| Saves | own sync: `getSaveFile()` every 10 s + on exit, restore in `EJS_onGameStart` | own sync: `getSaveFilePath()` + FS read/write, `loadSaveFiles()` |
| States | `EJS_onSaveState` upload, `EJS_loadStateURL`, own state picker | `gameManager.getState()` + `/screenshot.png`, slots on the server |
| Multi-file games | rom groups (one zip per group, built by the server ahead of time) | one file per launch (`defaultFileId`) |

**What works without any change on their side:** the player, our cores (no CDN calls), BIOS checks, threads (Retrom),
saves through their own sync. **What doesn't stream:** games. With no `Range` the player falls back to loading the
whole file into RAM, same as stock EmulatorJS but without the IndexedDB copy. Discs bigger than the RAM budget get the
"too big to load without streaming" error instead of filling the tab
([streaming-settings.md](streaming-settings.md)).

## Gaseous Server

### Install

Docker: [integrations/gaseous](../integrations/gaseous/README.md) (`install.sh` bind-mounts our `data/` over
`/App/wwwroot/emulators/EmulatorJS/data`, read-only). From source: replace `wwwroot/emulators/EmulatorJS/data/` with
our `data/` and skip `build/scripts/get-ejs-git.sh` (it re-checks out upstream and pulls cores from the CDN).

Nothing in Gaseous needs editing: the `gaseous` host profile in `data/src/hostprofile.js` recognises its game URLs
and turns our save store, save notice and auto state off, and picks threads per game when the page is isolated.

### Hooks Gaseous uses (all kept in our fork)

`EJS_onGameStart`, `EJS_onSaveState` (`{screenshot, state}`), `EJS_onLoadState`, `EJS_onExit`, `EJS_ready`,
`EJS_loadStateURL`, `EJS_externalFiles`, `EJS_Buttons` (custom buttons), `EJS_emulator.gameManager.FS`,
`getSaveFilePath()`, `getSaveFile()`, `saveSaveFiles()`, `loadSaveFiles()`, `takeScreenshot()`.

Saves land in our per-game save folder (`getSaveFilePath()` returns it); Gaseous creates the folders before it writes,
so restoring works. Tested: SRAM upload and restore, state upload, state listed, state loaded on start
(`EJS_loadStateURL`). Gaseous calls `saveSaveFiles()`/`getSaveFile()` every 10 s from page load; before the game runs
they do nothing (`getSaveFile()` returns `null`).

### Known gaps

- **No streaming until Gaseous serves `Range`.** One-line change upstream in `Controllers/V1.0/GamesController.cs`
  (`GameRomFile`, both routes, and the rom group routes): return
  `PhysicalFile(romFilePath, "application/octet-stream", rom.Name, enableRangeProcessing: true)` instead of
  `File(new FileStream(…))`. Rom groups are a zip built ahead of time (`<media group dir>/<id>.zip`), so the same
  change on `GameRomGroupFile` lets the player read them member by member ([streaming-protocol.md](streaming-protocol.md)
  §2.5.3; best if that zip is stored, not Deflate).
- **Threads need HTTPS.** Gaseous's COOP/COEP headers only count over HTTPS (or `localhost`); on plain `http://`
  threaded cores (PSP, DOSBox Pure, CD32/CDTV, YabaSanshiro) refuse to start with a message.
- **DOSBox Pure** starts on Gaseous's per-game `/BOOTUP.BAT` (it overrides `startGame`), with the page's file system
  as C:. Our launch hints don't apply. The game zip keeps its own name, which Gaseous's sync skips, so only files the
  game writes are uploaded (tested: the first sync sent only a `reconcile`).
- **PS1 saves don't sync (Gaseous bug).** `String.fromCharCode(...saveFile)` on a 128 KB memory card throws
  "Maximum call stack size exceeded" every 10 s. Stock EmulatorJS hits the same.
- Seek indexes and DOS hints need their own folder (`EJS_seekIndexBase`, `EJS_dosLaunchBase`,
  [embedding.md §3.12](embedding.md#312-sidecars-indexes-and-hints-in-their-own-folder)); Gaseous has no place for them,
  so run [`index-server.mjs`](server.md) next to it. Indexes only help once Gaseous answers `Range`.

## Retrom

### Install

1. Put our `data/` folder at `<Retrom public dir>/emulator-js/data/` (the folder the server serves at
   `/rest/public/emulator-js/data/`; it's served with `Range`).
2. Retrom sets `EJS_gameID` (the game id), which our save key uses, so saves stay apart per game.
3. Keep our store off (Retrom syncs saves and states itself): add `EJS_saveStorage: "none"` and `EJS_saveNotice: false`
   to the config in `client-web/src/providers/emulator-js/index.tsx`, or wait for a `retrom` host profile.

### Hooks Retrom uses (all kept in our fork)

`EJS_ready`, `EJS_onGameStart`, `EJS_onSaveSave`, `EJS_onSaveState`, `EJS_onLoadState`, `gameManager.FS`,
`getSaveFilePath()`, `saveSaveFiles()`, `loadSaveFiles()`, `getState()`, `functions.screenshot()` (writes
`/screenshot.png`), `restart()`.

### Known gaps

- **No streaming until Retrom serves `Range`.** `rest-service/src/file.rs` streams the whole file with status 200;
  serving the game folder through `tower_http::services::ServeFile` (as `public.rs` already does with `ServeDir`)
  would add `Range` and `ETag`. The game URL has no file name, so the player takes the name from
  `Content-Disposition` (Retrom sends the full server path there).
- **One file per launch.** Cue/bin sets and multi-disc games need every file; a single CHD per game works best. A
  manifest URL would need Retrom to pass `EJS_gameManifest`.
- `Cache-Control: no-cache` (not `no-store`) on everything: the browser may keep a copy of the game in its HTTP
  cache. Add `no-store` for `/rest/file/` (reverse proxy or the cache-control middleware).
- COEP is `credentialless`: fine for our player; cross-origin game servers need CORS (see
  [cross-origin-isolation.md](cross-origin-isolation.md)).

## Next steps (not built)

- `retrom` host profile in `data/src/hostprofile.js` (detect from the game URL, save store off, notice off), like the
  `gaseous` one.
- Retrom test install. Then the `Range` changes could be proposed upstream to both.
