#!/bin/bash
# Build rahash.js (Node, single file; installed as tools/emulatorstream/rahash/rahash.cjs) from rahash.c + rcheevos rhash + libchdr.
# rcheevos comes from the RetroArch tree the cores are built with, so server and client hash the same way.
# Runs on the core build host (see ../cores/ct-setup.sh).
# Usage: build-rahash.sh [outdir] [--native]   env: WORK (default /work), EMSDK (default $WORK/emsdk)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-/work}"
EMSDK="${EMSDK:-$WORK/emsdk}"
OUT="${1:-$WORK/es-rahash/out}"
NATIVE="${2:-}"
RC="$WORK/build/compile/RetroArch/deps/rcheevos"
CHD_SHA="a178f2f002b3ec58945061424cb412dcf18b87ce"
DEPS="$WORK/deps-cache/beetle-pce-$CHD_SHA/deps"

[ -f "$RC/include/rc_hash.h" ] || { echo "rcheevos not found at $RC (build a core first)"; exit 1; }
if [ ! -f "$WORK/deps-cache/beetle-pce-$CHD_SHA/.done" ]; then
    C="$WORK/deps-cache/beetle-pce-$CHD_SHA"
    rm -rf "$C" && mkdir -p "$C"
    (cd "$C" && git init -q && git remote add origin https://github.com/EmulatorJS/beetle-pce-libretro.git \
        && git fetch -q --depth 1 origin "$CHD_SHA" && git checkout -q FETCH_HEAD)
    touch "$C/.done"
fi
RC_VER="$(head -1 "$RC/CHANGELOG.md" | sed 's/^# *//')"
mkdir -p "$OUT"

SRCS=("$HERE/rahash.c" "$RC"/src/rhash/{cdreader,hash,hash_disc,hash_rom,hash_zip}.c "$RC/src/rc_compat.c"
      "$DEPS"/libchdr/src/libchdr_{bitstream,cdrom,chd,flac,huffman}.c
      "$DEPS"/lzma-19.00/src/{Alloc,Bra86,BraIA64,CpuArch,Delta,LzFind,LzmaDec,LzmaEnc}.c
      "$DEPS"/zlib-1.2.11/{adler32,crc32,inffast,inflate,inftrees,zutil}.c
      "$DEPS"/zstd/lib/common/{entropy_common,error_private,fse_decompress,zstd_common,xxhash}.c
      "$DEPS"/zstd/lib/decompress/{huf_decompress,zstd_ddict,zstd_decompress,zstd_decompress_block}.c)
# RetroArch's rcheevos copy uses libretro-common's MD5 (lrc_hash.h)
LRC="$WORK/build/compile/RetroArch/libretro-common"
SRCS+=("$LRC/utils/md5.c")
INC=(-I"$RC/include" -I"$RC/src" -I"$DEPS/libchdr/include" -I"$DEPS/lzma-19.00/include" -I"$DEPS/zlib-1.2.11"
     -I"$DEPS/zstd/lib" -I"$DEPS/zstd/lib/common" -I"$DEPS/dr_libs" -I"$DEPS" -I"$LRC/include")
DEFS=(-DRC_HASH_NO_ENCRYPTED -DZSTD_DISABLE_ASM -D_7ZIP_ST -DHAVE_ZSTD -DUSE_ZSTD)

if [ "$NATIVE" = "--native" ]; then
    gcc -O2 -w "${DEFS[@]}" "${INC[@]}" "${SRCS[@]}" -lm -o "$OUT/rahash"
    echo "built $OUT/rahash (native)"
    exit 0
fi

# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
emcc -O2 -w "${DEFS[@]}" "${INC[@]}" "${SRCS[@]}" \
    -sENVIRONMENT=node -sNODERAWFS=1 -sSINGLE_FILE=1 -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 \
    -o "$OUT/rahash.js"
{
    echo "// EmulatorStream.js rahash (GPL-3.0-or-later): RetroAchievements hashes incl. CHD, for manifest.mjs."
    echo "// Built from tools/emulatorstream/rahash/ with rcheevos $RC_VER (MIT) and libchdr (BSD-3) @ beetle-pce ${CHD_SHA:0:7}."
    echo "// Usage: node rahash.js <console id> <file>"
    cat "$OUT/rahash.js"
} > "$OUT/rahash.js.tmp" && mv "$OUT/rahash.js.tmp" "$OUT/rahash.js"
(cd "$OUT" && sha256sum rahash.js > rahash.js.sha256)
echo "built $OUT/rahash.js ($(stat -c %s "$OUT/rahash.js") bytes) with $(emcc --version | head -1), rcheevos $RC_VER"
