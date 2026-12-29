# Streaming settings (hosts and players)

How EmulatorStream.js decides, for each game file, whether to stream it, load it whole or fetch it on demand,
and how a host or a player can change that. The wire format (Range, manifest, zip index, auth) is in
[streaming-protocol.md](streaming-protocol.md); this page is the practical guide.

Nothing here ever stores game data on the device: streamed blocks, whole loads and preloads all live in RAM
and are freed when the game closes. Only cores (and saves) are kept.

## 1. Quick start

Most hosts need nothing: leave every setting alone and the **Auto** rules (section 2) pick the right way per file.

```js
EJS_gameUrl = "https://games.example/psx/Alien Trilogy (USA).chd"; // plain URL, or
EJS_gameManifest = "https://games.example/psx/alien.json";          // manifest (multi-file / multi-disc games)
```

The server needs `Range` support (any normal web server or object storage). Without it games are still loaded,
but whole, and only when they fit in memory.

## 2. What Auto does

| Game | Example | Auto decision | Why |
|---|---|---|---|
| Disc image URL (`.chd` `.iso` `.cso` `.pbp`) | PS1, PSP, PCE CD, Mega CD | **stream** | probed with a 1-byte range; streamed when the server answers `206` |
| bin/cue, gdi, ccd, toc set (manifest) | Mega CD split tracks | **stream** every track, any size | tracks are only read when the game plays them; only the first file is probed before start |
| Big file in a manifest (≥ 8 MiB) | CHD in a manifest | **stream** | |
| Small file in a manifest (< 8 MiB) | cue sheet, small BIOS | **whole** | one request is cheaper than block reads |
| Zip of a disc game (≥ 8 MiB) | Amiga CD32 zip with iso + wav | **members**: each file inside mounted on its own | stored members read by Range; big Deflate members inflated from a seek index if the server has one, else fetched whole on first read |
| Zip opened by the core itself | DOSBox Pure | **stream the zip as-is** + seek index | the core reads the zip directory and files by offset |
| Small DOS zip (< 8 MiB) | Commander Keen | **whole**, given to the core unextracted | |
| Floppy set (manifest, 2+ disks) | Amiga ADF, Atari ST, X68000 | **on demand**: disk 1 before start, the others when the core first reads them or on a disk swap | zipped disks are unzipped in RAM |
| Cartridge zip / single ROM | Mega Drive, GBA, N64 | **whole** | small; unpacked in a worker without an extra copy |
| 7z | Jaguar | **whole** | no random access in 7z |
| rar | | memory-only (whole download, unpacked by `extractlibarchive.js`); multi-part / password protected → error | |

On top of that:

- **RAM budget.** Everything loaded whole before start must fit a budget of a quarter of the device memory
  (`navigator.deviceMemory`, else 4 GB desktop / 2 GB phone), clamped to 256 MB - 2 GB. A zip being unpacked
  counts twice. If a game doesn't fit and can't be streamed, it stops **before downloading anything**:
  "This game is 261 MB, too big to load into memory on this device (limit 256 MB). The game server needs Range
  support to stream it."
- **Block cache** for streamed files: 1/16 of the budget, 32 - 128 MB, RAM only.
- **Server without Range.** Streamed files fall back to a whole load (if they fit the budget), and the fallback
  shows up in `streamDecisions()`.
- **Slow link.** Once a streamed file has fetched 2 MB the speed is checked against 4x the system's drive rate
  (about 6 Mbit/s for 1x CD systems, 11 Mbit/s for 2x, 23 Mbit/s for PSP and DOS). Below that, read-ahead doubles
  and the player sees "Slow connection (N Mbit/s): expect pauses while loading".
- **Auto disc swap.** Manifest `autoSwap` rules and the floppy "insert disk" detector (Amiga, cores that read
  disks by track) put the next disk in when the game asks for it. Not for px68k / Hatari, which read each disk whole.

## 3. Settings

Six settings, each with a host default and a player choice. **The player's choice wins unless the host locks
it.** Player choices are saved per game together with the other settings.

| Setting | Host variable | Values | Default | Restart? |
|---|---|---|---|---|
| Streaming Mode | `EJS_streamMode` | `"auto"`, `"stream"`, `"whole"` | `"auto"` | yes |
| Stream Cache Size | `EJS_streamCacheSize` | MB (player menu: Auto, 32, 64, 128, 256) | Auto (budget / 16) | yes |
| Background Preload | `EJS_streamPreload` | `true` / `false` | `false` | no |
| Auto Disc Swap | `EJS_autoDiscSwap` | `true` / `false` | `true` | no |
| Network Badge | `EJS_streamBadge` | `"auto"`, `"on"`, `"off"` | `"auto"` | no |
| Wait for Server Index | `EJS_streamIndexWait` | `true` / `false` | `false` | yes |

Modes:

- **Auto**: section 2.
- **Stream when possible**: probe and stream every game URL the server allows, mount zip members, fetch disks on
  demand. Useful when a host's games don't follow the usual extensions.
- **Load whole into memory**: every file is fetched into RAM before the game starts (disks of a set too; seek
  indexes are skipped). After that the game never waits on the network. Still checked against the RAM budget
  first; a game that doesn't fit stops with "… Set Streaming mode to Auto in the settings to stream it." and the
  settings menu stays usable on that error screen so the player can switch and reload.

**Background preload** starts after the game is running: it fetches the streamed files whole into RAM in 1 MiB
chunks (current disc first), so a dropping mobile link can't stall the game later. Only what fits the budget left
after the whole loads. While it runs a blocking read from the core comes first, but misses are a little slower
(1 MiB chunk in flight). Turning it off keeps what already arrived. Messages: "Preloading game into memory (N)",
"Game loaded into memory", "Game too big to preload (…)".

**Wait for Server Index** is for big zip, 7z and RAR archives whose seek index the server builds on demand (§2.5.2
of the protocol). Off: the first play asks once, the server starts building, and the archive loads whole (as long
as it fits the RAM budget); later plays stream. On: the player waits and shows "Preparing game for first play NN%
(about N min)" until the index is ready, then streams. The spacing between restart points is a server setting
(`seekindex.mjs --step` for zips, `--archive-step` for 7z/RAR, default 256 KiB / 1 MiB; `server.mjs` config
`indexes.stepKiB` / `indexes.archiveStepKiB`).

### Locking

```js
EJS_streamLock = true;                 // every streaming setting fixed to the host's value
EJS_streamLock = ["mode", "preload"];  // only these (also "mode,preload")
```
Lock names: `mode`, `cacheSize`, `preload`, `autoDiscSwap`, `badge`, `indexWait`. Locked settings are hidden from the player's
menu; the Streaming section itself stays, for its "Stream info…" panel.

### Streaming status

What the player sees while a streamed game loads and runs:

- **Loading text**: "Connecting to server" while the server is checked for Range, "Reading game archive" while a
  zip's directory is read, then "Download Game Data 45% (12.3 MB / 27.1 MB)" for the data needed before start
  (just the percent below 1 MB).
- **Network badge** (top right, Network Badge setting): speed now (`↓ 12.3 Mbit/s`) or the measured link speed,
  green normally, amber for 20 s after a wait of 500 ms or more (shorter is about what a real CD seek takes) and while the link is slow, red with "Connection
  lost" on a stream error. Auto shows it only when amber or red. Clicking it opens Stream info.
- **"Paused N s waiting for data"**: after a wait of `EJS_streamPauseNotice` ms or more (default 1000; waits less than
  300 ms apart count as one), at most once every 10 s.
- **Stream info…** (Streaming menu, or click the badge): mode, status, speed now, link speed and what the system
  wants, latency, fetched vs game size, total and longest wait, block cache use + hit rate, memory limit, preload,
  and how each file is loaded. Refreshed every second.

A cache miss blocks the page while the data arrives, so nothing on the page can update during the wait itself. The
badge's spinner is a CSS transform animation, which the browser keeps running while the page is blocked; it spins
whenever the badge is amber or data is being fetched, so it's already moving when a wait starts. The pause notice
appears right after the wait.

### Other host variables

| Variable | Effect |
|---|---|
| `EJS_streamMemoryBudget` | RAM budget in MB (instead of deviceMemory / 4) |
| `EJS_streamGameUrl` | `false` = never stream a plain URL, `true` = probe any plain URL (any core) |
| `EJS_zipMembers` | `false` = load game zips whole instead of mounting members |
| `EJS_lazyDiscs` | `false` = load every disk of a set before start |
| `EJS_seekIndexBase` | base URL of a seek index folder/server (`<base><library path>.esidx`, with `EJS_libraryBase`), `false` = never ask for an index (embedding.md §3.12, romm.md) |
| `EJS_streamAuth` | bearer token / `getToken()` (see streaming-protocol.md 2.6) |

## 4. Player menu

Settings → **Streaming** (only for games read from a server; locked items left out):

- Streaming Mode (Requires restart): Auto / Stream when possible / Load whole into memory
- Stream Cache Size (Requires restart): Auto / 32 / 64 / 128 / 256 MB
- Background Preload: Disabled / Enabled
- Auto Disc Swap: Disabled / Enabled (disc and disk sets only)

## 5. Recipes

| Situation | Settings |
|---|---|
| Home LAN / fibre | nothing (Auto) |
| Phone on mobile data | Auto + player turns Background Preload on (or host `EJS_streamPreload = true`) |
| Kiosk / fixed behaviour | host values + `EJS_streamLock = true` |
| Static host that can't do Range (some CDNs, GitHub Pages with compression) | Auto works for games that fit in RAM; bigger ones get the clear error. Better: serve the game files from a Range-capable origin (CORS, streaming-protocol.md 1.5) |
| Slow, unreliable link, small games | `EJS_streamMode = "whole"` (or the player picks it) |
| Low-memory devices | `EJS_streamMemoryBudget` lower (e.g. 512); cache follows (32 MB) |

## 6. Seeing what happened

```js
EJS_emulator.streamDecisions(); // [{ path, mode, reason, fallback?, as?, member?, probe? }] per file / zip member
EJS_emulator.streamStats();     // fetched bytes, requests, worst blocking read, cache, budget, link, preload, settings
```
`streamStats().settings.source` says where each setting came from (`player`, `host`, `default`).

Code: `data/src/streampolicy.js` (every rule above, pure functions, unit-tested in
`tools/emulatorstream/test-streampolicy.mjs`), `data/src/stream.js` (manifest, whole loads),
`data/src/streamfs.js` (block reads, on-demand disks, zip members, preload).

## 7. Tested combinations

Headless Edge, local dev server reading games from a network share (≈ 4.5 MB/s, so whole loads are slow on
purpose). Every case also checked that no game data ended up in IndexedDB. "At start" = game bytes fetched before
the game was running.

| Case | Mode / setup | Start | At start | Result |
|---|---|---|---|---|
| PS1 CHD 261 MB (manifest) | Auto | 2.0 s | 0.4 MB | stream |
| | Stream | 0.9 s | 0.1 MB | stream |
| | Whole | 56.5 s | 261 MB | whole |
| | Auto + preload | 1.1 s | 0.4 MB | stream, preload done (258 MB in RAM) |
| | plain `.chd` URL, Auto | 0.9 s | 0.1 MB | stream |
| | budget 256 MB | 0.9 s | 0.1 MB | stream, cache 32 MB |
| | server without Range | 6.4 s | 261 MB | whole (fallback) |
| | no Range + budget 256 MB | 0.5 s | 0 | "too big … needs Range support" before download |
| | link throttled to 3 Mbit/s | 2.0 s | 0.4 MB | slow link detected (2.5 < 11.3 Mbit/s), notice shown |
| DOS zip 226 MB + seek index (plain URL) | Auto | 1.4 s | 0.5 MB | stream |
| | Stream | 1.1 s | 0.5 MB | stream |
| | Whole | 44.5 s | 226 MB | whole |
| | server without Range | 65.7 s | 226 MB | whole |
| DOS zip 1 MB | Auto | 1.3 s | 0.6 MB | whole |
| Amiga ADF set, 4 disks (multi-drive off) | Auto | 2.3 s | 0.9 MB | on demand, 1 of 4 disks loaded |
| | Whole | 1.3 s | 2.6 MB | 4 of 4 before start |
| | server without Range | 1.2 s | 0.9 MB | on demand, 1 of 4 |
| Atari ST, 4 zipped disks | Auto | 1.5 s | 0.4 MB | on demand, 1 of 4 |
| | Whole | 1.7 s | 1.6 MB | 4 of 4 |
| CD32 zip 625 MB (plain URL, index) | Auto | 14.7 s | 8.1 MB | zip members |
| | Stream | 5.6 s | 8.8 MB | zip members |
| | Whole + budget 512 MB | 0.3 s | 0 | "too big … Set Streaming mode to Auto" before download |
| CD32 zip 5 MB | Auto | 2.7 s | 5.1 MB | whole |
| Mega Drive zip | Auto / Stream / Whole | 0.8-6.3 s | 1.4 MB | whole |
| GBA zip 24 MB | Auto | 8.7 s | 24 MB | whole |
