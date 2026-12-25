#!/bin/bash
# build.sh packs system/bluemsx (Machines + Databases) into the core. Upstream's Machines folder holds
# commercial BIOS dumps, so keep only every machine's config.ini (text, no ROM) and the free C-BIOS
# machines, with their ROMs replaced by the official C-BIOS 0.29a release (pinned). Real BIOS files are
# supplied by the player/host at runtime (see data/src/bios.js).
# Usage: deps.sh <bluemsx source dir>   (WORK = build work dir, for the download cache)
set -eu
SRC="$1"
M="$SRC/system/bluemsx/Machines"
URL="https://downloads.sourceforge.net/project/cbios/cbios/0.29/cbios-0.29a.zip"
SHA256="c585a2f4a10b397e460a95043d59ac79cf4442fbb45a6e14a1e27ef9febaed73"
CACHE="${WORK:-/work}/deps-cache/cbios-0.29a"
[ -d "$M" ] || { echo "deps: $M missing"; exit 1; }
if [ ! -f "$CACHE/.done" ]; then
  rm -rf "$CACHE" && mkdir -p "$CACHE"
  curl -fsSL -o "$CACHE/cbios.zip" "$URL"
  echo "$SHA256  $CACHE/cbios.zip" | sha256sum -c -
  (cd "$CACHE" && unzip -q cbios.zip)
  touch "$CACHE/.done"
fi
C="$CACHE/cbios-0.29a"
find "$M" -type f ! -name config.ini -delete
cp "$C/roms/cbios_main_msx1.rom" "$C/roms/cbios_logo_msx1.rom" "$M/MSX - C-BIOS/"
cp "$C/roms/cbios_main_msx2.rom" "$C/roms/cbios_logo_msx2.rom" "$C/roms/cbios_sub.rom" "$M/MSX2 - C-BIOS/"
cp "$C/roms/cbios_main_msx2+.rom" "$C/roms/cbios_logo_msx2+.rom" "$C/roms/cbios_sub.rom" "$C/roms/cbios_music.rom" "$M/MSX2+ - C-BIOS/"
for d in "MSX - C-BIOS" "MSX2 - C-BIOS" "MSX2+ - C-BIOS"; do cp "$C/doc/cbios.txt" "$M/$d/"; done
echo "deps: Machines pruned to config.ini + C-BIOS 0.29a ($(find "$M" -type f ! -name config.ini | wc -l) ROM/text files)"
