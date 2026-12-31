# Third-party components and licences

EmulatorStream.js is a fork of [EmulatorJS](https://github.com/EmulatorJS/EmulatorJS) and is licensed under the
**GNU GPL v3** (see `LICENSE`). It ships **no games, ROMs or commercial BIOS files**.

This file lists everything we ship or build that was written by someone else. Last checked: 2026-12-16.

> ⚠ **Non-commercial cores.** Some emulator cores do **not** allow commercial use (selling, renting, or using them
> in a paid or ad-funded service). They are marked **NC** below. If you host EmulatorStream.js commercially, leave
> those cores out or get permission from their authors.

## Frontend

| Component | Source | Licence |
|---|---|---|
| EmulatorJS (the code this fork is based on) | https://github.com/EmulatorJS/EmulatorJS | GPL-3.0 |
| nipplejs (on-screen joystick) | `data/src/vendor/nipplejs.js`, https://github.com/yoannmoinet/nipplejs | MIT |
| Socket.IO client 4.8.1 (netplay) | `data/src/vendor/socket.io.min.js` | MIT |
| LZMA SDK 26.06 7z decoder (Igor Pavlov), inside `data/compression/extract7z.js` | https://github.com/ip7z/7zip `C/` @ `d3296e3`; our wrapper + build: `tools/emulatorstream/compression/` | Public domain (wrapper: GPL-3.0-or-later) |
| libarchive 3.8.12 (RAR, RAR5 and 7z readers), inside `data/compression/extractlibarchive.js` | https://github.com/libarchive/libarchive @ `68acf70`; our wrapper + build: `tools/emulatorstream/compression/` | BSD-2-Clause (wrapper: GPL-3.0-or-later) |
| xz 5.8.5 liblzma, inside `data/compression/extractlibarchive.js` | https://github.com/tukaani-project/xz @ `4ff438e` | 0BSD |
| zlib 1.2.13 + bzip2 1.0.6 (Emscripten ports), inside `data/compression/extractlibarchive.js` | https://github.com/emscripten-ports/zlib, https://github.com/emscripten-ports/bzip2 | Zlib licence; bzip2 licence (BSD-style) |
| `data/compression/extractzip.js` | our own code (uses the browser's `DecompressionStream`) | GPL-3.0-or-later |
| rcheevos (RetroAchievements library), linked into every core through RetroArch's `deps/rcheevos` | https://github.com/RetroAchievements/rcheevos | MIT |
| rahash server tool `tools/emulatorstream/rahash/rahash.cjs`: rcheevos rhash (from the RetroArch tree, with libretro-common `utils/md5.c`) + libchdr, zstd, LZMA 19.00, zlib 1.2.11 from beetle-pce-libretro `deps/` @ `a178f2f` | build: `tools/emulatorstream/rahash/` | rcheevos MIT, md5.c public domain (Solar Designer), libchdr BSD-3-Clause, zstd BSD-3-Clause, LZMA public domain, zlib zlib licence (our `rahash.c`: GPL-3.0-or-later). Server-side only, not in the player. |

## Emulator cores

Each core is a libretro core **statically linked with RetroArch** (EmulatorJS fork,
https://github.com/EmulatorJS/RetroArch, GPL-3.0) and built with Emscripten (MIT / University of Illinois NCSA).
Build recipe: https://github.com/EmulatorJS/build (`cores.json`). Source repos are the EmulatorJS forks
(`github.com/EmulatorJS/<repo>`), which mirror the libretro originals.

"Built" = we built it from source in our own build container (see `docs/` in the project folder).

| Core | System | Repo (EmulatorJS/…) | Licence | Notes |
|---|---|---|---|---|
| vice_x64, vice_x64sc, vice_x128, vice_xpet, vice_xplus4, vice_xvic | Commodore 8-bit | vice-libretro | GPL-2.0 | |
| fceumm | NES | libretro-fceumm | GPL-2.0 | |
| nestopia | NES | nestopia | GPL-2.0 | |
| snes9x | SNES | snes9x | **NC** (Snes9x licence) | |
| bsnes | SNES | bsnes-libretro | GPL-3.0-or-later | |
| gambatte | GB/GBC | gambatte-libretro | GPL-2.0 | |
| mgba | GBA | mgba | MPL-2.0 | |
| beetle_vb | Virtual Boy | beetle-vb-libretro | GPL-2.0 | |
| mupen64plus_next | N64 | mupen64plus-libretro-nx | GPL-2.0 | |
| parallel_n64 | N64 | parallel-n64 | GPL-2.0 (mupen64plus core) + LGPL-3.0 (gles2n64) + MIT (paraLLEl RSP/RDP) | no top-level licence file; per-component files |
| melonds | NDS | melonDS | GPL-3.0 | |
| desmume | NDS | desmume | GPL-2.0 | |
| desmume2015 | NDS | desmume2015 | GPL-2.0 | licence at `desmume/COPYING` |
| a5200 | Atari 5200 | a5200 | GPL-2.0 | |
| prosystem | Atari 7800 | prosystem-libretro | GPL-2.0 | |
| stella2014 | Atari 2600 | stella2014-libretro | GPL-2.0 | licence at `stella/license.txt` |
| handy | Atari Lynx | libretro-handy | zlib-style (Handy, © K. Wilkins) | licence at `lynx/license.txt` |
| virtualjaguar | Atari Jaguar | virtualjaguar-libretro | GPL-3.0 | licence at `docs/GPLv3` |
| genesis_plus_gx, genesis_plus_gx_wide | Mega Drive, **Mega CD**, SMS, GG | Genesis-Plus-GX(-Wide) | **NC** (Genesis Plus GX licence) | genesis_plus_gx **built** |
| picodrive | Mega Drive, **Mega CD**, 32X | picodrive | **NC** (PicoDrive licence) | |
| smsplus | SMS/GG | smsplus-gx | GPL-2.0-or-later | licence at `docs/license` |
| pcsx_rearmed | **PS1** | pcsx_rearmed | GPL-2.0 | **built** |
| mednafen_psx_hw | **PS1** | beetle-psx-libretro | GPL-2.0 | our build patch in `tools/emulatorstream/cores/patches/mednafen_psx_hw/` |
| mednafen_pce | PC Engine / **PCE CD** | beetle-pce-libretro | GPL-2.0 | |
| mednafen_pcfx | **PC-FX** | beetle-pcfx-libretro | GPL-2.0 | |
| mednafen_ngp | Neo Geo Pocket | beetle-ngp-libretro | GPL-2.0 | |
| mednafen_wswan | WonderSwan | beetle-wswan-libretro | GPL-2.0 | |
| yabause | **Saturn** | yabause | GPL-2.0-or-later | licence at `yabause/COPYING` |
| yabasanshiro | **Saturn** | *libretro/yabause*, branch `yabasanshiro` (not an EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-2.0-or-later | licence at `LICENSE`; our build patch in `tools/emulatorstream/cores/patches/yabasanshiro/` |
| opera | **3DO** | opera-libretro | **NC** (FreeDO "modified LGPL": commercial use forbidden without the owners' approval; credits required) | no licence file; terms are in the `libopera/*.c` headers |
| neocd | **Neo Geo CD** | neocd_libretro (EmulatorJS fork, not in upstream `cores.json`; see `tools/emulatorstream/cores/extra-cores.json`) | LGPL-3.0 | licence at `LICENSE.md`; bundled code in `deps/` (libchdr, zstd, zlib, LZMA, libogg/libvorbis, minizip) and `src/3rdparty/` (Musashi 68k, Z80, YM2610) not yet checked file by file; our build patch in `tools/emulatorstream/cores/patches/neocd/` |
| px68k | **Sharp X68000** | *libretro/px68k-libretro* (not an EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-2.0, **NC part: `fmgen/`** (cisc's licence: free redistribution as free software only, modifications marked, readme kept unchanged; commercial use needs the author's consent) | licence at `COPYING` + `fmgen/readme.txt`; bundled Munt `midi/mt32emu/` is LGPL-2.1-or-later; our build patch in `tools/emulatorstream/cores/patches/px68k/` |
| hatari | **Atari ST/STE/TT/Falcon** | *libretro/hatari*, branch `main` (not an EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-2.0-or-later; its IPF decoder `src/floppies/ipf_dsk.c` is BSD-3-Clause (from MAME, Olivier Galibert). Hatari has an exception for linking the SPS IPF library; our published build leaves that library out (`HATARI_IPF=1` makes a private build with it that must not be redistributed, see `docs/ipf.md`) | licence at `gpl.txt` + `readme.txt`; our build patch in `tools/emulatorstream/cores/patches/hatari/` |
| atari800 | Atari 800/XL/XE/5200 | *libretro/libretro-atari800*, branch `master` (not an EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-2.0-or-later; built-in AltirraOS / Altirra BASIC / Altirra 5200 OS ROM replacements (Avery Lee) are under an all-permissive licence (copy and modify freely, keep the notice) | licence at `atari800/COPYING`; ROM notices in `atari800/src/roms/altirra*.c` |
| fake08 | PICO-8 carts | fake-08 (EmulatorJS fork, not in upstream `cores.json`; see `tools/emulatorstream/cores/extra-cores.json`) | MIT; bundled z8lua/Lua MIT, zepto8 parts WTFPL-2, tac08 MIT, picolove zlib (list in `LICENSE.MD`). Not related to Lexaloffle; no PICO-8 software or carts shipped | licence at `LICENSE.MD`; our build patch in `tools/emulatorstream/cores/patches/fake08/` |
| vecx | Vectrex | *libretro/libretro-vecx* (not an EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-3.0 | licence at `LICENSE.md`; the Vectrex system ROM is built into the core; no overlay art shipped |
| o2em | Odyssey² / Videopac | *libretro/libretro-o2em* (not an EmulatorJS fork) | Artistic-2.0 | licence at `COPYING`; needs the player's `o2rom.bin` |
| freechaf | Channel F | *libretro/FreeChaF* (not an EmulatorJS fork) | GPL-3.0 | licence at `LICENSE`; needs the player's `sl31253.bin` (or `sl90025.bin`) + `sl31254.bin` |
| pokemini | Pokémon Mini | *libretro/PokeMini* (not an EmulatorJS fork) | GPL-3.0 | licence at `LICENSE`; free BIOS built into the core |
| potator | Watara Supervision | *libretro/potator* (not an EmulatorJS fork) | Unlicense (public domain) | licence at `LICENSE` |
| sameduck | Mega Duck | *LIJI32/SameBoy*, branch `SameDuck` (not an EmulatorJS fork) | MIT | licence at `LICENSE` |
| uzem | Uzebox | *libretro/libretro-uzem* (not an EmulatorJS fork) | MIT (the files the libretro build compiles; the unused `gdbserver.*` are GPL-2.0) | no licence file upstream: `patches/uzem/deps.sh` writes the MIT notice from `avr8.cpp` to `LICENSE` |
| sameboy | Game Boy / Color (second core) | *libretro/SameBoy* (not an EmulatorJS fork) | MIT (Expat); its own free boot ROMs are built into the core | licence at `LICENSE`; our build patch in `tools/emulatorstream/cores/patches/sameboy/` |
| mesen | NES / Famicom Disk System (third core) | *libretro/Mesen* (not an EmulatorJS fork) | GPL-3.0; bundled 7-Zip/LZMA SDK is public domain | licence at `LICENSE`; FDS games need the player's `disksys.rom`; our build patch in `tools/emulatorstream/cores/patches/mesen/` |
| ep128emu | Enterprise 64/128 | *libretro/ep128emu-core* (not an EmulatorJS fork) | GPL-2.0-or-later (+ dotconf, Lua, libsndfile notices in `licenses/`). The Enterprise, CPC and ZX Spectrum ROMs are built into the core as upstream ships them; Amstrad allows redistribution of its CPC/ZX ROMs | licence at `COPYING`; our build patch in `tools/emulatorstream/cores/patches/ep128emu/` |
| theodore | Thomson MO5/MO6/TO7/TO8/TO9 | *Zlika/theodore* (not an EmulatorJS fork) | GPL-3.0. The Thomson system ROMs are built into the core (`src/rom/`) as upstream and libretro ship them; the repository has no separate notice for them | licence at `LICENSE` |
| simcp | SAM Coupé | *libretro/libretro-simcoupe* (not an EmulatorJS fork) | GPL-2.0. The SAM Coupé ROM is built into the core (`SimCoupe/Base/SAMROM.h`, © Dr Andy Wright, distributed with his permission as noted in that file) | licence at `SimCoupe/License.txt`; our build patch in `tools/emulatorstream/cores/patches/simcp/` |
| np2kai | NEC PC-98 | *AZO234/NP2kai* (not an EmulatorJS fork) | MIT, with parts under BSD-style and other notices listed in `LICENSES/`; **NC part: `sound/fmgen/`** (cisc's fmgen licence, as px68k) | licence at `LICENSE` + `LICENSES/` + `sound/fmgen/fmgen_readme*.txt`; the PC-98 BIOS and font are the player's own; our build patch in `tools/emulatorstream/cores/patches/np2kai/` |
| quasi88 | NEC PC-88 | *libretro/quasi88-libretro* (not an EmulatorJS fork) | BSD-3-Clause; **NC parts: `src/fmgen/`** (cisc's fmgen licence) **and `src/snddrv/`** (classic MAME licence: no sale or commercial use) | licence at `LICENSE` + `src/fmgen/readme.txt` + `src/snddrv/license.txt`; the PC-88 ROMs are the player's own |
| xmil | Sharp X1 / X1 turbo | *libretro/xmil-libretro* (not an EmulatorJS fork) | BSD-3-Clause (X millennium by yui, own OPM/PSG sound code) | licence at `LICENSE`; the X1 IPL ROMs are the player's own (the core has a small built-in IPL) |
| same_cdi | **CD-i** | same_cdi | GPL-2.0-or-later (MAME-based; BSD-3 parts) | |
| ppsspp | **PSP** | ppsspp | GPL-2.0-or-later (+ BSD PSPSDK parts) | |
| puae | Amiga, **CD32**, **CDTV** | libretro-uae | GPL-2.0 | **built + patched** (see below) |
| fbneo | Arcade | FBNeo | **NC** (FBNeo licence) | |
| fbalpha2012_cps1, fbalpha2012_cps2 | Arcade CPS1/CPS2 | fbalpha2012_cps1/2 | **NC** (FB Alpha licence: no monetary profit, changes must be published) | licence at `src/license.txt` |
| mame2003, mame2003_plus | Arcade | mame2003(-plus)-libretro | **NC** (classic MAME licence) | |
| gearcoleco | ColecoVision | Gearcoleco | GPL-3.0 | |
| freeintv | Intellivision | FreeIntv | GPL-2.0-or-later | |
| 81 | ZX81 | 81-libretro | GPL-3.0 | |
| fuse | ZX Spectrum | fuse-libretro | GPL-3.0 | |
| cap32 | Amstrad CPC | libretro-cap32 | GPL-2.0 | licence at `cap32/COPYING.txt` |
| crocods | Amstrad CPC | libretro-crocods | MIT | |
| bluemsx | MSX | blueMSX-libretro | blueMSX licence (BSD-style, some files GPL/freeware) | |
| prboom | Doom engine (Doom, Heretic, Hexen, Chex, HacX) | *libretro/libretro-prboom*, pinned commit (not the EmulatorJS fork; see `tools/emulatorstream/cores/extra-cores.json`) | GPL-2.0-or-later; its SC-55 emulation `src/sc55.c` is from Nuked-SC55 (GPL-2.0-or-later); bundled FluidLite `deps/fluidlite/` is LGPL-2.1; archive readers are libretro-common (MIT) | licence at `COPYING`; `prboom.wad` (its own data, GPL) is built into the core; no game WADs shipped, SC-55 ROMs are the player's own |
| uzdoom | Doom engine (Doom, Heretic, Hexen, Strife, Chex, add-ons incl. pk3/ZScript/UDMF) | *UZDoom/UZDoom*, release tag 5.0.5 (`ae1f588`), plus our own libretro platform layer (`patches/uzdoom/0001-libretro-platform-layer.patch`) | GPL-3.0-or-later; in-tree libraries keep their own licences (`docs/licenses/` upstream: ZMusic, bzip2, LZMA SDK, miniz, libwebp, asmjit, gdtoa…); audio decoders linked in statically, built from their release tarballs (sha256-checked): libsndfile 1.2.2 (LGPL-2.1-or-later), mpg123 1.32.10 (LGPL-2.1), libogg 1.3.5, libvorbis 1.3.7, FLAC 1.4.3 and Opus 1.5.2 (BSD-3-Clause) | `uzdoom-assets.zip` = `uzdoom.pk3`, `lights.pk3`, the free part of `game_support.pk3` (built with `BUILD_NONFREE=OFF`) and `soundfonts/TimGM6mb.sf2` (General MIDI sound font, © 2004 Tim Brechbill / 2010 David Bolton, **GPL-2.0**, from Debian's `timgm6mb-soundfont` 1.3-5, sha256-checked at build; its licence text ships next to it as `TimGM6mb-GPL-2.txt`). **Not shipped:** `soundfont/uzdoom.sf2` (Roland SC-55 preset set, no clear licence) and `fm_banks/` (some banks are taken from Sega programs with no stated licence); OPL music uses the IWAD's GENMIDI, libADL uses libADLMIDI's built-in banks, libOPN uses `xg.wopn` inside `uzdoom.pk3` (Wohlstand, MIT), FluidSynth uses TimGM6mb unless the player adds their own `.sf2`. No game data shipped |
| dosbox_pure | DOS | dosbox-pure | GPL-2.0 | |
| azahar | 3DS | azahar | GPL-2.0 | |

**NC (non-commercial) cores:** snes9x, genesis_plus_gx(+_wide), picodrive, fbneo, fbalpha2012_cps1/2, mame2003(+_plus),
opera, px68k (its fmgen sound code). Three of them are CD cores: genesis_plus_gx and picodrive (Mega CD) and opera (3DO). No other core in the
pack runs Mega CD, 3DO or X68000, so hosting those systems is non-commercial only.

### Our patches to third-party code
Kept in `tools/emulatorstream/cores/patches/` (same licence as the code they patch):
- `puae/0001-emscripten-pthreads-sleep.patch`: CD32/CDTV work on threaded web builds (no ASYNCIFY needed).
- `puae/0002-chd-open-error-log.patch`: checks and logs `chd_open` errors instead of reading garbage.
- `RetroArch/0001-core-lists.patch`: RetroArch core lists. CD cores with their own libchdr (with FLAC for CD audio)
  are built without RetroArch's CHD code (`noCHD`); YabaSanshiro gets GLES3 + threads.
- `yabasanshiro/0001-emscripten-gles3-pthreads.patch`: WebGL2 + pthreads build of YabaSanshiro.
- `opera/0001-emscripten-static-chd.patch`: opera builds its own CHD stream code on the web build and uses a
  zstd-capable libchdr. `opera/deps.sh` copies that libchdr (BSD-3-Clause) and zstd (BSD-3-Clause / GPL-2.0 dual)
  from EmulatorJS/beetle-pce-libretro at a pinned commit, the same copies the mednafen_pce core already builds.
- `neocd/0001-emscripten-pthreads.patch`: compiles neocd with `-pthread` for the threaded web variants.
- `px68k/0001-emscripten-target.patch`: adds an emscripten target (static `.bc`, `-pthread` on threaded variants) to
  `Makefile.libretro`.
- `hatari/0001-emscripten-cmake-wrapper.patch`: adds `Makefile.emulatorjs`, which builds the static libretro core with
  CMake (no capsimage, no zlib), `-pthread` on threaded variants, and renames `File_Read`/`File_Close` so they don't
  clash with RetroArch's 7-Zip code.
- `mednafen_psx_hw/0001-emscripten-cd-access-option.patch`: the web build uses the desktop CD access default
  (synchronous reads) and honours the CD Access Method option, so discs stream instead of being pre-cached whole.
- `prboom/0002-modern-controls.patch`: modern twin-stick pad device (default), keyboard read alongside the pad.
- `uzdoom/0001-libretro-platform-layer.patch`: our libretro platform layer for UZDoom (`src/common/platform/libretro/`:
  video on the frontend's GL/GLES framebuffer, RetroPad/keyboard/mouse input, a software sound mixer, core options)
  and the engine changes it needs (one main-loop iteration per frame, virtual clock, stepped screen wipes, WebGL 2
  fixes in the GLES backend, GL state reset each frame, colours passed to varargs as plain integers for wasm32,
  wasm build). `uzdoom/deps.sh` builds the native tools, cross-builds the static audio decoders and packs the
  assets zip.
  Never sent upstream (UZDoom does not take AI-assisted code).
- `RetroArch/0006-core-shutdown-hook.patch`: tells the page when a core quits, so the player can leave the game.
- `RetroArch/0007-uzdoom-link.patch`: link settings for UZDoom (threads, WebGL 2, larger stack and heap, wasm exceptions).

## BIOS files
Only free, open-source BIOS replacements are shipped (in `data/bios/`, details + hashes in `data/bios/README.md`).
They are separate programs run inside the emulated machine, used only when no real BIOS is given. Commercial BIOS
files are never shipped; users supply their own.

| File | Component | Licence | Source | sha256 |
|---|---|---|---|---|
| `data/bios/emutos/etos1024k.img` | EmuTOS 1.4 (official release binary, unmodified) | GPL-2.0-or-later (`data/bios/emutos/COPYING`) | https://downloads.sourceforge.net/project/emutos/emutos/1.4/emutos-src-1.4.tar.gz (sha256 `98977ab2…49702`) | `154803e3…8939d5` |
| `bluemsx-*.data` → `Machines/MSX*/ - C-BIOS/*.rom` | C-BIOS 0.29a ROMs (official release binaries, unmodified), packed into the bluemsx core by `tools/emulatorstream/cores/patches/bluemsx/deps.sh` | BSD-2-Clause (`cbios.txt` next to the ROMs) | https://downloads.sourceforge.net/project/cbios/cbios/0.29/cbios-0.29a.zip (source included, sha256 `c585a2f4…baed73`) | main_msx1 `921d35ed…40cd9c`, logo_msx1 `8ad88a46…9932b3`, main_msx2 `8767fca1…85766b`, logo_msx2 `a6ecf0be…f03ef4`, sub `95db2581…c3c0f1`, main_msx2+ `f65adce7…b440e3`, logo_msx2+ `cc89b76c…a1ab87b`, music `8b4adaea…d4bc4` |

The bluemsx core archive also carries blueMSX's machine `config.ini` files and `Databases/*.xml` (blueMSX licence).
Upstream's `Machines` folder also holds commercial MSX/SVI/Coleco/Sega BIOS dumps; `deps.sh` deletes those before
the core is packed, so our bluemsx build ships none of them.
