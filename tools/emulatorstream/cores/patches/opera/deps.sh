#!/bin/bash
# opera's bundled libchdr has no zstd, so zstd-compressed CHDs (cdzs) don't open.
# Copies libchdr + zstd from beetle-pce-libretro (pinned) into deps/es-chd/ of the opera tree;
# 0001-emscripten-static-chd.patch builds those instead of deps/libchdr on emscripten.
# Usage: deps.sh <opera source dir>   (WORK = build work dir, for the download cache)
set -eu
SRC="$1"
REPO="https://github.com/EmulatorJS/beetle-pce-libretro.git"
SHA="a178f2f002b3ec58945061424cb412dcf18b87ce"
CACHE="${WORK:-/work}/deps-cache/beetle-pce-$SHA"
if [ ! -f "$CACHE/.done" ]; then
  rm -rf "$CACHE" && mkdir -p "$CACHE"
  (cd "$CACHE" && git init -q && git remote add origin "$REPO" \
    && git fetch -q --depth 1 origin "$SHA" && git checkout -q FETCH_HEAD)
  touch "$CACHE/.done"
fi
rm -rf "$SRC/deps/es-chd" && mkdir -p "$SRC/deps/es-chd"
cp -r "$CACHE/deps/libchdr" "$CACHE/deps/zstd" "$SRC/deps/es-chd/"
echo "deps: libchdr + zstd from beetle-pce-libretro@${SHA:0:7}"
