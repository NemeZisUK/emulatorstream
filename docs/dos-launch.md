# DOS launch hints (DOSBox Pure)

A launch hint tells the player how to start a DOS game zip without DOSBox Pure's start menu: which CD or floppy
image inside the zip to insert, which program to run, keys to type, and a few machine settings. The game zip is
never changed. The player builds a tiny overlay in memory and nothing is written to the server.

## How it works
DOSBox Pure opens `GAME.dosc` next to `GAME.dosz` and lays it over the C: drive, reading the `DOS.YML` inside it. When
a hint applies, the player:
1. renames the mounted game (streamed or in memory) from `GAME.zip` to `GAME.dosz` (its seek index follows:
   `GAME.dosz.esidx`);
2. writes `GAME.dosc`, a stored zip holding the generated `DOS.YML` (plus `[Variant]/DOS.YML` folders);
3. starts the core with `GAME.dosz`.

The save file name doesn't change (DOSBox Pure names it after the game name without the extension), so old saves
still load.

**The player's own choice comes first.** If they set an item as the default in the start menu (right arrow, "Set Auto
Start"), DOSBox Pure keeps that in `C:\AUTOBOOT.DBP` in the save file, and it beats the hint. Holding Shift (or L2/R2)
while restarting, or L on the on-screen keyboard, gets back to the start menu.

## Hint format
```json
{
  "run": "C:\\COMCONRA\\REDALERT\\RA.EXE",
  "mount": "comconra/cd/Command & Conquer - Red Alert (USA) (Soviet Disc) (Rerelease) (19991021).cue",
  "input": "(WAIT:300)1",
  "settings": { "cpu_year": 1996, "sound_card": "sb16", "mem_size": 16 }
}
```
| Field | DOS.YML key | Notes |
|---|---|---|
| `run` | `run_path` | Program to run, a DOS path. Upper-cased by the player (DOSBox Pure looks programs up by their 8.3 name). `C:\` is added when no drive is given. Arguments after a space are kept as written. Long (non-8.3) folder names don't work here: use the 8.3 name the start menu shows. |
| `mount` | `run_mount` | CD/floppy image inside the zip to insert before running, as its path in the zip (`/` or `\`, any case). |
| `input` | `run_input` | Keys typed after the start, DOSBox Pure syntax: plain text, `(WAIT:ms)`, `(WAITMODECHANGE)`, key names in brackets such as `(enter)` (its `DBP_YMLKeyCommands` list). |
| `settings` | same names | Any of `cpu_type cpu_cycles cpu_hz cpu_year cpu_max_cycles cpu_max_hz cpu_max_year mem_size mem_xms mem_ems mem_umb mem_doslimit video_card video_memory video_voodoo sound_card sound_port sound_irq sound_dma sound_hdma sound_midi sound_gus sound_tandy`. Values as DOSBox Pure takes them. |
| `variants` | `[name]/DOS.YML` | Up to 16 `{ name, run?, mount?, input?, settings? }`. DOSBox Pure then shows a "Select Game Configuration" list (sorted by name) instead of starting straight away; the root fields apply to every variant. |

Values can't hold control characters or `" #"` (that starts a DOS.YML comment). Bad fields are dropped with a
console warning; a hint with nothing usable left is ignored, and the game starts with the normal start menu.

Red Alert with a choice of campaign:
```json
{ "variants": [
  { "name": "Allied campaign", "mount": "comconra/cd/Command & Conquer - Red Alert (USA) (Allied Disc) (Rerelease) (19991021).cue", "run": "C:\\COMCONRA\\REDALERT\\RA.EXE" },
  { "name": "Soviet campaign", "mount": "comconra/cd/Command & Conquer - Red Alert (USA) (Soviet Disc) (Rerelease) (19991021).cue", "run": "C:\\COMCONRA\\REDALERT\\RA.EXE" },
  { "name": "Setup (sound card)", "run": "C:\\COMCONRA\\REDALERT\\SETUP.EXE" }
] }
```

## Where the player gets a hint (first match wins)
1. **`EJS_dosLaunch`** on the page: a hint object, a function `({ fileName, gameUrl, gameId, rom }) => hint | null`
   (may be async), or `false` to turn hints off.
2. **Manifest** `dosLaunch` (same object; `manifest.mjs validate` checks it).
3. **Host profile.** Under RomM the player asks `<origin>/emulatorstream/hints/<rom library path>.json` (same login
   as RomM, see [romm.md](romm.md) "DOS launch hints"). `EJS_dosLaunchBase` changes the base; `false` turns it off. A
   404 means no hint. `tools/emulatorstream/index-server.mjs --hints-dir DIR` serves these from a folder and checks each
   one before sending it.
4. **Hint folder on any host:** with no host profile, `EJS_dosLaunchBase` (+ `EJS_libraryBase`) makes the player ask
   `<base><library path>.json` (source `hint folder`; 404 = none). See [embedding.md](embedding.md) §3.12.

Only used with the DOSBox Pure core and a `.zip` game. `emulator.dosLaunch()` returns `{ source, hint, text }` or
null, and the `dosLaunch` event fires when one is applied. The console logs `[EJS DOS] Launch hint from …`.

Test page: `tools/emulatorstream/test.html?core=dos&game=…&doslaunch=<JSON>` (`&doslaunch=0` = off).

## Making hints from eXoDOS (`exo-hints.mjs`)
eXoDOS game zips can't start by themselves under DOSBox Pure: eXo keeps the launch setup outside the zip
(`!dos/<game>/dosbox.conf`, shipped in `Content/!DOSmetadata.zip`) and its batch files use eXo's folder layout.
`tools/emulatorstream/exo-hints.mjs` turns that metadata into one hint per game. It runs on the host, and the metadata
and the hints it writes stay there (eXo's work, never shipped with EmulatorStream.js).

```
node tools/emulatorstream/exo-hints.mjs --meta "<eXoDOS>/Content/!DOSmetadata.zip" --games <folder of game zips> \
     --out <hints folder> [--only "<zip name>"]... [--compare <hand-written hints>] [--dry-run]
```
- Finds each game's `!dos` folder by `<zip name>.bat`, reads `dosbox.conf`, then follows the autoexec and the game's own
  batch files inside the zip (`RUN.BAT`, `GO.BAT`, …) down every `choice` menu entry: `mount`/`imgmount` (first image of
  a list), `cd`, drive changes, `call`, `goto`, `set`, `if errorlevel`/`if exist`/`if %x%==y`, `CONFIG -set`. The last
  program a menu entry starts becomes `run`, the CD image it mounted becomes `mount`.
- Several playable entries → `variants` named after eXo's "Press N for …" lines (shared run/mount/settings moved to the
  top). Left out: quit/setup/network/cheat entries, entries that loop back to the menu, MT-32 and Sound Canvas entries
  (no ROMs/soundfont by default), duplicates, and games whose sound is ScummVM-only (`.SOF` without `.SOU`).
- Settings from `dosbox.conf`: `memsize` → `mem_size` (KB), fixed `cycles` up to 50000 → `cpu_cycles` (higher ones and
  auto/max are left to DOSBox Pure), `machine` → `video_card`, `sbtype`, `irq`, `gus`, `tandy`, `xms/ems/umb=false`.
- When eXo's chain can't be followed inside the zip, two guarded guesses: the only non-setup program in the game
  folder, and the first CD image under a `cd` folder. Both are listed in `exo-hints-report.json` in the output folder,
  along with what was dropped and the side effects a hint can't do (copied sound config files and so on).
- Under RomM, push the folder with `romm/romm-esindex.ps1 hints -Ssh docker -HintsDir <folder>`.

## Tested (headless Edge, dev server, 2026-12-26)
| Game | Hint | Result |
|---|---|---|
| Red Alert (2.1 GB zip, streamed + seek index) | mount Soviet cue + run RA.EXE | no clicks → intro FMV (73 MB fetched) |
| Red Alert | 3 variants | "Select Game Configuration" list; Soviet click → intro |
| Red Alert | none / `doslaunch=0` | normal start menu |
| Commander Keen 4 (0.6 MB, in memory) | `run: CKeen4/keen4.exe`, cpu_year | title screen, no clicks |
| Commander Keen 4 | wrong exe name | DOSBox Pure: "Illegal command", any key → start menu |

### `exo-hints.mjs` on the 12 eXoDOS test games (RomM's live player, 2026-12-26)
11 hints (Day of the Tentacle left out: ScummVM-only sound). Each generated hint covers every start of the earlier
hand-written one. All boot with 0 clicks, or 1 click on the variant list:
Keen 4 title, DOOM demo, Full Throttle menu, Ultima VIII intro, Discworld title, Phantasmagoria menu, WC3 speed test,
Flashback floppy + CD version (new) intros, Prince of Persia v1.1 Game Blaster (new) + v1.3, Tomb Raider Gold 6 entries
(3DFX + PlayStation-style audio checked), Red Alert Soviet → "Please Stand By". `test-exo-hints.mjs` 56/56.
