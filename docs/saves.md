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

## Saves from older versions

Older versions kept every game's saves in shared folders (`/data/saves/<file name>.<ext>` and
`/data/saves/<core folder>/<file name>.<ext>`). When a game starts and its own folder doesn't have the file yet,
matching files (`<boot file name>.<ext>`, `<boot file name>.pure.zip`) are moved into it once, keeping the core
folder. A browser state stored under the old `<name>.state` key moves to the new key the first time it is
loaded.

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
| px68k | nothing | **`/keropi/sram.dat`** (X68000 SRAM in the BIOS folder: not kept yet) |

Floppy disk writes (Amiga, Atari ST, X68000 games that save to disk) are not save files and are not kept yet
(planned: disk overlays).
