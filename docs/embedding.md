# Embedding EmulatorStream.js

How to put EmulatorStream.js on any web page, which settings exist, and what the game server has to do. Topic guides go
deeper: [streaming protocol](streaming-protocol.md), [streaming settings](streaming-settings.md),
[cross-origin isolation](cross-origin-isolation.md), [saves](saves.md), [storage API](storage-api.md), [BIOS](bios.md),
[DOS launch hints](dos-launch.md), [seek index](seek-index.md), [RetroAchievements](retroachievements.md), [RomM](romm.md), [Gaseous and Retrom](frontends.md).

## 1. Minimal page

Self-host the `data/` folder (loader, emulator, cores). EmulatorStream.js never loads anything from
`cdn.emulatorjs.org` unless you turn that on.

```html
<div style="width:640px;height:480px;max-width:100%">
  <div id="game"></div>
</div>
<script>
  EJS_player = "#game";                         // element the player goes in
  EJS_core = "psx";                             // system or core name
  EJS_gameUrl = "https://games.example/psx/Alien Trilogy (USA).chd";
  EJS_pathtodata = "/emulatorstream/data/";     // where data/ is served (default: the loader's folder)
</script>
<script src="/emulatorstream/data/loader.js"></script>
```

That's all a CHD, ISO, CSO, PBP, bin/cue set or big zip needs to stream: the player probes the server for `Range`
support and reads only the blocks the core asks for. Servers without `Range` still work (the game loads whole into RAM,
if it fits).

**With a manifest** (multi-disc sets, cue/bin sets, zip index, hashes, launch hints) set `EJS_gameManifest` instead of
`EJS_gameUrl`. The manifest picks the system and core when it names them. Make manifests with
`node tools/emulatorstream/manifest.mjs generate` (see [streaming-protocol.md](streaming-protocol.md) §2).

```js
EJS_player = "#game";
EJS_gameManifest = "https://games.example/manifests/Retaliation.json";
EJS_pathtodata = "/emulatorstream/data/";
```

## 2. Already running EmulatorJS?

EmulatorStream.js keeps the EmulatorJS page API. To switch an existing EmulatorJS site, serve our `data/` folder
(loader, `emulator.min.js`, `cores/`, `compression/`, `localization/`, `bios/`) instead of the old one and keep the page
as it is. [upgrading.md](upgrading.md) walks through it step by step: install next to the old folder, check your pages
with `check-install.mjs`, switch, and go back if needed. Things that behave differently:

- Games are no longer stored in IndexedDB. `EJS_CacheLimit` / `EJS_cacheConfig` now only apply to cores.
- No `cdn.emulatorjs.org` requests: ship every core your page uses, or set `EJS_cdnFallback = true`.
- Saves go into a per-game folder and the storage you choose (§3.4); old EmulatorJS saves and browser states are
  copied in once and left in place.
- Cores that need threads (PSP, DOSBox Pure, Amiga CD32/CDTV, YabaSanshiro, 3DS) need a cross-origin isolated page (§4.3).
- Game zips are streamed or mounted member by member instead of being unpacked in JavaScript. 7z and RAR/RAR5 are unpacked in memory.

### Hosts written for EmulatorJS 4.2

EmulatorJS 4.3 moved the menus and UI helpers from the emulator object to `EJS_emulator.frontend`. Pages written
for 4.2 that read them from `EJS_emulator` (for example `controlMenu`, `settings`, `changeSettingOption`,
`checkGamepadInputs`, `elements`; Retrom's web client uses these) still find them there: the old names forward to
the frontend (`data/src/legacyapi.js` lists them). New code should use `EJS_emulator.frontend`.

The player's root element is its own stacking context (`isolation: isolate`), so its layers (the canvas has
`z-index: 1`) stay under the page's own overlays, as with 4.2.

## 3. Settings

Set these as globals before `loader.js` runs (they are read once the emulator script has loaded, so a host may still set
them while the loader is loading). Unset = default.

### 3.1 Required

| Global | Value |
|---|---|
| `EJS_player` | CSS selector of the element the player goes in. |
| `EJS_gameUrl` | URL of the game file (or a `File`/`Blob`). Not needed with `EJS_gameManifest`. |
| `EJS_core` | System name (`psx`, `segaCD`, `pce`, `amiga`, `dos`, …) or a core name (`mednafen_psx_hw`). Optional with a manifest that names the system. |

### 3.2 Game source and streaming

| Global | Default | Value |
|---|---|---|
| `EJS_gameManifest` | none | URL of a streaming manifest, or the manifest object itself ([streaming-protocol.md](streaming-protocol.md) §2). |
| `EJS_streamAuth` | none | `{ type: "bearer", token }` or `{ type: "bearer", getToken: async () => token }` for game requests ([streaming-protocol.md](streaming-protocol.md) §2.6). Cookies just work on the same origin. |
| `EJS_streamMode` | `"auto"` | `"auto"`, `"stream"` (stream wherever the server allows) or `"whole"` (load everything into RAM before start). |
| `EJS_streamLock` | `false` | `true` = the player can't change any streaming setting; or a list of the ones to lock (`["mode", "cacheSize"]`). |
| `EJS_streamCacheSize` | auto | RAM block cache in MB (auto = RAM budget / 16, 32-128 MB). |
| `EJS_streamMemoryBudget` | deviceMemory / 4 | RAM budget in MB (256-2048) used for "too big for RAM" checks. |
| `EJS_streamPreload` | `false` | After start, fetch the streamed files whole into RAM in the background (never stored). |
| `EJS_streamIndexWait` | `false` | `true` = on the first play of a big zip, 7z or RAR the server is still indexing, wait for the index ("Preparing game for first play NN%") and stream; `false` = load it whole this time (the next play streams). The player setting wins unless locked (`indexWait`). |
| `EJS_streamBadge` | `"auto"` | Corner network badge: `"auto"` (only when the link is slow, after a long wait, or on an error), `"on"` (always while streaming), `"off"`. The player setting wins unless locked (`badge`). |
| `EJS_streamPauseNotice` | `1000` | Show "Paused N s waiting for data" after a wait at least this long (ms, 100 minimum); `false` or `0` = never. |
| `EJS_streamGameUrl` | auto | `false` = never stream a plain `EJS_gameUrl`; `true` = probe any plain URL, whatever the core. |
| `EJS_zipMembers` | `true` | `false` = load game zips whole instead of mounting their members. |
| `EJS_lazyDiscs` | `true` | `false` = fetch every disc/disk of a set before start. |
| `EJS_autoDiscSwap` | `true` | Manifest auto-swap rules + floppy "insert disk" detector. The player setting wins unless locked. |
| `EJS_seekIndexBase` | none | Folder URL holding seek indexes (`.esidx`) for big DOS/CD32 zips, asked as `<base><library path>.esidx` instead of `<zip URL>.esidx`; `false` = never ask for one ([§3.12](#312-sidecars-indexes-and-hints-in-their-own-folder), [romm.md](romm.md)). |
| `EJS_libraryBase` | none | URL prefix of the game library; the rest of the game URL is its library path for `EJS_seekIndexBase` / `EJS_dosLaunchBase`. Unset = the game URL's whole path ([§3.12](#312-sidecars-indexes-and-hints-in-their-own-folder)). |
| `EJS_gameParentUrl` | none | Parent ROM set (MAME/FBNeo clones). |
| `EJS_gamePatchUrl` | none | IPS/BPS/UPS patch applied at load, unless the player picks *Original* in Settings → Patches ([§3.19](#319-patches)). |
| `EJS_patches` | none | Patches the player can pick from (URLs or objects, [§3.19](#319-patches)). |
| `EJS_patchLock` | `false` | `true` = the site's first usable patch is always used and the player can't change it. |
| `EJS_gameHash` | none | `{ crc32, md5, sha1 }` of the game file, for the patch version check ([§3.19](#319-patches)). |
| `EJS_gameName` | file name | Name shown in the UI and used for exported saves/screenshots. |
| `EJS_gameID` | none | Host's game id (part of the save key, §3.4). |
| `EJS_dontExtractRom` | `false` | `true` = hand archives to the core as they are. |
| `EJS_disableCue` | `false` | `true` = don't generate a cue sheet for loose disc images. |
| `EJS_externalFiles` | none | `{ "/path/in/core/fs": "url" }`: extra files written into the core's filesystem before start. |
| `EJS_loadStateURL` | none | State file loaded at start. |

### 3.3 BIOS

| Global | Default | Value |
|---|---|---|
| `EJS_biosUrl` | none | BIOS file URL, a zip of several, or a list of both. Known dumps are recognised by md5 and renamed to what the core reads ([bios.md](bios.md)). |
| `EJS_biosCheck` | `true` | `false` = skip the md5 check and the "BIOS missing" error. |
| `EJS_freeBios` | `true` | `false` = never fall back to the shipped free BIOS files (EmuTOS, C-BIOS). |
| `EJS_dontExtractBIOS` | `false` | `true` = pass a BIOS zip to the core unopened. |
| `EJS_biosHelpUrl` | none | Page about BIOS files on your site; the BIOS panel gets a **Help** button that opens it (§3.15). |
| `EJS_biosUrl` for Doom (`EJS_core = "doom"`) | none | The IWAD an add-on PWAD needs (`DOOM2.WAD`, a zip of IWADs, or a list). It goes into `prboom/`, where the core looks; an IWAD with an unusual file name is told apart by its lumps and renamed (`doom2.wad`, `doom.wad`, `heretic.wad`). Full games (an IWAD as the game, or a zip with one in it) need nothing here. For a library of add-ons, list all your IWADs once in `EJS_doomIwads` instead (§3.21). |
| `EJS_gameRegion` | from the file name | `"E"`, `"U"`, `"J"` (or several, `"EU"`; `"W"` = all) for the BIOS region check when the file name has no region tag (§3.15). |

### 3.4 Saves and states

Saves and states are the player's data, the one thing that is kept. Details in [saves.md](saves.md) and
[storage-api.md](storage-api.md).

| Global | Default | Value |
|---|---|---|
| `EJS_saveKey` | derived | Explicit save key for this game (wins over manifest id, `EJS_gameID`, file hash, URL, name). |
| `EJS_saveAccount` | none | Signed-in user's id; saves are kept per account. With no account on local storage the player shows "Not signed in: saves stay on this device". |
| `EJS_storage` | none | Host object `{ list, get, put, remove }` that stores saves (e.g. the site's own account API). |
| `EJS_storageUrl` | none | REST save store URL (reference server: `savestore-server.mjs`). |
| `EJS_storageToken` / `EJS_storageGetToken` | none | Bearer token, or async function returning one, for the REST store. |
| `EJS_storageCredentials` | `"same-origin"` | `fetch` credentials mode for the REST store (`"include"` for cookies cross-origin). |
| `EJS_saveStorage` | `"local"` | `"none"` = keep saves in memory for the visit only. Ignored when `EJS_storage` / `EJS_storageUrl` is set. |
| `EJS_saveNotice` | `true` | `false` = hide the "Not signed in" notice. |
| `EJS_autoSaveState` | `false` | `true` = write the `auto` state slot on exit / tab hidden and resume from it. |
| `EJS_stateBrowser` | `true` | `false` = no save state browser: Load State loads the current slot straight away (§3.16). |
| `EJS_mouseControl` | `true` | `false` = no gamepad mouse, touch trackpad or Mouse settings page on computer systems (§3.20). |
| `EJS_settingsSearch` | `true` | `false` = no search box in Settings (§3.17). |
| `EJS_onRestart` | none | `function ({ settings })` called by **Restart now** after a restart-only setting changed, instead of reloading the page (§3.17). |
| `EJS_saveDisks` | `true` | `false` = floppy/disk writes stay in memory for the visit. |
| `EJS_fixedSaveInterval` | none | Save RAM flush interval in ms, fixed (hides the player setting). |

### 3.5 Threads and cross-origin isolation

| Global | Default | Value |
|---|---|---|
| `EJS_threads` | auto | Auto = threads only for games that need them on an isolated page. `true` / `false` forces it (`true` on a non-isolated page falls back to one thread with a warning). |
| `EJS_coiServiceWorker` | none | URL of `coi-sw.js` (or `true` = next to the page) to isolate a page whose server can't send COOP/COEP; `false` unregisters it ([cross-origin-isolation.md](cross-origin-isolation.md)). |

### 3.6 DOS

| Global | Default | Value |
|---|---|---|
| `EJS_dosLaunch` | none | DOSBox Pure launch hint object (program, CD to insert, keys, settings, variants) ([dos-launch.md](dos-launch.md)). Wins over the manifest's `dosLaunch`. |
| `EJS_dosLaunchBase` | none | Folder URL holding launch hints (`<base><library path>.json`, 404 = none); `false` = never ask ([§3.12](#312-sidecars-indexes-and-hints-in-their-own-folder)). |
| `EJS_disableBatchBootup` | `false` | `true` = don't generate a boot batch file for DOS games the core doesn't mount itself. |

### 3.7 RetroAchievements

See [retroachievements.md](retroachievements.md). Achievements are softcore only until RetroAchievements approves the
client.

| Global | Default | Value |
|---|---|---|
| `EJS_raProxy` | none | URL of the RA API proxy (`ra-proxy.mjs`). Without it achievements are off. |
| `EJS_raUser` + `EJS_raToken` | none | Player's RA user name + login token from the host's account system (never a password). |
| `EJS_raAccount` | none | Function returning `{ user, token }` (or a promise), called once before start. |
| `EJS_raLogin` | `true` | `false` = hide the player's own RA sign-in. |
| `EJS_raHash` | none | RA game hash, or a function `(discPath) => hash`. Wins over the manifest `raHash`. |
| `EJS_raBadges` | `true` | `false` = don't download badge images. |
| `EJS_raHardcore` | `false` | Ask for hardcore mode (no effect until the client is approved). |
| `EJS_raHardcoreTest` | `false` | Test-only: apply the hardcore rules (blocked state loads, rewind, cheats) before approval. |
| `EJS_achievements` | `true` | `false` = achievements off even with a proxy. |

### 3.8 Host profile

| Global | Default | Value |
|---|---|---|
| `EJS_host` | auto | Host profile name (`"romm"`, `"gaseous"`, `"retrom"`, `"linuxserver"`, `"none"` = off). Auto-detected for RomM, Gaseous Server, Retrom and linuxserver/emulatorjs from their game URLs. A profile fills in defaults (save storage, threads, BIOS list, index/hint folders); anything the page sets itself wins. |

### 3.9 Player look and controls (EmulatorJS)

| Global | Value |
|---|---|
| `EJS_color` | Accent colour (`"#1AAFFF"`). Same as `EJS_theme.primary`; a theme's own `primary` wins (§3.18). |
| `EJS_theme` | Preset name (`"default"`, `"romm"`, `"terminal"`, `"contrast"`) or a theme object with colours, font, corner radius and logo (§3.18). |
| `EJS_themeLock` | `true` = players can't pick another theme in Settings → Accessibility. |
| `EJS_uiScale` | Menu size: `1` (default), `1.25`, `1.5`, `2` … (0.75-3). A player's choice wins. |
| `EJS_reducedMotion` / `EJS_highContrast` | `"auto"` (default, follow the device setting), `true` or `false`. A player's choice wins. |
| `EJS_menuKey` | Key that opens the menu for keyboard use: `"F1"` (default), any key name with modifiers (`"Ctrl+M"`), `false` = none. |
| `EJS_padMenu` | `false` = Select + Start (held) / Home on a gamepad doesn't open the menu. |
| `EJS_backgroundImage` / `EJS_backgroundBlur` / `EJS_backgroundColor` | Start screen background. |
| `EJS_startButtonName` / `EJS_alignStartButton` | Start button text; `"top"`, `"center"` or `"bottom"`. |
| `EJS_startOnLoaded` | `true` = start without the start button (browsers may block sound until a click). |
| `EJS_fullscreenOnLoaded` | `true` = go fullscreen at start. |
| `EJS_volume` | 0-1. |
| `EJS_language` / `EJS_disableAutoLang` | UI language (`"de-DE"`, default = browser language); `EJS_disableAutoLang = false` loads no language file (English UI). |
| `EJS_Buttons` | Show/hide toolbar buttons (`{ saveState: false, … }`). |
| `EJS_hideSettings` | List of setting ids to hide from the menu. |
| `EJS_defaultControls` | Default key/pad mapping per player, merged over the system layout button by button. |
| `EJS_controlLayouts` | `false` = upstream's single default map for every system instead of the per-system layouts ([controls.md](controls.md)). |
| `EJS_padType` | `"auto"` (default) detects each pad; `"xbox"`, `"playstation"`, `"nintendo"` or `"generic"` forces the Control Settings drawing and button names (§3.14). |
| `EJS_controlScheme` | Button labels style (`"nes"`, `"snes"`, …); also picks the layout. |
| `EJS_VirtualGamepadSettings` | Touch gamepad layout. |
| `EJS_videoRotation` | 0-3 (×90°). |
| `EJS_shaders` | Extra shaders (`{ name: source }`). |
| `EJS_defaultOptions` | Default values of player/core settings (`{ "beetle_psx_hw_renderer": "software" }`). |
| `EJS_coreOpts` | Core option defaults merged into the core's own table. |
| `EJS_retroarchOpts` | Extra RetroArch menu options. |
| `EJS_cheats` / `EJS_cheatPath` | Cheat codes list; cheat file URL. |
| `EJS_screenCapture` | Screenshot/recording settings. |
| `EJS_noAutoFocus` | `true` = don't focus the player. |
| `EJS_disableLocalStorage` | `true` = don't keep player settings in localStorage. |
| `EJS_disableAutoUnload` | `true` = keep running when the page is hidden. |
| `EJS_askBeforeExit` | `false` = no "are you sure" on exit. |
| `EJS_softLoad` | Seconds after start at which the game is restarted once (for cores that need a reset after boot). |
| `EJS_browserMode` | Force the mobile (`1`) or desktop (`2`) UI. |
| `EJS_netplayServer` / `EJS_netplayICEServers` | Netplay server URL and ICE servers. |
| `EJS_AdUrl` / `EJS_AdMode` / `EJS_AdTimer` / `EJS_AdSize` | Upstream ad frame (off unless set). |

### 3.10 Loading and paths

| Global | Default | Value |
|---|---|---|
| `EJS_pathtodata` | loader's folder | URL of the `data/` folder. (Upstream docs spell it `EJS_pathToData`; the loader reads `EJS_pathtodata`.) |
| `EJS_paths` | none | `{ "file name": "url" }`: serve single data files (cores, languages, free BIOS) from elsewhere. |
| `EJS_forceLegacyCores` | `false` | `true` = always use the non-WebGL2 core builds. |
| `EJS_CacheLimit` / `EJS_cacheConfig` | 4 GB, on | Core cache in IndexedDB (`{ enabled, cacheMaxSizeMB, cacheMaxAgeMins }`). Games are never cached. |
| `EJS_cdnFallback` | `false` | `true` = fetch a core from `cdn.emulatorjs.org` when the local one is missing. |
| `EJS_upstreamUpdateCheck` | `false` | `true` = ask upstream for a newer EmulatorJS version (localhost/debug only). |
| `EJS_DEBUG_XX` | `false` | `true` = load the unminified sources and log details. |

### 3.11 Events

Set a function before the loader runs; it is attached with `EJS_emulator.on(…)`. More events (`discchange`,
`stateSaved`, `bios`, `achievement`, …) can be attached to `EJS_emulator` directly once it exists.

| Global | Called when |
|---|---|
| `EJS_ready` | Player is ready (core loaded, before start). |
| `EJS_onGameStart` | Game has started. |
| `EJS_onSaveState` / `EJS_onLoadState` | State saved / loaded. |
| `EJS_onSaveSave` / `EJS_onLoadSave` | Save file exported / imported. |
| `EJS_onSaveUpdate` | Save RAM changed (enables the save-update event). |
| `EJS_onExit` | Player exited. |

Set by the loader: `EJS_emulator` (the running instance) and `EJS_adBlocked(url, del)`.

### 3.12 Sidecars: indexes and hints in their own folder

By default a seek index is looked up at `<zip URL>.esidx` (next to the game) and a DOS launch hint comes only from
`EJS_dosLaunch` or a manifest. When the library is read-only, or you'd rather keep the extras apart, put them in their own
folder with the same layout as the library and point the player at it:

```js
EJS_gameUrl       = "/games/dos/Red Alert (1996).zip";
EJS_libraryBase   = "/games/";            // cut off -> library path "dos/Red%20Alert%20(1996).zip"
EJS_seekIndexBase = "/extras/idx/";       // asks /extras/idx/dos/Red%20Alert%20(1996).zip.esidx
EJS_dosLaunchBase = "/extras/hints/";     // asks /extras/hints/dos/Red%20Alert%20(1996).zip.json
```

- **Library path** = the game URL's path with `EJS_libraryBase` cut off (same origin only). Without `EJS_libraryBase`, or when
  the game isn't under it, the whole URL path is used (`games/dos/…`). Query strings don't count.
- Only `.zip` games are looked up. A 404 means "none for this game" (the game plays as before). `false` turns a lookup off.
- Bases may be relative to the page or another origin (then CORS as in §4.2). The game's `EJS_streamAuth` token goes with
  the index requests (they are range-read like the game) but never with a hint request to another origin.
- A host manifest (`EJS_gameManifest`) and host profiles (RomM) keep their own rules.
- Making the folders: `seekindex.mjs build-all <library> --out-dir <idx>` and `exo-hints.mjs --out <hints>` write this layout;
  `index-server.mjs` serves both and builds missing indexes on request.

### 3.13 Disc swapping

Games with more than one disc or disk (m3u, manifest `discs[]`) get a **Disks** button. Its menu lists every disc by
name (see [streaming-protocol.md §2.4](streaming-protocol.md#24-multi-disc-sets)), marks the one in the drive, and
shows where each one's data is: *Streams when used* / *Streaming, N MB read* for streamed discs, *Not fetched yet* /
*Fetching N%* / *Ready* for floppies fetched on demand, *In memory* for files loaded whole. **Remove disc** leaves the
drive empty (libretro "no disc"; the lid closes at once, there is no "hold the lid open"). The button's label names
the disc in the drive, and the menu follows every change, including automatic ones.

Two-drive systems get a drive choice at the top of the menu: X68000 (px68k) *Drive 0 / Drive 1* sets the
`px68k_disk_drive` core option, and each disc shows which drive holds it (disk 1 starts in drive 0, disk 2 in
drive 1).

**Next disc / Previous disc** are bindable controls (Control Settings, unbound by default), handy for a pad button.
They do nothing during netplay.

From the page: `EJS_emulator.insertDisc(i)`, `removeDisc()`, `stepDisc(1 | -1)`, `selectDrive(0 | 1)`,
`discInfo()` (what the menu shows) and the `discchange` event.

### 3.14 Controller picture

**Control Settings** shows a drawing of the pad picked for each player, with each console button written next to
the pad button it's on (Mega Drive A / B / C on the left / bottom / right face buttons, and so on). The list beside it
uses the pad's own names (✕ ○ □ △ on a PlayStation pad, A B X Y and LB / RT on an Xbox pad, B A Y X and ZL / ZR on a
Nintendo pad) instead of `BUTTON_1`. Pressing a button lights it on the drawing and its row in the list; clicking a
button on the drawing remaps whatever is on it. Keys in use show as a row of key caps under the drawing.

The pad type comes from the browser's gamepad id (USB vendor 045e Xbox, 054c PlayStation, 057e Nintendo, 2dc8 8BitDo,
else names like "XInput"). Unknown pads get a plain numbered drawing. A pad the browser doesn't report as a "standard"
gamepad gets a warning that its buttons may not sit where the picture shows.

From the page: `EJS_emulator.gamepadInfo()` lists connected pads (`index`, `id`, `family`, `name`, `vendor`,
`product`, `standard`, `player`), and the `gamepadtype` event fires when a pad connects. `EJS_padType` forces the
drawing and names (§3.6).

### 3.15 BIOS panel

Settings → **BIOS** shows what the game runs on in one line (*Real BIOS: PS1 BIOS v3.0 (USA)*, *Free BIOS: EmuTOS
1.4*, *Built-in: HLE BIOS (no BIOS given)*, *BIOS not recognised: …, trying it*, *No BIOS needed*). **BIOS details…**
opens a panel with every file: the name the core reads, the dump it was recognised as, whether it was verified,
renamed, stood in for another region or tried unrecognised, the file it came from and its md5, plus files given but
not used. See [bios.md](bios.md#bios-panel).

- **Region check**: a European disc with only a US BIOS (PS1, Mega CD discs, Master System) gets a notice at start and
  a *Region* row in the panel. The region comes from the file name's tags (`(Europe)`, `(USA, Europe)`, `(E)`,
  `(World)`) or `EJS_gameRegion`.
- **BIOS missing**: the error gets a **Which BIOS files?** button that opens the panel with every file the game needs
  and each known md5, a **Copy list** button and a note for site owners. `EJS_biosHelpUrl` adds a **Help** button.
- **BIOS to use** (PlayStation `pcsx_rearmed`, Saturn `yabause`, GBA `mgba`): *Real BIOS when given* or *Built-in
  (HLE)*. It sets the core's own option (`pcsx_rearmed_bios`, `yabause_force_hle_bios`, `mgba_use_bios`) and takes effect
  at the next start. With built-in chosen the given files show as *given, not used*.

From the page: `EJS_emulator.biosInfo()` (status, `summary`, `region`, files), `biosPanel()` opens the panel,
`biosChoice()` / `setBiosChoice(builtin)`, and the `bios` event (also fired when the choice changes).

### 3.16 Save state browser

**Load State** (and Settings → Save States → **Browse save states…**) opens a panel with every slot: 1-9 and *Auto*,
each with a picture of the game, how long ago it was saved (full date and size on hover) and a ★ on the current slot.
The game pauses while it's open. For the slot picked:

- **Load**, **Save here** (asks again before overwriting), **Delete** (asks again), **Download** (`<game>-slot3.state`),
  **Import file** (a `.state` file into the slot) and **Use as current slot** (the slot Save State, quick save/load
  and the hotkeys use). *Auto* is written only by auto-save, so it can be loaded, downloaded or deleted but not saved to.
- Keyboard: arrows move, Enter loads (or saves into an empty slot), Delete deletes, Esc closes. Pad: d-pad, A, B
  closes, X deletes. Double-click a slot = Enter.
- Dropping a state file on the game opens the panel to pick its slot.
- Hardcore RetroAchievements mode: states can be saved but **Load** is greyed out. That also applies to dropped and
  uploaded files.

Not shown when the site syncs states itself (RomM: its own state menu), in netplay, when *Save State Location* is
*Download*, or with `EJS_stateBrowser = false`; Save State always saves straight into the current slot.

From the page: `EJS_emulator.openStateBrowser()`, `listStates()`, `stateThumbnail(slot)`, `stateData(slot)`,
`importState(slot, file)`, `downloadState(slot)`, `deleteState(slot)`, `setCurrentStateSlot(slot)`,
`stateBrowserInfo()` (`{ show, reason }`) and the `stateBrowser` event (when it opens).

### 3.17 Settings menu

- **Core Options** are split into the core's own groups (for example *System*, *Video*, *Audio*, *Input*,
  *Emulation Hacks* on Mega Drive). This needs cores built with RetroArch patch 0004; older cores show one list.
- Each setting shows the first sentence of its description under its name; the page for a setting shows the whole text.
  The core's default value is tagged *default*.
- **Search settings** at the top of Settings looks through every page (names, descriptions, values and group names)
  and lists matches with their group. Picking one opens its page; Back returns to the results; Esc clears.
- A **•** marks every setting that isn't on its default, and group rows say how many changed. A setting's page has
  **Reset to default**, every group page has **Reset this page**, and the bottom of Settings has **Reset all settings
  for this game** (both ask for a second press). Reset settings are removed from the saved settings, so a later change
  of default applies. The default is `EJS_defaultOptions` when the host sets one, else the core's own default.
- Settings that only apply after the emulator starts again carry a **RESTART** tag. Changing one shows *Restart to
  apply* with **Restart now** (saves settings, then calls `EJS_onRestart({ settings })` when set, else reloads the page).
  Core options get the tag when their description says a restart / reload is needed.

`EJS_settingsSearch = false` hides the search box. From the page: `EJS_emulator.settingsInfo()` (every setting:
`{ id, title, group, info, value, default, changed, restart, values }`), `resetSetting(id)`, `resetSettings(group)`
(no group = everything; group = a title such as `"Video"` or a path such as `"Core Options › Video"`; returns the reset
ids), `searchSettings(query)` (fills the box, returns the ids), `restartForSettings()`, and the events `settingsReset`
(`{ settings }`), `restartNeeded` (`{ settings }`), `restart` and `settingsSearch` (`{ query, results }`).

### 3.18 Theme, menu navigation and accessibility

**Theme.** `EJS_theme` is a preset name or an object. Anything left out keeps the stock look.

```js
EJS_theme = {
    preset: "default",            // "default" | "romm" | "terminal" | "contrast"
    primary: "#e4572e",           // accent (buttons, sliders, selection); a colour, not a var()
    text: "#f2f2f2",              // main text
    textMuted: "#a0a0a0",         // rows, labels
    panel: "rgba(20, 20, 24, 0.94)", // menus and popups
    hover: "rgba(255, 255, 255, 0.12)",
    border: "rgba(255, 255, 255, 0.15)",
    focus: "#ffd600",             // keyboard focus ring (default = primary)
    danger: "#ff6b6b", warning: "#ffc04d", ok: "#6fdc8c",
    font: "Inter, system-ui, sans-serif",
    radius: 8,                    // px, or "0.5rem"
    logo: { url: "/img/logo.png", alt: "My Arcade", href: "/", place: "both", height: 48 }
};
```

- Colours: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` / `rgba()`, or `var(--your-variable, fallback)` to follow the site's own CSS
  variables (all but `primary`). Bad values are skipped with a console warning; text that's hard to read on a solid panel
  colour gets a contrast warning (4.5:1 recommended).
- **`romm`** follows RomM's own `--r-color-*` variables (panel, text, border, danger…) with RomM's purple accent. It's the
  default under RomM unless the page sets `EJS_theme`. **`terminal`** = green on black, monospace, square corners.
  **`contrast`** = black panels, white text, yellow accent, white borders.
- **Logo**: a string URL or `{ url, alt, href, place, height }`. `place` = `"start"` (above the Start button until the game
  starts), `"menu"` (left end of the menu bar) or `"both"` (default). `href` makes it a link (new tab). SVG `data:` URLs
  and `javascript:` are refused (use an SVG file URL instead).
- Players can pick another preset in Settings → **Accessibility → Theme** (kept in this browser for every game) unless
  `EJS_themeLock = true`. Their pick replaces the host colours but keeps the host logo.

**Keyboard.** **F1** (`EJS_menuKey`) opens the menu bar and pauses the game; F1 again closes it and the game carries on.
Arrows move between controls (also inside Settings, the Disks menu, the right-click menu and every popup), **Enter** /
**Space** activates, **Esc** / **Backspace** goes back one page or closes the popup, **Home** / **End** jump to the
first / last control, **Tab** stays inside an open popup. Keys never reach the game while the menu is open. Settings and
popups opened with the mouse take the same keys.

**Gamepad.** Hold **Select + Start** for 0.6 s (or press **Home** / Guide where the browser reports it) to open the menu.
D-pad or left stick moves (held = repeats), **A** activates, **B** goes back, **Start** closes, **LB / RB** jump to the
first / last control; dropdowns step to the next choice on **A**. Any connected pad works, not only player 1's. Remapping
in Control Settings still takes the next button press.

**Accessibility.**

- Focus ring on every control reached by keyboard or pad (`focus` colour).
- Settings → **Accessibility**: **Menu Size** (100-200 %), **Reduce Motion** and **High Contrast** (*Follow device* /
  On / Off), plus which key and pad buttons open the menu. *Follow device* reads `prefers-reduced-motion` and
  `prefers-contrast: more`; Windows contrast themes (`forced-colors`) get system colours and outlined buttons.
- Popups are dialogs (`role="dialog"`, labelled by their title), the menu bar is a toolbar, menu rows built as `<div>` /
  `<a>` are buttons that Tab reaches, Settings and Disks buttons report open / closed, notices and loading text are read
  out (`role="status"`), errors as alerts, and the game canvas is labelled with the game name.

From the page: `EJS_emulator.setTheme(theme)` / `themeInfo()` (`{ preset, values, logo, scale, reducedMotion,
highContrast, forcedColors, playerTheme, locked, presets, prefs, warnings }`), `uiPrefs()` / `setUiPrefs({ theme, scale,
motion, contrast })` (`"auto"` clears one), `openMenu()`, `closeMenu()`, `menuInfo()` (`{ open, source, menuKey, padMenu }`),
and the events `theme` (same object as `themeInfo()`) and `menu` (`{ open, source }`, source = `"keyboard"`, `"gamepad"` or
`"api"`).

### 3.19 Patches

Translation and fix patches the player can switch on per game. The game image is never changed and no patched copy is
kept: the patch is fetched at start and put next to the game file in the emulator's memory, where the core applies it.
Patches come from the site, never from this player.

```js
EJS_patches = [
    "/patches/hero.ips",                                   // name taken from the file
    { url: "/patches/hero-en.bps", name: "English", lang: "en", version: "1.1", author: "Team X",
      for: { crc32: "1a2b3c4d" } }                       // hashes of the game file the patch was made for
];
EJS_gameHash = { crc32: "1a2b3c4d" };                     // optional, see below
```

A manifest can list patches as files with `role: "patch"` and the same `name` / `lang` / `version` / `author` / `for`
fields ([streaming-manifest.schema.json](streaming-manifest.schema.json)); they are fetched only when picked.
`EJS_gamePatchUrl` joins the list and is the default choice. Zipped patches are unpacked.

Settings → **Patches** (only when the game has any) shows the patch in use, a *Patch* choice (*Original (no patch)* + each
usable patch, "✓ this version" / "✗ other version"), and patches that can't be used yet with the reason. The choice is
saved per game and used at the next start (RESTART tag). Stream info has a *Patch* line.

**What works now.** IPS, BPS and UPS on cores that load the ROM into memory (NES, SNES, Game Boy / Color / Advance,
N64, DS, Lynx, Virtual Boy, Neo Geo Pocket, WonderSwan, Atari 2600/7800/5200, Jaguar, Master System via smsplus).
xdelta and PPF (CD patches) and cores that open the file themselves (Mega Drive, CD systems, arcade, computers) are
listed but greyed out until the in-browser patcher arrives.

**Version check.** A patch is "this version" when any hash in its `for` matches the game: `EJS_gameHash`, the manifest
entry of the boot file, or a CRC32 worked out in the browser for a game already fully in memory (≤ 64 MB, never for a
streamed file). BPS and UPS patches also carry the CRC32 of the game they were made for; when that differs the player
gets "Patch doesn't match this game version". A mismatch still starts with the patch.

From the page: `EJS_emulator.patchesInfo()` (`{ offered, locked, selected, defaultId, next, applied, mismatch, error,
path, summary, rows: [{ id, label, detail, usable, reason, match }] }`), `setPatch(id)` (`"none"` = original; false when
locked or not usable; used at the next start) and the `patch` event (same object).

### 3.20 Mouse (Amiga, Atari ST, X68000, DOS, PC-98, Doom)

These cores read a mouse: PUAE, Hatari, px68k, DOSBox Pure, Neko Project II kai and PrBoom (its "Mouse Active When
Using Gamepad" option is on by default, so mouse look works alongside a pad). For them:

- **Real mouse.** **Lock Mouse** is on by default: click the game to capture the pointer, Esc lets it go. While it's
  captured, the right button goes to the game instead of opening the player's right-click menu.
- **Gamepad as mouse** (Settings → **Mouse**, off by default). Player 1's left stick, right stick or D-pad moves the
  pointer, with a speed choice. Left and right click default to R2 / RT and L2 / LT. While it's on, that stick or D-pad
  and the two click buttons don't reach the game; everything else does. An optional on/off button (L3, R3 or Select)
  swaps between joystick and mouse without the menu. Nothing is taken while a menu or popup is open.
- **Touch trackpad** (phones and tablets, on by default). Drag on the game to move the pointer, tap to click, tap with two
  fingers to right click, press and hold then drag to drag. Touches on the on-screen pad buttons stay pad buttons.
  Settings → **Mouse** turns it off or changes its speed.

Both send ordinary mouse events to the game canvas, so the core sees them as a mouse (relative movement plus a
pointer position for cores that use one, like DOSBox Pure's menus). px68k also moves its mouse with the D-pad and left
stick by itself, and Hatari's Select swaps its joystick and mouse; those core features are left as they are.

From the page: `EJS_emulator.mouseInfo()` (`{ supported, system, settings, padActive, touch, held, stats }`).
Setting ids: `mouse-pad` (`off` / `left` / `right` / `dpad`), `mouse-pad-speed`, `mouse-pad-left`, `mouse-pad-right`,
`mouse-pad-toggle`, `mouse-touch` (`trackpad` / `off`), `mouse-touch-speed` (`slow` / `normal` / `fast`); hosts can
preset them with `EJS_defaultOptions`. `EJS_mouseControl = false` turns the whole feature off.

### 3.21 Doom add-ons (PWADs)

Keep add-ons (PWADs) and IWADs apart: each add-on is its own game (a bare `.wad`, or a zip with its `.wad`, `.deh` and
`.txt`), and the host lists its IWADs once. When an add-on starts, the player works out which IWAD it was made for and
fetches only that one.

| Setting | Default | What it does |
|---|---|---|
| `EJS_doomIwads` | none | The host's IWADs: `{ doom2: url, doom: url, tnt: url, plutonia: url, heretic: url, hexen: url }`. Keys are kinds or IWAD file names (`"DOOM2.WAD"`). A URL can be a `.wad` or a zip holding one. Nothing is downloaded until an add-on needs it. A manifest can carry the same object as `doomIwads`. |
| `EJS_doomMusicPacks` | `data/local/doom-music/packs.json` | Music packs for UZDoom (replacement soundtracks): `{ default, packs: [{ id, name, files: { doom, doom2, tnt, plutonia } }] }` or the URL of that JSON; `false` = none. The player picks one in Settings → Music Pack; the file is streamed by Range. See [doom.md](doom.md#music-packs). |
| `EJS_doomIwad` | none | Forces the IWAD for this game (`"tnt"`, `"PLUTONIA.WAD"`), when the host already knows. A manifest can say `doomIwad`. |

How the IWAD is chosen, strongest clue first: `EJS_doomIwad`; a ZDoom `GAMEINFO` `IWAD =` line; the idgames `.txt`
(`Game:`, `IWAD Needed:`); map names (MAPxx = Doom II family, ExMy = Doom or Heretic, E4/E5 = The Ultimate Doom) and
monster types; then the textures and flats the maps use, compared with the host's own IWADs. For that last step the
player reads only the header, directory and TEXTURE1/TEXTURE2 of each candidate `.wad` with Range requests (a few
hundred KB); zipped IWADs are skipped, and Doom II is used when it's still unclear. Content for Doom II also runs on
TNT or Plutonia when the host has no Doom II, never the other way round.

- An IWAD in the same zip as the add-on wins (Evilution's `TNT.WAD` + `TNT31.WAD` boots TNT with the fix).
- IWADs from `EJS_biosUrl` (the `prboom/` slot) and host firmware count as the host's own and are used first.
- When an add-on fits more than one IWAD equally ("Final Doom"), the player asks once and remembers the answer for that
  game (localStorage `EmulatorStream-doomIwad:<game id or URL>`).
- No IWAD for it: the game stops with "IWAD missing: This add-on needs Doom II" (the title of the one it needs). An
  add-on with its own palette, textures and flats boots on its own.
- The core is started with a generated playlist next to the add-on (`NERVE.m3u` for `NERVE.WAD`): IWAD first, then the
  add-on's WADs and pk3s in archive order, then `.deh`/`.bex`. The save folder keeps the add-on's name.

From the page: `EJS_emulator.doomBoot` after start (`{ kind, iwad, loads, dehs, playlist, reasons }`), and the console
logs the reasons as `[EJS DOOM]` lines.

### 3.22 Leaving the game

A game ends with the player's Exit button or when the core quits by itself (Doom's "Quit Game", a DOS program that
ends). Either way the player syncs the saves and stops the core, so RetroArch's own menu never shows. Then:

| Setting | Default | What it does |
|---|---|---|
| `EJS_exitUrl` | none | Page to open after the game ends (the game list, the game's own page). |

Without `EJS_exitUrl` the player goes Back when the page that opened it is on the same site, and otherwise stays on
the "has exited" screen. Under RomM a core that quits runs RomM's own Quit button (it saves, then shows the game page);
linuxserver/emulatorjs goes back to its game list.

## 4. Server checklist

### 4.1 Game files
- **`Range` requests** (`206 Partial Content`, `Accept-Ranges: bytes`). nginx, Caddy, Apache, `http-server`, S3/R2 all do this.
  Without it games load whole.
- **Strong `ETag`** (or none). Weak ETags are fine but not used for `If-Range`.
- **`Cache-Control: no-store`** on game and BIOS files, so the browser HTTP cache keeps no copy (sync range reads can't
  ask for no-store themselves).

### 4.2 Cross-origin game server
When games come from another origin than the page:
- `Access-Control-Allow-Origin` (the page origin, or `*` without cookies) + `Access-Control-Allow-Credentials: true` for cookies.
- `Access-Control-Allow-Headers: Range, If-Range, Authorization` and answer the `OPTIONS` preflight.
- **`Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, ETag`**. Without it the player can't
  see range replies and stops with a CORS message.

### 4.3 Threads (PSP, DOSBox Pure, CD32/CDTV, YabaSanshiro, 3DS)
- The page needs **HTTPS** (or localhost) plus `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`). Cross-origin game servers then also need
  CORS (above) or `Cross-Origin-Resource-Policy: cross-origin`.
- Can't set headers? Serve `data/coi-sw.js` and set `EJS_coiServiceWorker` (one reload on the first visit).
- Server examples (nginx, Caddy, Apache): [cross-origin-isolation.md](cross-origin-isolation.md).

### 4.4 Optional helpers
None are required. Tools in `tools/emulatorstream/`:
- `server.mjs` (`emulatorstream-server`): reference server doing all of the below from one config file, with a Docker
  image: [server.md](server.md).
- `static-site.mjs`: a whole library folder → static site (list + play pages, manifests): [static-site.md](static-site.md).
- `manifest.mjs`: makes manifests (disc sets, zip index, hashes, RA hash).
- `seekindex.mjs` / `indexer.mjs`: seek indexes for big Deflate zips (DOS, CD32).
- `index-server.mjs`: serves seek indexes and DOS launch hints from their own folders.
- `exo-hints.mjs`: DOS launch hints from eXoDOS metadata.
- `savestore-server.mjs`: reference REST save store.
- `ra-proxy.mjs`: RetroAchievements API proxy.
- `dev-server.mjs`: test server with all of the above (throttle/latency flags for testing).

## 5. What the player never does
- Store game, BIOS or disc data on the device (no IndexedDB/Cache Storage copy, no HTTP cache with `no-store`).
- Write to the game server (disk writes and saves go to the storage you chose).
- Contact `cdn.emulatorjs.org` or any other third party unless you set an option that does.
