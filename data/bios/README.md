# Free BIOS files

Free, open-source BIOS replacements shipped with EmulatorStream.js. A core uses one of these only when the host or
player gives no real BIOS for it (see `docs/bios.md`). Hosts can turn this off with `EJS_freeBios = false`.

| File | Used by | What it is | Licence | Source |
|---|---|---|---|---|
| `emutos/etos1024k.img` | hatari (Atari ST/STE/TT/Falcon) | EmuTOS 1.4, 1024 KiB image (all languages, all machines) | GPL-2.0-or-later (`emutos/COPYING`) | [emutos-src-1.4.tar.gz](https://downloads.sourceforge.net/project/emutos/emutos/1.4/emutos-src-1.4.tar.gz) |

Pinned hashes (checked again in the browser before use, md5 in `data/src/bios.js` `FREE`):

| File | Size | md5 | sha256 |
|---|---|---|---|
| `emutos/etos1024k.img` | 1048576 | `f187a26efd62d040b93e468a21b67b61` | `154803e3ff4851f3dc358b91b16d6b6110d187a81d8132ecb665af49878939d5` |
| emutos-src-1.4.tar.gz | 1299705 | `5b1850d2099525ec9e8831d7611b6118` | `98977ab2593d9ab81d6fcf9629f6781369912e3fe05c224a35147d5665749702` |

The EmuTOS image is the unmodified official release binary from `emutos-1024k-1.4.zip`
(https://emutos.sourceforge.io).
