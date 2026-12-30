# Other EmulatorJS frontends: Gaseous Server and Retrom

linuxserver/emulatorjs (EmulatorJS 3.x era, deprecated image) is covered at the [end](#linuxserveremulatorjs).

Drop-in notes for two self-hosted game libraries that embed stock EmulatorJS. Both read the same page API, so swapping
in our `data/` folder works the same way as on any EmulatorJS site ([embedding.md §2](embedding.md#2-already-running-emulatorjs)).
For RomM see [romm.md](romm.md).

**Status:** both were tested on real installs: Gaseous Server 2.0.1 and Retrom 0.8.4 (web client), 2026-12-30. Install
guides and installers: [integrations/gaseous](../integrations/gaseous/README.md),
[integrations/retrom](../integrations/retrom/README.md).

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
| Threads | `EJS_threads` = `requireThreads` from `cores.json` when SharedArrayBuffer exists (our release has no `cores.json`: the `gaseous` profile decides) | `EJS_threads` = SharedArrayBuffer exists (HTTPS or `localhost` only) |
| Saves | own sync: `getSaveFile()` every 10 s + on exit, restore in `EJS_onGameStart` | own sync on request: uploads the file at `getSaveFilePath()` with its path, restores by writing it back to that path + `loadSaveFiles()` |
| States | `EJS_onSaveState` upload, `EJS_loadStateURL`, own state picker | `gameManager.getState()` + `functions.screenshot()` → `/screenshot.png`, 9 slots on the server |
| Multi-file games | rom groups (one zip per group, built by the server ahead of time) | one file per launch (`defaultFileId`) |

**What works without any change on their side:** the player, our cores (no CDN calls), BIOS checks, threads (over
HTTPS), saves and states through their own sync. **What doesn't stream:** games. With no `Range` the player falls back to loading the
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

Docker: [integrations/retrom](../integrations/retrom/README.md) (`install.sh` bind-mounts our `data/` over
`/app/data/public/emulator-js/data`, read-only). Without Docker: replace `<Retrom data dir>/public/emulator-js/data/`
with our `data/` and leave `emulator-js/package.json` alone (Retrom re-downloads its EmulatorJS when that file's version
doesn't match the one it pins).

Nothing in Retrom needs editing: the `retrom` host profile recognises its game URLs (`/rest/file/<id>` with
`EJS_gameID` set) and turns our save store, save notice and auto state off.

### Hooks Retrom uses (all kept in our fork)

`EJS_ready`, `EJS_onGameStart`, `EJS_onSaveSave`, `EJS_onSaveState`, `EJS_onLoadState`, `gameManager.FS`,
`getSaveFilePath()`, `saveSaveFiles()`, `loadSaveFiles()`, `getState()`, `loadState()`, `getCoreOptions()`,
`functions.screenshot()` (writes `/screenshot.png`), `restart()`, `pause()`/`play()`, `setVolume()`, and from the
EmulatorJS 4.2 object: `controlMenu` (it reads the control rows' `data-label`/`data-id` to name its own binding
screen), `settings`, `changeSettingOption()`, `menuOptionChanged()`, `controls`, `defaultControllers`, `keyMap`,
`setupKeys()`, `checkGamepadInputs()`, `saveSettings()`. EmulatorJS 4.3 moved several of these to
`EJS_emulator.frontend`; our player forwards the old names
([embedding.md](embedding.md#hosts-written-for-emulatorjs-42)). Without that, Retrom's play frame throws at game start
and drops back to the game page.

**Saves.** Retrom stores a save under the path `getSaveFilePath()` returned when it was uploaded and restores it by
writing the file back to that path, then calling `loadSaveFiles()`. Our path is the per-game folder
(`/data/saves/game<id>-<hash>/<core>/<name>.srm`); Retrom's stock EmulatorJS 4.2.3 used `/data/saves/<core>/<name>.srm`.
For saves made with the stock player, the `retrom` profile creates `/data/saves/<core>/` before the game starts (Retrom
doesn't create it) and `loadSaveFiles()` copies a save the host wrote elsewhere this session to where the core looks.
Tested: stock save → our player, our upload → restore, Retrom's backup of the replaced file kept.

**States.** Tested through Retrom's own menu: slot 1 saved to the server (state + PNG screenshot), and Retrom's load
path (`changeSettingOption("save-state-slot")` + `loadState()`).

### Known gaps

- **No streaming until Retrom serves `Range`.** `rest-service/src/file.rs` streams the whole file with status 200;
  serving the game folder through `tower_http::services::ServeFile` (as `public.rs` already does with `ServeDir`)
  would add `Range` and `ETag`.
- **File names.** The game URL has no file name; the player takes it from `Content-Disposition`, where Retrom sends
  the full server path (`/app/library/psx/Gex (USA)/Gex (USA).chd`), so cores see the real name and extension. Stock
  EmulatorJS named the file after the URL (`1`), so a single-file game's save was `1.srm`; ours is `Gex (USA).srm`.
  After going back to stock, such a save isn't found until it's renamed (zipped cartridges have the same name in both).
- **One file per launch.** Cue/bin sets and multi-disc games need every file; a single CHD per game works best. A
  manifest URL would need Retrom to pass `EJS_gameManifest`.
- **Threads need HTTPS.** Retrom sends COOP/COEP on every response, but they only count over HTTPS (or `localhost`);
  on plain `http://` threaded cores (PSP, DOSBox Pure, CD32/CDTV, YabaSanshiro) refuse to start with a message.
  Tested over `localhost`: DOSBox Pure boots with threads.
- **DOS** starts on DOSBox Pure's own start menu: Retrom has no place for our launch hints or seek indexes (run
  [`index-server.mjs`](server.md) next to it and set `EJS_dosLaunchBase`/`EJS_seekIndexBase` if you edit Retrom's page).
- `Cache-Control: no-cache` on game files. Our player fetches games with `cache: "no-store"`, so the browser keeps no
  copy; stock EmulatorJS's HTTP cache could.
- **Retrom updates that change its pinned EmulatorJS version** (4.2.3 in 0.8.4) make it delete and re-download the
  `emulator-js` folder at start; with our folder mounted inside it that fails. Run `install.sh revert` before such an
  update and `install.sh install` after.
## linuxserver/emulatorjs

Tested on `lscr.io/linuxserver/emulatorjs:1.9.2-ls173` (built 2025-06-09; the image is deprecated and `latest` has no
amd64 build any more), 2026-12-30. Installer and guide: [integrations/linuxserver](../integrations/linuxserver/README.md).

| | linuxserver/emulatorjs |
|---|---|
| Licence | GPL-3.0 (Node manager + nginx + IPFS for artwork) |
| EmulatorJS | 3.1.6 in `/emulatorjs/frontend/data/`; most systems use its own RetroArch web build (`js/libretro.js`) instead |
| Player choice | `defaults.emulator` in `/data/config/<system>.json`: `libretro-<core>` = RetroArch web, anything else = `EJS_core` |
| Game URL | relative `user/<system>/roms/<name><ext>` (`user` → `/data`) |
| `Range` on game files | **yes** (nginx static files) |
| BIOS URL | `user/<system>/bios/<file>` from the game list, also when the file doesn't exist |
| Cross-origin isolation | COOP `same-origin` + COEP `require-corp` on every response (works over HTTPS or `localhost`) |
| Saves | in the browser (no sync); on Back it calls `Module._cmd_savefiles()` |

What the page expects from a 3.x player, and what the `linuxserver` profile does about it: the player sits in a
`<div id="game">` with no size (profile: fill the window); the page clicks the play button by its 3.x class name
(profile: start on load); `EJS_onGameStart` clicks `[data-btn="fullscreen"]` (profile: our fullscreen button carries
that attribute); Back calls `Module._cmd_savefiles()` outside a `try` (profile: a `Module` object whose
`_cmd_savefiles` stores our saves); stock game lists name a BIOS for every system (profile: a BIOS URL that fails is
skipped). Tested: Mega Drive zip + `.md`, PS1 CHD streamed by Range, Doom `.WAD` + IWAD zips on PrBoom (an add-on with an
IWAD named as its `bios`), Back to the list, state slot and save kept across a
relaunch, isolated over `localhost`.
