# rahash

RetroAchievements game hashes for the manifest tool (`manifest.mjs --ra-hash`), including CHD discs. The cores can't
hash CHDs themselves: RetroArch's CHD reader is left out of every CD core build (`noCHD`, see `../cores/`).

- `rahash.c`: CLI around rcheevos' rhash (`rc_hash_generate`) with a CD/DVD track reader for CHD (libchdr). Other
  files (cue/bin, iso, carts) use rcheevos' own readers. The CHD reader gives the same sector numbers as rcheevos' cue
  reader, so a CHD and its `chdman extractcd` bin/cue give the same hash.
- `rahash.cjs`: the built tool (Node, one file, wasm inside, reads files directly). Committed, so servers need no
  compiler. `node rahash.cjs <console id> <file>` prints the hash; exit 1 = no hash for this image.
  `node rahash.cjs --tracks <file.chd>` lists the tracks.
- Build: `.\build-remote.ps1 -Ssh pve -Pct 128` (runs `build-rahash.sh` on the core build host and installs
  `rahash.cjs` after a sha256 check). `build-rahash.sh <out> --native` makes a native binary for testing.

Sources: rcheevos from the RetroArch tree the cores are built with (same hashing as the client, MIT), libchdr + zstd +
LZMA + zlib from beetle-pce-libretro @ `a178f2f` (BSD-3 / BSD / public domain / zlib).

Console ids: `manifest.mjs` maps system names (`RA_CONSOLES`); PC Engine discs use 76. rcheevos 12.1 has no hash for
CD-i or Amiga CDTV/CD32 discs.
