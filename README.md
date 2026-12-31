<p align="center">
  <img width="560" src="docs/logo/emulatorstream-dark.svg#gh-dark-mode-only" alt="EmulatorStream.js">
  <img width="560" src="docs/logo/emulatorstream-light.svg#gh-light-mode-only" alt="EmulatorStream.js">
</p>

<p align="center">
  <a href="https://discord.gg/9PCazb7r4u"><img src="https://img.shields.io/discord/1587481697547591805?label=Discord&logo=discord&logoColor=white&color=5865F2" alt="Join the EmulatorStream.js Discord"></a>
  <a href="https://github.com/NemeZisUK/emulatorstream/releases"><img src="https://img.shields.io/github/v/release/NemeZisUK/emulatorstream?label=release" alt="Latest release"></a>
</p>

# EmulatorStream.js

**Play disc and disk games in the browser without downloading them first.** EmulatorStream.js is a browser emulator
that **streams** the game from your server with HTTP `Range`: it fetches only the parts the emulator is reading right
now. Nothing downloads up front, and **no copy of the game is kept on the device**.

**Already running EmulatorJS?** EmulatorStream.js is a **drop-in replacement**: same page code, old saves kept. Put it
next to your current `data/` folder, run `check-install.mjs` to see if your pages need anything, and switch with one
line. Going back is the same line. See [Switching from EmulatorJS](docs/upgrading.md).

Status: **0.7.1** (72 cores), see [Releases](https://github.com/NemeZisUK/emulatorstream/releases). Licence: **GPLv3**.

**Community:** questions, setups and ideas on the [EmulatorStream.js Discord](https://discord.gg/9PCazb7r4u). Bugs
that need a code change are best opened as [GitHub issues](https://github.com/NemeZisUK/emulatorstream/issues) too.

## Why it was made

Browser emulators normally **download the whole game before it starts**. That's fine for a small cartridge ROM, but a
CD/DVD-based game is a 300 MB-4 GB ISO / BIN / CHD, and big DOS games and disk sets aren't much smaller. You wait for the
full download every time, a copy of the game sits in the browser's storage, and phones or slow links often can't cope.

EmulatorStream.js was made to **stop downloading full ISOs and stream them instead**: the emulator asks the server for
just the sectors it is reading right now, so a game starts in seconds, uses little memory, and nothing is left behind
on the device when you close the page.

## What it does

- **Streams from any plain HTTP server that supports `Range`.** Server helpers are optional.
- **Drop-in for EmulatorJS sites:** same page API (`EJS_*` settings); serve our `data/` folder and keep your page.
  Install it next to the old one, check your pages with `check-install.mjs`, and go back with a one-line change
  ([upgrading.md](docs/upgrading.md)). Old EmulatorJS saves and save states are copied over once and never removed.
  Games are no longer stored in IndexedDB.
- **CD-based systems:** PlayStation, Saturn, Mega CD, PC Engine CD, PC-FX, 3DO, CD-i, PSP, Neo Geo CD, Amiga CD32,
  CDTV and DOS CD images. Works with CHD, ISO, BIN/CUE, PBP and CSO, multi-disc sets and in-game disc swaps.
- **Systems EmulatorJS doesn't have:** Sharp X68000 (px68k), Atari ST/STE/TT/Falcon (Hatari), Neo Geo CD (NeoCD) and
  a second Saturn core (YabaSanshiro).
- **Big DOS games** (DOSBox Pure), with a seek index for large zips and per-game **launch hints** that skip the start
  menu (a small overlay laid over the game zip, which is never changed). `exo-hints.mjs` can generate hints from eXoDOS
  metadata you already have.
- **Floppy images:** Amiga, Atari ST (including IPF), Sharp X68000, MSX, with multi-disk sets.
- **Disk writes kept, server copy untouched:** when a game writes to a floppy or hard disk image, only the changed
  pages are saved as an overlay in your save storage and laid back over the disk next time.
- **Manifests (optional):** a small JSON file describes a multi-file game (discs, tracks, BIOS, index, launch hint)
  and can carry auto disc-swap rules that change disc when the game reads a given spot. Built with `manifest.mjs`
  ([streaming-protocol.md](docs/streaming-protocol.md)).
- **Archives:** files inside zips, 7z and RAR5 archives (split ones too: `.7z.001`, `.part1.rar`) are streamed in
  place, not unpacked first. Big LZMA/LZMA2 and RAR5 members stream through a seek index decoded by the player's own
  restartable decoders; other 7z methods and RAR4 are unpacked in memory (any 7z method incl. Deflate/BZip2).
- **Seek index files (`.esidx`) for ISOs inside zips:** a compressed zip normally has to be read from the start, so
  jumping to the end of a zipped CD image means downloading everything before it. A small `<zip>.esidx` file (about
  6 % of the zip's size) stores restart points, so the emulator can jump straight to any part of the image. The zip
  itself is never changed, and the index can sit next to it or in a separate index folder (the auto-indexer never
  writes into your game folder). The reference server and RomM add-on build them automatically in the background
  the first time a game is played (first play works without one, later plays are fast); zips with nothing to index get
  a tiny `<zip>.esidx.none` marker so they aren't checked again. Example: Full Throttle went from 253 MB downloaded
  (and frozen) to its intro at 28 MB. 7z and RAR5 get a v2 index (decoder checkpoints every 1 MiB plus the history
  they need, 10-48 % of the archive) built the same ways. See [seek-index.md](docs/seek-index.md) and
  [seek-index-v2.md](docs/seek-index-v2.md).
- **Cartridge and home-computer systems** load as normal (see the full list below).
- **Fallback rules and settings:** each file is streamed, fetched on demand or loaded whole depending on its size and
  type; a RAM budget gives a clear "too big" error instead of a crash, a slow-connection notice warns before a bad
  start, and hosts or players can set the streaming mode (Settings → Streaming) or lock it
  ([streaming-settings.md](docs/streaming-settings.md)).
- **Saves and states:** per-game save folders (games that share a file name like `Disc 1.cue` never share saves), an
  optional server storage API, a save-state browser with thumbnails, BIOS checks (md5, region) with free BIOS
  fallbacks (EmuTOS, C-BIOS) or built-in HLE.
- **RetroAchievements** on every core, with an optional server proxy so login details stay on the server.
- **Cross-origin isolation without server headers:** threaded cores need it; hosts that can't send COOP/COEP can use
  the included service worker (`coi-sw.js`).
- **Host profiles:** hosts like RomM are detected and get matching defaults (their own save sync, including DOS saves).
- **Sidecar folders:** seek indexes and launch hints can live in their own folder, so a read-only game library is
  never written to.
- **Events and APIs** for host pages (game start, save/state, disc change, BIOS, achievement events; pad and mouse
  info, streaming decisions): see [embedding.md](docs/embedding.md).
- **Player:** stream status badge, Disks menu, per-system controller layouts with a pad picture, touch pads for every
  system, mouse support (gamepad-as-mouse, touch trackpad) for Amiga, Atari ST, X68000 and DOS, a cleaner core
  settings page, theming, keyboard/gamepad menu navigation, accessibility options and a patch picker (IPS/BPS/UPS).
- **Safe defaults:** no requests to outside CDNs unless the host turns them on. You host the player and cores yourself.
- **Ships no games, ROMs or commercial BIOS files.**

## Supported systems

Every system below has its core in the release (`data/cores/`). **Bold** = disc or disk based, where streaming
matters most. ★ = not in EmulatorJS, added by this project.

| Maker | Systems | Cores |
|---|---|---|
| Sony | **PlayStation**, **PSP** | Beetle PSX HW, PCSX ReARMed; PPSSPP |
| Sega | **Saturn**, **Mega CD / Sega CD**, Mega Drive / Genesis, 32X, Master System, Game Gear | Yabause, YabaSanshiro ★; Genesis Plus GX, PicoDrive, SMS Plus GX |
| Nintendo | NES / Famicom, SNES, Nintendo 64, Game Boy, Game Boy Color, Game Boy Advance, Nintendo DS, Virtual Boy, Pokémon Mini ★³ (free BIOS built in) | FCEUmm, Nestopia, Mesen ★⁴; Snes9x, bsnes¹; Mupen64Plus-Next, ParaLLEl N64; Gambatte, SameBoy ★⁴; mGBA; melonDS, DeSmuME, DeSmuME 2015; Beetle VB; PokeMini ★³ |
| NEC | **PC Engine CD / TurboGrafx-CD**, PC Engine / TurboGrafx-16, SuperGrafx, **PC-FX** | Beetle PCE, Beetle PC-FX |
| SNK | **Neo Geo CD** ★, Neo Geo Pocket / Color | NeoCD ★; Beetle NeoPop |
| Panasonic / Philips | **3DO**, **CD-i** | Opera; SAME CDi |
| Commodore | **Amiga**, **Amiga CD32**, **CDTV**, C64, C128, VIC-20, Plus/4 and C16, PET | PUAE; VICE (x64, x64sc, x128, xvic, xplus4, xpet) |
| Atari | **ST / STE / TT / Falcon** ★ (floppy incl. IPF, STX, MSA, ST), **800 / XL / XE** ★² (disks, carts, tapes; free AltirraOS built in), 2600, 5200, 7800, Lynx, Jaguar | Hatari ★; Atari800 ★²; Stella 2014, a5200 + Atari800², ProSystem, Handy, Virtual Jaguar |
| Sharp | **X68000** ★, **X1 / X1 turbo** ★⁵ (disks + `.tap` tapes, fast loading; tape BASIC games as an `.m3u` of BASIC disk + tape start by themselves) | px68k ★; X Millennium ★⁵ |
| NEC computers | **PC-98** ★⁵ (floppy and hard disk images; CD-only sets need a DOS boot disk), **PC-88** ★⁵ | Neko Project II kai ★⁵; QUASI88 ★⁵ |
| PC | **DOS** (zipped games and CD images, launch hints, seek index) | DOSBox Pure |
| Other computers | **MSX / MSX2** (C-BIOS included), Amstrad CPC, ZX Spectrum, ZX81¹, **SAM Coupé** ★⁴ (ROM built in, no save states), **Enterprise 64/128** ★⁴ (ROMs built in), **Thomson MO5 / TO7-TO9** ★⁴ (ROMs built in; add `_mo5` or `_to8` etc. to the file name to pick the model, TO8 otherwise) | blueMSX; Caprice32, CrocoDS; Fuse; 81 (EightyOne)¹; SimCoupe ★⁴; ep128emu ★⁴; Theodore ★⁴ |
| Other consoles | WonderSwan / Color, ColecoVision, Intellivision¹ (your own `exec.bin` + `grom.bin`), Vectrex ★³, Odyssey² / Videopac ★³ (your own `o2rom.bin`), Channel F ★³ (your own `sl31253.bin` + `sl31254.bin`), Watara Supervision ★³, Mega Duck ★³, Uzebox ★³ | Beetle Cygne; Gearcoleco; FreeIntv¹; vecx ★³; O2EM ★³; FreeChaF ★³; Potator ★³; SameDuck ★³; Uzem ★³ |
| Arcade | Arcade (incl. Neo Geo, CPS1, CPS2) | FBNeo, FB Alpha 2012 CPS1/CPS2, MAME 2003, MAME 2003-Plus |
| Engine | **Doom, Heretic, Hexen, Strife** ★⁶ (your own IWADs; add-ons as `.wad`/`.pk3`/zip load the IWAD they need by themselves, incl. ZScript/DECORATE/UDMF mods), PICO-8 carts ★² (`.p8`, `.p8.png`; not affiliated with Lexaloffle) | UZDoom ★⁶ (default), PrBoom; FAKE-08 ★² |

¹ New in 0.2.0. bsnes has no save states (use Snes9x
if you need them).

² New in 0.3.0.

³ New in 0.4.0.

⁴ New in 0.5.0. SameBoy and Mesen are accuracy-focused cores for Game Boy / Color and NES / Famicom (Mesen
needs your own `disksys.rom` for Famicom Disk System games).

⁵ New in 0.7.0. Each needs your own system ROMs (see [bios.md](docs/bios.md)); parts of the PC-98 and PC-88 sound
code are non-commercial only (`THIRD_PARTY.md`).

⁶ New in 0.8.0. UZDoom (GZDoom's successor) runs as our own libretro core: modern pad/keyboard/mouse controls with
free look, in-game saves only (no save states), needs threads + WebGL 2 (a cross-origin isolated page). PrBoom stays
as the lighter core (Settings → Core). Music sounds like a Sound Blaster 16 (OPL3 + the game's own
instruments) by default; the AWE32 option uses the bundled TimGM6mb sound font with reverb + chorus, or your own `.sf2`
in `uzdoom/soundfonts/`. See [docs/doom.md](docs/doom.md).

Not built yet: Nintendo 3DS (Azahar). A host can set `EJS_cdnFallback = true` to fetch EmulatorJS's stock core for
it, without our changes.

## Quick start

Serve the `data/` folder (from the repo or the release zip) next to your games, then:

```html
<div id="game"></div>
<script>
  EJS_player = "#game";
  EJS_core = "psx";
  EJS_gameUrl = "https://games.example/psx/game.chd";   // streamed by HTTP Range
  EJS_pathtodata = "/emulatorstream/data/";
</script>
<script src="/emulatorstream/data/loader.js"></script>
```

Threaded cores (Saturn, PSP, CD32 and others) need cross-origin isolation: see
[cross-origin isolation](docs/cross-origin-isolation.md).

**Already running EmulatorJS?** Follow [Switching from EmulatorJS](docs/upgrading.md).

Other ways to host it:

- **Static folder site:** turn a game folder into list + play pages, no server code:
  `node tools/emulatorstream/static-site.mjs build --games /srv/roms --out /srv/site --copy-data`
  ([static-site.md](docs/static-site.md)).
- **Reference server:** library, seek indexes, DOS hints, saves, RetroAchievements proxy and site from one JSON
  config, Node 22+, no `npm install`; Docker too: `node tools/emulatorstream/server.mjs` ([server.md](docs/server.md)).
- **RomM:** one-command installer on the RomM host, with update/rollback/revert
  ([integrations/romm](integrations/romm/README.md), details in [romm.md](docs/romm.md)). Other hosts:
  [integrations.md](docs/integrations.md).

## Documentation

Start with **[embedding.md](docs/embedding.md)** (a minimal page, every `EJS_*` setting, server checklist), or
**[upgrading.md](docs/upgrading.md)** when switching an EmulatorJS site, then:

| Topic | Guide |
|---|---|
| How streaming works | [streaming-protocol.md](docs/streaming-protocol.md), [streaming-settings.md](docs/streaming-settings.md) |
| Hosting | [cross-origin-isolation.md](docs/cross-origin-isolation.md), [CACHING.md](docs/CACHING.md), [server.md](docs/server.md), [static-site.md](docs/static-site.md) |
| DOS | [dos-launch.md](docs/dos-launch.md), [seek-index.md](docs/seek-index.md) |
| Saves and BIOS | [saves.md](docs/saves.md), [storage-api.md](docs/storage-api.md), [bios.md](docs/bios.md) |
| Extras | [retroachievements.md](docs/retroachievements.md), [ipf.md](docs/ipf.md), [controls.md](docs/controls.md) |
| Integrations | [integrations.md](docs/integrations.md), [romm.md](docs/romm.md), [frontends.md](docs/frontends.md) |
| Testing | [testing.md](docs/testing.md) |

## Development

```sh
npm i
npm run start      # local static server for the demo page
npm run minify     # build data/emulator.min.js before deploying
```

Tests are plain Node scripts in `tools/emulatorstream/` (`node tools/emulatorstream/test-<name>.mjs`); browser test
matrices are described in [testing.md](docs/testing.md). `tools/emulatorstream/dev-server.mjs` is a test server that
can throttle bandwidth, add latency or turn Range off, to try slow links (don't expose it). Core build scripts and our patches are in
`tools/emulatorstream/cores/`.

## Known limits

- Tested in Edge, Chrome and Firefox on Windows and Chrome on Android. Safari and iOS haven't been tested.
- Below about 3 Mbit/s, FMV on 2x CD systems stalls, and large zips take 40-50 s to start at 2 Mbit/s.
- IPF disks are read-only: in-game writes to an IPF disk are lost (save states still work).
- 7z archives with PPMd, BZip2, Deflate64, BCJ2 or big BCJ folders, and RAR4, are unpacked in memory, not streamed.
  Password protected archives aren't supported. Big compressed 7z/RAR members stream only once the server has a
  seek index; until then they load whole (or the player waits, with Wait for Server Index on).
- YabaSanshiro finds RetroAchievements games but can't unlock them (the yabause Saturn core can).
- More in [testing.md](docs/testing.md) "Known limits".

## Licences

EmulatorStream.js is **GPLv3** ([LICENSE](LICENSE)). The emulator cores keep their own licences, and **several are
non-commercial only** (Snes9x, Genesis Plus GX, PicoDrive, FBNeo, FB Alpha, MAME 2003, Opera/3DO, and px68k's sound
code). If you host commercially, leave those out. Full list: [THIRD_PARTY.md](THIRD_PARTY.md).

## Credits

- **[NemeZisUK](https://github.com/NemeZisUK)**: project owner, idea, direction and testing.
- **Claude (Anthropic)**: wrote the EmulatorStream.js code, core builds, tests and docs. Commits it helped with carry
  an `Assisted-by:` line.

Built on the work of:

- **[EmulatorJS](https://github.com/EmulatorJS/EmulatorJS)** and its contributors: the browser emulator this project is
  a fork of, plus their [RetroArch fork](https://github.com/EmulatorJS/RetroArch) and
  [core build recipes](https://github.com/EmulatorJS/build).
- **[RetroArch](https://github.com/libretro/RetroArch) / [libretro](https://www.libretro.com/)** and the authors of
  every emulator core we ship (Beetle/Mednafen, PCSX ReARMed, Yabause and YabaSanshiro, Genesis Plus GX, PicoDrive,
  Opera, NeoCD, SAME CDi, PPSSPP, PUAE, Hatari, px68k, blueMSX, DOSBox Pure and the rest): see
  [THIRD_PARTY.md](THIRD_PARTY.md).
- **[RetroAchievements](https://retroachievements.org/)** for the rcheevos library.
- **Olivier Galibert / [MAME](https://www.mamedev.org/)** for the IPF disk decoder used inside Hatari.
- **[EmuTOS](https://emutos.sourceforge.io/)** and **[C-BIOS](https://cbios.sourceforge.net/)**: the free BIOS
  replacements we ship.
- **Igor Pavlov** (LZMA SDK / 7-Zip decoder), **[libarchive](https://libarchive.org/)** + xz/liblzma, zlib and
  bzip2 (RAR and other 7z methods), **[nipplejs](https://github.com/yoannmoinet/nipplejs)** (on-screen stick),
  **[Socket.IO](https://socket.io/)** (netplay) and **[Emscripten](https://emscripten.org/)** (the web builds).
