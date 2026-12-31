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
rm -f "$out/uzdoom-assets.zip"
(cd "$nat" && zip -q -X "$out/uzdoom-assets.zip" uzdoom.pk3 game_support.pk3 lights.pk3)
echo "uzdoom-assets.zip: $(stat -c %s "$out/uzdoom-assets.zip") bytes"
