#!/bin/bash
# UZDoom: native build of the code generators (re2c, lemon) that the Emscripten cross build imports
# (-DIMPORT_EXECUTABLES in extra-cores.json), plus the engine pk3s packed as uzdoom-assets.zip. BUILD_NONFREE=OFF:
# no content derived from the commercial games (brightmaps, widescreen graphics, game_support's nonfree folder).
# Usage: deps.sh <uzdoom src dir>   (run by build-cores.sh after the patches; WORK = build work dir)
set -e
src="$1"
out="${WORK:-/work}/build/output"
nat="$src/build-native-tools"
# emsdk_env is sourced by the caller: build these with the host compiler
CC=gcc CXX=g++ cmake -S "$src" -B "$nat" -DCMAKE_BUILD_TYPE=Release -DENABLE_LIBRETRO=ON -DBUILD_NONFREE=OFF \
  -DCMAKE_C_COMPILER=gcc -DCMAKE_CXX_COMPILER=g++ > "$src/native-tools-cmake.log" 2>&1 \
  || { tail -30 "$src/native-tools-cmake.log"; exit 1; }
make -C "$nat" -j"$(nproc)" re2c lemon uzdoom_pk3 game_support_pk3 lights_pk3 > "$src/native-tools-build.log" 2>&1 \
  || { tail -30 "$src/native-tools-build.log"; exit 1; }
[ -f "$nat/ImportExecutables.cmake" ] || { echo "no ImportExecutables.cmake"; exit 1; }
# game_support.pk3 holds iwadinfo.txt: the engine can't identify any IWAD without it
mkdir -p "$out"
# Default FluidSynth sound font: TimGM6mb (GPL-2, Tim Brechbill), from Debian's package, checked by hash
sfdeb=timgm6mb-soundfont_1.3-5_all.deb
sfsum=c5378b62028c920cb11e4803327983fee2f2cdff5dc89c708e39da417e51c854
sf="$nat/sf"
rm -rf "$sf" && mkdir -p "$sf/soundfonts"
curl -fsSL -o "$sf/$sfdeb" "https://deb.debian.org/debian/pool/main/t/timgm6mb-soundfont/$sfdeb" \
  || curl -fsSL -o "$sf/$sfdeb" "https://snapshot.debian.org/archive/debian/20200801T000000Z/pool/main/t/timgm6mb-soundfont/$sfdeb"
(cd "$sf" && ar x "$sfdeb" data.tar.xz && tar xJf data.tar.xz ./usr/share/sounds/sf2/TimGM6mb.sf2)
mv "$sf/usr/share/sounds/sf2/TimGM6mb.sf2" "$sf/soundfonts/TimGM6mb.sf2"
echo "$sfsum  $sf/soundfonts/TimGM6mb.sf2" | sha256sum -c --quiet
if [ -f /usr/share/common-licenses/GPL-2 ]; then cp /usr/share/common-licenses/GPL-2 "$sf/soundfonts/TimGM6mb-GPL-2.txt"
else curl -fsSL -o "$sf/soundfonts/TimGM6mb-GPL-2.txt" https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt; fi
cat > "$sf/soundfonts/TimGM6mb.txt" <<'EOF'
TimGM6mb.sf2 - General MIDI sound font
Copyright 2004 Tim Brechbill <https://www.timbrechbill.com>, 2010 David Bolton
License: GNU General Public License version 2 (TimGM6mb-GPL-2.txt)
Source: Debian package timgm6mb-soundfont 1.3-5 (upstream: MuseScore, musescore-old commit 90c33ef9)
Used by UZDoom's FluidSynth music device when no other sound font is installed.
EOF
rm -f "$out/uzdoom-assets.zip"
(cd "$nat" && zip -q -X "$out/uzdoom-assets.zip" uzdoom.pk3 game_support.pk3 lights.pk3)
(cd "$sf" && zip -q -X "$out/uzdoom-assets.zip" soundfonts/TimGM6mb.sf2 soundfonts/TimGM6mb.txt soundfonts/TimGM6mb-GPL-2.txt)
echo "uzdoom-assets.zip: $(stat -c %s "$out/uzdoom-assets.zip") bytes"
