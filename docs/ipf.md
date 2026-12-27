# IPF disk images (Atari ST)

IPF is the Software Preservation Society's (SPS) disk format. It stores a floppy at the flux level, copy protection
included. Many Atari ST collections are IPF only.

Reading IPF needs the **SPS Decoder Library** (also called capsimage or CAPSImg). EmulatorStream.js does **not**
include it in the cores it ships, so the standard Hatari core shows "IPF disk images are not supported".

You have two ways to play IPF games:

1. **Convert them to STX**, which the standard core reads. Works for most games. Nothing to rebuild.
2. **Build your own Hatari core with the IPF library.** It plays the IPF files directly. For your own use only.

## Why it isn't in the standard build

The SPS Decoder Library has its own licence, not the GPL:

- non-commercial use only (no selling it and no bundling it with a commercial product, even for free),
- modified copies must come with their full source code,
- its copyright notice and licence must go with every copy.

Hatari's licence has an exception that allows linking with the library. But an EmulatorStream.js core is one wasm
file with **RetroArch** (GPLv3) in it too, and RetroArch has no such exception. A core containing both can't be
distributed under the GPL, so we don't publish one.

Building it yourself and using it on your own server is fine: the GPL only sets conditions for distributing a
program, not for using it. **Do not publish or pass on a core built this way**, and that includes putting it on a
public website.

## Option 1: convert IPF to STX

STX (Pasti) keeps most copy protection, and Hatari reads it natively. MSA and ST images lose the protection, so
protected originals don't boot from them.

The converter is the open-source [HxC Floppy Emulator](https://github.com/jfdelnero/HxCFloppyEmulator) toolkit
(GPL). Its `hxcfe` command-line tool has its own IPF decoder, so it doesn't need the SPS library.

```bash
git clone --depth 1 https://github.com/jfdelnero/HxCFloppyEmulator.git
cd HxCFloppyEmulator/build && make HxCFloppyEmulator_cmdline
LD_LIBRARY_PATH=. ./hxcfe -finput:"Game (Disk A).ipf" -conv:ATARIST_STX -foutput:"Game (Disk A).stx"
```

Windows builds of the HxC software are on its [download page](https://hxc2001.com/download/floppy_drive_emulator/).
Its GUI does the same conversion (load the IPF, then export it as "Atari ST STX").

In our test, 9 of 10 converted protected games booted. The one failure was a dual-format disk (one that boots on
both Amiga and ST). For games that fail as STX, use option 2.

## Option 2: build a Hatari core with IPF support

You need a build host set up as in [`tools/emulatorstream/cores/README.md`](../tools/emulatorstream/cores/README.md)
(Debian amd64, `ct-setup.sh`). Then build hatari with `HATARI_IPF=1`:

```bash
# on the build host
HATARI_IPF=1 WORK=/work bash tools/emulatorstream/cores/build-cores.sh hatari
```

```powershell
# or from Windows, in one command
.\tools\emulatorstream\cores\build-remote.ps1 -Ssh root@buildhost -HatariIpf hatari
```

The switch does this:

- `patches/hatari/deps.sh` downloads the library source from [rsn8887/capsimg](https://github.com/rsn8887/capsimg)
  at a fixed commit (the same one libretro's Hatari uses);
- Hatari's CMake build compiles it in (`ENABLE_STATIC_CAPSIMAGE=ON`), and `Makefile.emulatorjs` adds it to the core;
- the core's `core.json` lists `ipf`, which is what the player checks before it lets an IPF file through;
- the core's `license.txt` holds Hatari's GPL, a notice that this build must not be redistributed, and the SPS licence;
- `build-summary.tsv` marks the build `IPF-private`.

The output replaces the standard `hatari-*.data` files in `data/cores/`. To go back to the standard core, build
hatari again without the switch.

Use the IPF core only on your own server. If you also publish EmulatorStream.js (for example as a static site or a
release), build and publish the standard core.

### Check that it worked

- Open an `.ipf` game. With the standard core the player stops with "IPF disk images are not supported"; with the IPF
  core the game boots.
- From the browser console, after a game has started: `EJS_emulator.extensions.includes("ipf")` is `true`.

## Multi-disk games and zips

IPF files can be served plain or zipped (the player unzips them in the browser). A zip with several disks boots
from its first disk. IPF images are read-only in Hatari, so games that write to their disk (saves, high scores)
need an ST or MSA save disk.
