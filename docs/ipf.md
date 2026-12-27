# IPF disk images (Atari ST)

IPF is the Software Preservation Society's (SPS) disk format. It stores a floppy at the flux level, copy protection
included. Many Atari ST collections are IPF only.

**The standard Hatari core plays IPF images.** Serve them like any other floppy image, plain or zipped (the player
unzips them in the browser). A zip with several disks boots from its first disk.

## How the standard core reads IPF

libretro's Hatari has its own IPF decoder, `src/floppies/ipf_dsk.c` (BSD-3-Clause, from MAME, by Olivier
Galibert). It turns each IPF track into flux transitions and feeds them to Hatari's WD1772 floppy controller
emulation, the same path Hatari uses for SCP and KryoFlux stream images. It doesn't need the SPS Decoder Library, so
the core stays GPL and can be published.

Tested: Another World, Carrier Command and Starglider 2 (a dual-format Amiga + ST disk) boot from their IPF zips.

## Limits

- **No writing.** IPF images are read-only: a game that writes to its own disk (saves, high scores) loses those
  writes when it is reset or closed. Save states work. For games that save to a separate disk, use a blank ST or
  MSA image as that disk.
- The built-in decoder is newer than the SPS library and may not handle every IPF. If a game doesn't boot, try one
  of the two fallbacks below.

## Fallback 1: convert to STX

STX (Pasti) keeps most copy protection, and Hatari reads it natively. The open-source
[HxC Floppy Emulator](https://github.com/jfdelnero/HxCFloppyEmulator) toolkit (GPL) converts IPF to STX with its own
IPF decoder:

```bash
git clone --depth 1 https://github.com/jfdelnero/HxCFloppyEmulator.git
cd HxCFloppyEmulator/build && make HxCFloppyEmulator_cmdline
LD_LIBRARY_PATH=. ./hxcfe -finput:"Game (Disk A).ipf" -conv:ATARIST_STX -foutput:"Game (Disk A).stx"
```

Windows builds of the HxC software are on its [download page](https://hxc2001.com/download/floppy_drive_emulator/);
its GUI does the same (load the IPF, export as "Atari ST STX"). In our test 9 of 10 converted protected games
booted. MSA and ST images lose the copy protection, so protected originals don't boot from them.

## Fallback 2: build Hatari with the SPS Decoder Library (private use only)

Hatari can also use the SPS Decoder Library (capsimage), which includes SPS's own floppy controller emulation.

**Why it isn't in the standard build:** the library's licence is non-commercial (no selling, no bundling with a
commercial product), modified copies must come with their full source, and its licence must go with every copy.
Hatari's licence allows linking with it, but an EmulatorStream.js core is one wasm file with RetroArch (GPLv3) in it
too, and RetroArch has no such exception. A core with both can't be distributed under the GPL, so we don't publish
one. Building it for your own server is fine: the GPL only sets conditions for distributing a program. **Do not
publish or pass on a core built this way**, including on a public website.

You need a build host set up as in [`tools/emulatorstream/cores/README.md`](../tools/emulatorstream/cores/README.md)
(Debian amd64, `ct-setup.sh`):

```bash
# on the build host
HATARI_IPF=1 WORK=/work bash tools/emulatorstream/cores/build-cores.sh hatari
```

```powershell
# or from Windows, in one command
.\tools\emulatorstream\cores\build-remote.ps1 -Ssh root@buildhost -HatariIpf hatari
```

The switch makes `patches/hatari/deps.sh` download the library from [rsn8887/capsimg](https://github.com/rsn8887/capsimg)
at a fixed commit (the one libretro's Hatari uses). Hatari then compiles it in (`ENABLE_STATIC_CAPSIMAGE=ON`) instead
of its own decoder. The core's `license.txt` holds Hatari's GPL, a "do not redistribute" notice and the SPS licence,
and `build-summary.tsv` marks the build `IPF-private`. The output replaces the standard `hatari-*.data` files in
`data/cores/`. To go back, build hatari again without the switch. If you publish EmulatorStream.js anywhere, publish
the standard core.
