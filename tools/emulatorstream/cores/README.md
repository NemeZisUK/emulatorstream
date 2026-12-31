# Building the cores

EmulatorStream.js builds its libretro cores from source with the upstream
[EmulatorJS/build](https://github.com/EmulatorJS/build) scripts (emsdk 3.1.74), plus our own patches. The cores
are not committed: they go in `data/cores/` (gitignored). Don't use `npm ci` without `--omit=optional`, it pulls
upstream's prebuilt `@emulatorjs/cores`.

| File | What it does |
|---|---|
| `ct-setup.sh` | One-time setup of a Debian 12/13 amd64 build host or container (apt deps, emsdk, EmulatorJS/build clone). |
| `build-cores.sh` | Builds cores one at a time (`bash build-cores.sh puae pcsx_rearmed`, or `all`). Applies `patches/` first. |
| `build-remote.ps1` | One command from Windows: copy scripts + patches to the build host, build, copy back, install. |
| `install-cores.mjs` | Copies built cores (variants + `reports/<core>.json` + optional `<core>-assets.zip`) into `data/cores/`, checked against `SHA256SUMS`. |
| `core-licenses.sh` / `.tsv` | Licence scan of every core in `cores.json` (input for `THIRD_PARTY.md`). |
| `patches/<core>/` | Patches for a core's source tree. |
| `patches/RetroArch/` | Patches for the RetroArch frontend that is linked into every core. |

## One command (Windows)

```powershell
# build host reached over ssh:
.\tools\emulatorstream\cores\build-remote.ps1 -Ssh root@buildhost mednafen_psx_hw
# build host is a Proxmox container (ssh to the node, then pct push/exec/pull):
.\tools\emulatorstream\cores\build-remote.ps1 -Ssh pve -Pct 128 puae
# no build, just fetch what's already built and install it:
.\tools\emulatorstream\cores\build-remote.ps1 -Ssh pve -Pct 128 -FetchOnly puae
```

Logs stay on the build host: `/work/build-<core>.log` (patch + build output) and `/work/build-summary.tsv`.
The per-variant compiler flags are in `/work/build/output/logs/<core>-emake.log` (appended to, read the end).

## On the build host directly

```bash
bash ct-setup.sh                       # once
WORK=/work bash build-cores.sh puae     # output: /work/build/output/
```

**IPF (Atari ST):** the standard hatari build reads IPF with Hatari's own decoder. `HATARI_IPF=1 bash
build-cores.sh hatari` (or `build-remote.ps1 -HatariIpf hatari`) swaps in the SPS library instead, as a fallback for
private use only (its licence is non-commercial and not GPL). Never publish that core. Details:
[`docs/ipf.md`](../../../docs/ipf.md).

## Patches

Every build resets the core's tree and RetroArch's tree, then applies the patches, so they never stack.
`build.sh` then runs `git pull`; if upstream changed a patched file the pull fails (see the log) and the patch
needs refreshing.

| Patch | Why |
|---|---|
| `puae/0001-emscripten-pthreads-sleep.patch` | On threaded builds, puae's sleep uses `usleep` instead of `emscripten_sleep` (which needs ASYNCIFY). Fixes CD32/CDTV, whose CD code sleeps while it waits for its CD thread. |
| `puae/0002-chd-open-error-log.patch` | Checks the `chd_open` result (upstream ignored it and read a garbage header) and logs the error. |
| `opera/0001-emscripten-static-chd.patch` + `opera/deps.sh` | opera compiles its own `intfstream`/`chd_stream` (renamed `*_core`) and a zstd-capable libchdr copied from beetle-pce by `deps.sh`, so zstd (`cdzs`) 3DO CHDs open. |
| `yabasanshiro/0001-emscripten-gles3-pthreads.patch` | GLES3/WebGL2 + pthreads build, `glMapBufferRange` shim, SCSP audio through a ring buffer. |
| `ppsspp/0001-emscripten-chd.patch` | Builds libchdr and `CHDFileBlockDevice` on emscripten (the fork left both out), with `-U_M_IX86` for libchdr because PPSSPP's wasm flags define it. |
| `dosbox_pure/0001-zip-seek-index.patch` | Reads the `<zip>.esidx` seek index sidecar, so big Deflate members (CD images in zips) restart inflating near the wanted offset. |
| `dosbox_pure/0002-wasm-exceptions.patch` + `RetroArch/0002-dosbox-pure-wasm-exceptions.patch` | DOSBox raises guest page faults as C++ exceptions (DOS extenders with paging, e.g. DOS/4GW games); without exception catching the emulation thread aborts on the first one. dosbox_pure and its RetroArch link use native wasm exceptions (`-fwasm-exceptions`, no runtime cost), and since Binaryen's Asyncify can't handle them the core is built without ASYNCIFY (`ASYNC=0`; it is threaded, `retro_sleep` busy-waits). Needs a browser with wasm exception handling (Chrome/Edge 95+, Firefox 100+, Safari 15.2+). |
| `hatari/0001-emscripten-cmake-wrapper.patch` | libretro/hatari `main` only builds with CMake. `Makefile.emulatorjs` runs the CMake static build for each variant (`LIBRETRO_STATIC`, no capsimage, no zlib, `-pthread` when threaded) and copies the archive to `hatari_libretro_emscripten.bc`. `File_Read`/`File_Close` are renamed with `-D` because RetroArch's 7-Zip code defines them too. With `HATARI_IPF=1` it also builds in the SPS IPF library (fetched by `hatari/deps.sh`). |
| `atari800/0001-emscripten-own-memstream-names.patch` | The core bundles a newer libretro-common `memory_stream.c` (`memstream_open(data, size, writing)`) than the one RetroArch links into the same wasm (`memstream_open(writing)` + `memstream_set_buffer`). Only one copy survives the static link, so the core's save-state code called the wrong one and trapped ("unreachable"): save states and rewind crashed, and with rewind on (RomM's default) the game never started. The emscripten build renames the core's memstream functions with `-D`. |
| `fake08/0001-emscripten-build.patch` | Emscripten target only: links with plain `-shared` (`wasm-ld` rejects `--version-script`/`--no-undefined`); builds Lua with `LUA_USE_LONGJMP`, because Lua is compiled as C++ and its errors would otherwise be C++ throws the core can't catch (the first frame died); and sets `_NEED_FULL_PATH_`, because fake-08 parses the cart a frame after `retro_load_game`, when the frontend's content buffer is already gone ("unknown cart file format"). |
| `hatari/deps.sh` | Only with `HATARI_IPF=1`: fetches capsimg at a pinned commit and writes `license-ipf.txt` (GPL + "do not redistribute" + SPS licence) for the core package. |
| `pokemini/0001-emscripten-own-memstream-names.patch` | Same clash as atari800: PokeMini's save-state code calls the newer `memstream_open(data, size, writing)`, but its static build leaves out libretro-common, so it linked RetroArch's older `memory_stream.c` and trapped ("unreachable"). With rewind on (RomM's default) games never started. The emscripten build compiles the core's own `memory_stream.c` and renames its functions with `-D`. |
| `vecx/0001-state-size-matches-serialize.patch` | `vecx_statesz()` reported fewer bytes than `vecx_serialize` writes (1319 vs 1331 on wasm32), so every save state and rewind snapshot wrote past the frontend's buffer; the corrupted heap crashed the core a few frames after loading a state ("memory access out of bounds"). The size now counts exactly what is written (found with AddressSanitizer in an emscripten build). |
| `sameduck/0001-emscripten-static-build.patch` | Emscripten target only: builds a static archive with `emar` (`wasm-ld` rejects `--no-undefined`, and the Makefile's `AR := ar` can't index wasm objects) and leaves it in `libretro/`, where `build.sh` looks for the `.bc`, instead of `build/bin/`. |
| `uzem/deps.sh` | libretro-uzem has no licence file; writes the MIT notice from `avr8.cpp` to `LICENSE` so the core package carries it. |
| `sameboy/0001-emscripten-static-build.patch` | Emscripten target only: builds a static archive with `emar` (`wasm-ld` rejects `--no-undefined`), like sameduck. |
| `mesen/0001-emscripten-own-7z-names.patch` | Mesen bundles its own 7-Zip/LZMA SDK, and RetroArch links another copy into the same wasm, so the link failed on duplicate symbols. The emscripten build renames every global of Mesen's copy (`-D<name>=mesen_<name>`, list taken with `llvm-nm --defined-only -g` from its SevenZip objects). |
| `ep128emu/0001-audio-buffer-size.patch` | The audio buffers held 1000 seconds of stereo samples (176 MB static, plus the same again in the core object), more than the wasm's initial memory. They now hold 10 seconds, and a frame's sample request is capped to that. `extra-cores.json` also passes `TARGET_NAME=ep128emu`, because the Makefile names the core `ep128emu_core`. |
| `ep128emu/0002-wasm-little-endian.patch` | `z80/z80.hpp` picks the little-endian register layout only for x86, Windows and little-endian ARM, so wasm got the big-endian one: every Z80 register pair had its bytes swapped and the machine crashed into an `RST 38` loop within a second of boot. wasm is always little-endian. |
| `ep128emu/0003-emscripten-no-threads.patch` | The core runs the emulation and its display on two threads that hand each frame over with timed waits. Browser builds (`EP128EMU_NO_THREADS`, set for emscripten) create no threads: `retro_run` runs the emulation's 2 ms time slices itself and the display drains its line queue on the same thread. Natively the threaded and the single-thread builds give identical frames. All four variants are built, so no COOP/COEP is needed. |
| `np2kai/0001-emscripten-build.patch` | The Makefile stops when `git describe` finds no tag (our clone is shallow), and `make clean` gets no make arguments, so it falls back to the rev.22 tag instead; adds `-pthread` for the threaded builds and the YMZ280B sound files (`sound/ymzadpcm{c,g}.c`) that `Makefile.common` leaves out. |
| `simcp/0001-emscripten-target.patch` | The Makefile has no emscripten target: adds one (static archive, zlib port headers, no `-s` strip flag, old-code warnings off), C prototypes for the functions the frontend calls in the C++ emulator (wasm traps on a call through an implicit declaration, and `UnInitOSGLU` was declared `int` but defined `void`), and inserts the loaded disk into drive 1 on the first frame with SimCoupe's own startup auto-load (the libretro glue stored the path but never used it). |
| `dosbox_pure/emsdk` | Builds dosbox_pure with emsdk 5.0.7 (see below). |
| `bsnes/0001-libco-emscripten-derive.patch` | bsnes's emscripten libco backend had no `co_derive`/`co_serializable` (link warnings), so the core aborted with "missing function: co_serializable" as soon as anything asked for its state size (RomM does at start). Adds both: `co_derive` rebuilds a fiber in place (bsnes keeps its handles), `co_serializable` returns 0, and fibers keep their stacks so `co_delete` frees them. Save states still can't work from the page (bsnes switches threads while serializing), so the player lists bsnes in `noStateCores` (consts.js). |
| `81/0001-keyboard-any-port.patch` | The ZX81 core read keys only on a port set to its "Sinclair Keyboard" device (port 2), which RetroArch leaves as a joypad, so typing did nothing. It now reads the keyboard device directly. Keeps CRLF (upstream file is CRLF; `patches/81/.gitattributes`). |
| `uzdoom/0001-libretro-platform-layer.patch` | Our own libretro platform layer for UZDoom 5.0.5 (generated from `uzdoom-port/` by `regen.ps1`): stackless main loop (one frame per `retro_run`), video on the frontend's GL/GLES FBO, input, software sound renderer, core options. For the browser build: the engine archive is partially linked into one object (static registrations of native functions, CVARs and CCMDs would otherwise be dropped by the static link) and ZMusic's miniz copy is removed; the VPX movie player is compiled out; the GLES backend runs on WebGL 2 (packed depth/stencil, RGBA uploads, `#version 300 es` shaders, integer vertex attributes). |
| `uzdoom/deps.sh` | Builds re2c and lemon natively (the Emscripten cross build imports them) and packs `uzdoom-assets.zip`: uzdoom.pk3, game_support.pk3 and lights.pk3, built with `BUILD_NONFREE=OFF` (nothing derived from the commercial games). `extra-cores.json` also sets `FORCE_NO_LTO=ON`: with LTO the wasm exception catch clauses were lost. |
| `RetroArch/0007-uzdoom-link.patch` | uzdoom: threads + WebGL 2 + large heap, 16 MB stack, no RetroArch 7-Zip (clashes with UZDoom's LZMA SDK), native wasm exceptions without Asyncify. |
| `RetroArch/0001-core-lists.patch` | `noCHD` additions (puae, mednafen_psx_hw, picodrive, mednafen_pce, mednafen_pcfx, yabause, yabasanshiro, opera, ppsspp) and yabasanshiro's thread/GLES3/heap lists in `emulatorjs/build-emulatorjs.sh`. |

**`extra-cores.json`:** entries are added to upstream's `cores.json`. An entry with `"override": true` is instead
deep-merged into the upstream entry of the same name, e.g. `{ "name": "81", "override": true, "options": {
"useKeyboard": true } }` turns on Direct Keyboard Input by default for the ZX81.

`build-cores.sh` also rewrites `zip -r <out> *` in `cores.json` build commands to `zip -r <out> .`, because
`build.sh` glob-expands the `*` too early (ppsspp's assets zip came out empty). It marks a build failed when the
log has a `make: ***` line, since `build.sh` returns success for a failed custom build command. Cores with an extra
`<core>-assets.zip` (ppsspp) get it fetched and installed too.

**Per-core emsdk:** cores build with the emsdk in `$WORK/emsdk` (the version upstream's `build_env.sh` pins,
3.1.74). A file `patches/<core>/emsdk` holding a version (e.g. `5.0.7`) makes that core build with that emsdk
instead; it is installed into `$WORK/emsdk-<version>` on first use. dosbox_pure needs this: built with 3.1.74, its
emulation thread deadlocks with the main thread when a DOS extender starts (Red Alert's DOS/4GW); upstream's own
CI builds use a newer emsdk.

**`noCHD` rule:** RetroArch is built with its own libchdr unless the core is on `noCHD`. That copy has no FLAC,
and it wins the static link over the core's own libchdr, so CHDs with CD audio (`cdfl`) fail with
"unsupported format". **Every core that ships its own libchdr must be on `noCHD`.**
