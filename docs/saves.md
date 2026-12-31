# Saves: one folder per game

EmulatorStream.js keeps each game's in-game saves (SRAM, memory cards, NVRAM, DOSBox Pure drive changes, ...) in its
own folder, so two games with the same file name (`Disc 1.cue`, `game.chd`, `RUN.BAT`) never share a save. The same
key names the game's state in the browser.

## How the game is identified

First match wins:

| # | Source | Set by | Example key |
|---|---|---|---|
| 1 | `EJS_saveKey` | host page | `host-abc-03463ce59a59a9` |
| 2 | manifest `id` | manifest (streaming-protocol.md §3) | `romm_4512-14bd08538a248d` |
| 3 | `EJS_gameID` | host page | `game12-0a68bfd6f2bd71` |
| 4 | `sha1` of the boot file (or of the first ROM file when the boot file is generated) | manifest | `a9993e364706-…` |
| 5 | game URL without query string or fragment | `EJS_gameUrl` / manifest file URL | `Alien_Trilogy_USA-0215a1ec59894c` |
| 6 | `EJS_gameName`, else the file name | uploads / blob URLs | `Sonic-…` |

The key is a readable part plus a 14-digit hash of the full source, so the same file name on two servers or in two
folders gives two keys, and signed URLs (which change their query string) keep one key.

## Signed-in accounts

Set `EJS_saveAccount` to the player's account id when the host has a login. Saves then go under an account folder,
so two people sharing a browser don't share saves:

```js
window.EJS_gameID = 4512;          // or a manifest "id"
window.EJS_saveAccount = "simon";  // the host's user id
```

```
/data/saves/u-simon-1149cf91f6e157/game4512-…/<save files>
```

## Reading the saves

```js
EJS_emulator.saveIdentity();   // { key, source, kind, account, dir, moved }
EJS_emulator.saveFiles();      // [{ path, size, mtime }], every file in the game's folder
EJS_emulator.saveFiles(true);  // same, with data (Uint8Array)
```

## Where saves are stored

The game's folder lives in memory while it runs. Before the core starts it is filled from the save store; while the
game runs, changed, new and deleted files are written back (checked every 2 s, after every RetroArch save, when
the tab is hidden and on exit). The store is picked by the host page, see [storage-api.md](storage-api.md):

| Host sets | Store | Notes |
|---|---|---|
| `EJS_storage = { list, get, put, remove }` | host object | e.g. the host's own account API |
| `EJS_storageUrl` (+ `EJS_storageToken` / `EJS_storageGetToken`) | REST server | account taken from the request (cookie/token) |
| `EJS_saveStorage = "none"` | memory only | nothing kept after the visit; Export/Import still work |
| nothing | this browser (IndexedDB `EmulatorStream-saves`) | default |

With the browser store and no `EJS_saveAccount`, the player sees "Not signed in: saves stay on this device" at
start (`EJS_saveNotice = false` hides it). If the store can't be read at start, the game still runs, the player is
told, and nothing from that visit is written back, so a failed load can't overwrite the stored saves. Failed
writes are retried (5 s, doubling up to 1 min) and the player is told once.

```js
EJS_emulator.saveStorage();   // { mode, signedIn, syncing, loadError, pending, pulled, pushed, removed, errors, ... }
await EJS_emulator.flushSaves();  // RetroArch save + wait until the store has everything
```

## Saves from older versions

Older versions kept saves in the IDBFS database `/data/saves`, in shared folders (`/data/saves/<file name>.<ext>`
and `/data/saves/<core folder>/<file name>.<ext>`). With the browser store, when the store has nothing for a game
yet, that game's files are read from the old database (its own folder, plus matching files `<boot file name>.<ext>`
/ `<boot file name>.pure.zip` from the shared folders), copied into the game folder and stored. The old database is
only read, never changed. The single browser state older versions kept per game (IndexedDB `EmulatorJS-states`,
key `<name>.state` or the game key) is copied into state slot 1 the first time the states are listed or slot 1 is
loaded (only if slot 1 is empty). The old record stays, and a `localStorage` flag
(`EmulatorStream-adopted-state:<key>`) stops it being copied again. So going back to stock EmulatorJS still finds
the old saves and state, but not progress made since the switch (see [upgrading.md](upgrading.md)).

## Save states

States go to the same store as the saves (kind `state`), so they follow the signed-in account too. Each game has
slots 1-9 plus an `auto` slot. A slot is three files:

```
slot-<n>.state   the RetroArch state
slot-<n>.webp    picture of the screen (max 320×240; jpg when the browser can't make webp, none if it failed)
slot-<n>.json    { v, slot, time, size, core, game, thumb, thumbType, width, height }, written last
```

- **Save State / Load State** (bottom bar), **Quick Save / Quick Load** (right-click menu) and the save/load
  hotkeys all use the current slot (Settings → Save States → Save State Slot, or the slot hotkey).
- **Save State Location** = "Keep in save storage" (default) or "Download" (state file download, file picker to
  load, as upstream).
- **Auto Save State on Exit** (off by default; host default `EJS_autoSaveState = true`): the `auto` slot is written
  when the player exits, when the tab is hidden (switching tabs, phone home button; at most every 20 s) and is
  loaded at the next start ("RESUMED FROM AUTO STATE"), unless the host gives `EJS_loadState`. Its picture is the
  last one taken while playing (every 30 s), because none can be taken while leaving. Closing the tab or navigating
  away without the tab being hidden first is best effort: the browser may stop before the state is stored.
- The host events `saveState` / `loadState` still replace the built-in buttons when a handler is set. New events
  `stateSaved` (slot meta) and `stateLoaded` (`{ slot, resumed? }`).

```js
await EJS_emulator.saveStateToSlot(3);       // → meta, or false; no slot = current slot
await EJS_emulator.loadStateFromSlot(3);     // → true / false
await EJS_emulator.listStates();             // [{ slot, time, size, core, game, thumb, thumbType, width, height }], newest first
await EJS_emulator.stateThumbnail(3);        // Blob or null
await EJS_emulator.deleteState(3);
```

Tested in headless Edge (PS1 Alien Trilogy, Mega Drive Sonic 2): browser/REST/host/none stores, reload, other
account sees nothing, hotkeys, load really restores the game, auto state resume + exit, old browser state copied,
Download mode.

## Where each core writes

RetroArch adds a folder per core inside the game folder. Tested in headless Edge (game started, saves flushed, every
file written listed):

| Core | Files in the game folder | Outside the game folder |
|---|---|---|
| pcsx_rearmed, mednafen_psx_hw | `PCSX-ReARMed/` / `Beetle PSX HW/<name>.srm` (memory card, 128 KiB) | none |
| mednafen_pce (PCE CD) | `Beetle PCE/<name>.srm` (backup RAM) | none |
| mednafen_pcfx | `Beetle PC-FX/<name>.srm` | none |
| neocd | `NeoCD/<name>.srm` | none |
| same_cdi | `SAME_CDI/same_cdi/cfg/…` (MAME cfg/NVRAM) | none |
| ppsspp | `PPSSPP/PSP/SAVEDATA/<game id>/…` (the game's memory stick saves) | assets only |
| mgba | `mGBA/<name>.srm` | none |
| mupen64plus_next | `Mupen64Plus-Next/<name>.srm` | `mupen64plus.ini`, unpacked ROM (not saves) |
| virtualjaguar | `Virtual Jaguar/<name>.srm` | none |
| genesis_plus_gx (MD, Mega CD), opera, dosbox_pure, puae, hatari | folder ready; nothing written until the game saves | none |
| prboom (Doom, Heretic, Hexen) | `PrBoom/<name>/prbmsav0.dsg` … `prbmsav7.dsg` (the game's own save slots, about 40 KiB each); hosts that sync one save file get them all in `PrBoom/<name>.dsg` ([romm.md](romm.md)) | none |
| uzdoom (Doom, Heretic, Hexen, Strife, add-ons) | `UZDoom/uzdoom/savegames/*.zds` (in-game saves, autosaves, quick saves; no save states) + `UZDoom/uzdoom/uzdoom.ini` (settings); hosts that sync one save file get every `.zds` in `UZDoom/<name>.srm` ([romm.md](romm.md)) | `uzdoom-assets.zip` unpacked to `/uzdoom` (not saves) |
| px68k | `PX68K/<name>.srm` (X68000 SRAM, 16 KiB, exposed as save RAM by core patch `px68k/0002`) | none (`/keropi/sram.dat` is only read at boot) |

Floppy disk writes are kept separately, see below.

## Disk writes

Games that save onto their floppy (Amiga, Atari ST, X68000 …) or hard disk image write into the disk file. The
server's file is never changed. Instead the pages (32 KiB) of a disk that differ from the server's copy are kept as an
**overlay** in the save store (kind `disk`, same game key and account as the saves) and put back on top of the disk
the next time it loads, before the core reads it.

- Covered: every disk image the game can write, whether it was loaded whole into memory or is a disk of a set fetched
  on demand (`EJS_LazyFile`, also zipped disks). Disk extensions: `adf hdf st msa stx dim xdf d88 88d hdm dup 2hd hdi
  fdi d64 d71 d81 g64 x64 dsk img ima vfd atr xfd ssd dsd mfm`. Files streamed by Range (big images) are read-only.
- A disk of a set that isn't loaded this visit keeps its stored overlay untouched; its overlay is applied when the
  disk is first read or inserted.
- A disk can change size (a core rewriting it with `fopen("wb")`, e.g. Hatari saving an MSA); the overlay records the
  new size.
- Each overlay remembers the size and CRC-32 of the disk it was made from. If the server's disk is different (a new
  dump, a fixed file), the overlay is **not** applied: the player sees "Saved disk changes not used (…): saved for a
  different version of this disk" and the old overlay stays in the store until that disk is written again.
- Writing a disk back to exactly the server's contents removes its overlay.
- **px68k and hatari** keep each disk in their own memory and write it to the file only when it's ejected. The player
  writes them back on disk swaps (the core does it) and on exit (eject + re-insert of the current disk);
  `emulator.writeBackDisks()` does the same at any time. Closing the tab without exiting can lose that visit's disk
  writes on these two cores. px68k only writes back the disk in the swap drive (`px68k_disk_drive`, FDD1 by default).
- Host option `EJS_saveDisks = false` (test page `&savedisks=0`): disk writes stay in memory for the visit only.

Overlay file (`<disk path>.esov`, little-endian): `"ESOV"`, u16 version (1), u16 0, u32 page size, u64 base size,
u32 base CRC-32, u64 size, u32 page count, the page numbers (u32 each, ascending), then each page's bytes
(`min(page size, size - page × page size)`). Code: `data/src/diskoverlay.js`.

```js
EJS_emulator.saveStorage().disks;   // { syncing, loadError, files: [{ path, loaded, applied, changed, overlayBytes }], sync }
await EJS_emulator.writeBackDisks(); // px68k/hatari: eject + re-insert; then stores the overlays
await EJS_emulator.flushSaves();     // saves + disk overlays
```

Tested in headless Edge: a real Atari ST write (TOS desktop "New Folder" on a formatted disk → exit → reload → the
folder is still on the disk), Amiga ADF set (disk 1 + disk 3 written, disk 3 overlay applied only when read, disk 2
untouched), single ADF loaded whole, whole-disk rewrite, REST store (file under `<account>/disk/<game>/`, other
account sees nothing), off switch, changed server disk (not applied + message), exit path.
