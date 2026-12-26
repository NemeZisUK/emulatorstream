# Other EmulatorJS frontends: Gaseous Server and Retrom

Drop-in notes for two self-hosted game libraries that embed stock EmulatorJS. Both read the same page API, so swapping
in our `data/` folder works the same way as on any EmulatorJS site ([embedding.md §2](embedding.md#2-already-running-emulatorjs)).
For RomM see [romm.md](romm.md).

**Status: read from their source (main branches, 2026-12-26), not tested on a running install.** Things marked
"check" need a test install to confirm.

## Summary

| | Gaseous Server | Retrom |
|---|---|---|
| Licence | AGPL-3.0 (.NET + MariaDB) | GPL-3.0 (Rust server, React web client) |
| EmulatorJS | git submodule, pinned `4.3.0-pre`, cores mirrored from the CDN at build time | served from the server's public folder |
| Player data path | `/emulators/EmulatorJS/data/` | `<api>/rest/public/emulator-js/data/` |
| Game URL | `/api/v1.1/Games/<game>/roms/<rom>/<file name>` | `<api>/rest/file/<file id>` (no file name) |
| `Range` on game files | **no** (`FileStreamResult` without range processing) | **no** (streams the whole file, always 200) |
| BIOS URL | `Range` yes (`PhysicalFile`, range on) | none passed |
| Cross-origin isolation | not set by the server | yes: COOP `same-origin` + COEP `credentialless` on every response |
| Threads | `EJS_threads` = `requireThreads` from `cores.json` when SharedArrayBuffer exists | `EJS_threads` = SharedArrayBuffer exists |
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

1. Replace the submodule folder `gaseous-server/wwwroot/emulators/EmulatorJS/` with an EmulatorStream.js checkout (or
   bind-mount our `data/` over `…/EmulatorJS/data/` in Docker, read-only, like the RomM overlay).
2. Skip `build/scripts/get-ejs-git.sh` (it re-checks out upstream and pulls cores from `cdn.emulatorjs.org`). Our
   `data/cores/` already holds every core, including `cores.json` that Gaseous reads for `requireThreads`.
3. Set the host profile so our save store stays off and Gaseous's sync is in charge. Until a `gaseous` profile exists,
   add to `wwwroot/emulators/EmulatorJS.js` before the loader is injected:
   ```js
   window.EJS_saveStorage = "none";   // Gaseous syncs saves and states itself
   window.EJS_saveNotice = false;
   ```

### Hooks Gaseous uses (all kept in our fork)

`EJS_onGameStart`, `EJS_onSaveState` (`{screenshot, state}`), `EJS_onLoadState`, `EJS_onExit`, `EJS_ready`,
`EJS_loadStateURL`, `EJS_externalFiles`, `EJS_Buttons` (custom buttons), `EJS_emulator.gameManager.FS`,
`getSaveFilePath()`, `getSaveFile()`, `saveSaveFiles()`, `loadSaveFiles()`, `takeScreenshot()`.

Saves land in our per-game save folder (`getSaveFilePath()` returns it); Gaseous creates the folders before it writes,
so restoring works.

### Known gaps

- **No streaming until Gaseous serves `Range`.** One-line change upstream in `Controllers/V1.0/GamesController.cs`
  (`GameRomFile`, both routes, and the rom group routes): return
  `PhysicalFile(romFilePath, "application/octet-stream", rom.Name, enableRangeProcessing: true)` instead of
  `File(new FileStream(…))`. Rom groups are a zip built ahead of time (`<media group dir>/<id>.zip`), so the same
  change on `GameRomGroupFile` lets the player read them member by member ([streaming-protocol.md](streaming-protocol.md)
  §2.5.3; best if that zip is stored, not Deflate).
- **No cross-origin isolation.** Threaded cores (PSP, DOSBox Pure, CD32/CDTV, YabaSanshiro) need COOP/COEP from a
  reverse proxy in front of Gaseous, or our service worker (`EJS_coiServiceWorker = true`, see
  [cross-origin-isolation.md](cross-origin-isolation.md)).
- **DOSBox Pure: check.** Gaseous loads `/BOOTUP.BAT` as the game (it overrides `startGame`) and uploads every changed
  file under `/` to its own filesystem API. Our fork passes the game zip straight to DOSBox Pure and, with a launch
  hint, renames it to `.dosz` plus an in-RAM `.dosc`; those names aren't in Gaseous's skip list, so its first sync may
  read and upload the whole game. Needs a test before DOS games are used under Gaseous; likely fix = a `gaseous` host
  profile that keeps the game under a skipped path.
- Seek indexes and DOS hints need their own folder (`EJS_seekIndexBase`, `EJS_dosLaunchBase`,
  [embedding.md §3.12](embedding.md#312-sidecars-indexes-and-hints-in-their-own-folder)); Gaseous has no place for them,
  so run [`index-server.mjs`](server.md) next to it.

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

- `gaseous` and `retrom` host profiles in `data/src/hostprofile.js` (detect from the game URL, save store off, notice
  off), like the RomM profile.
- Test installs: Gaseous in a throwaway container (needs MariaDB) to check saves, states and DOSBox Pure; Retrom the
  same. Then propose the `Range` changes upstream.
