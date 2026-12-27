#!/bin/bash
# Build data/compression/extractlibarchive.js from source: our extractlibarchive.c + libarchive (BSD-2-Clause)
# with zlib + bzip2 (Emscripten ports) and liblzma from xz (0BSD).
# Runs on the core build host (same emsdk as the cores, see ../cores/ct-setup.sh).
# Usage: build-extractlibarchive.sh [outdir]      env: WORK (default /work), EMSDK (default $WORK/emsdk)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-/work}"
EMSDK="${EMSDK:-$WORK/emsdk}"
OUT="${1:-$WORK/es-compression/out}"
LA_TAG="v3.8.12"
LA_COMMIT="68acf70c1fb6e490e45bbd0c29590945c29a069d"
XZ_TAG="v5.8.5"
XZ_COMMIT="4ff438ec456af147cd881dc2e168c7d555ef5b51"
LA="$WORK/src/libarchive-$LA_TAG"
XZ="$WORK/src/xz-$XZ_TAG"
B="$WORK/es-compression/build-la"

fetch() { # url dir tag commit
    if [ ! -d "$2/.git" ]; then
        rm -rf "$2"
        git -c advice.detachedHead=false clone -q --depth 1 --branch "$3" "$1" "$2"
    fi
    local got
    got="$(git -C "$2" rev-parse HEAD)"
    [ "$got" = "$4" ] || { echo "$2 commit mismatch: $got (want $4)"; exit 1; }
}
fetch https://github.com/libarchive/libarchive "$LA" "$LA_TAG" "$LA_COMMIT"
fetch https://github.com/tukaani-project/xz "$XZ" "$XZ_TAG" "$XZ_COMMIT"

# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
embuilder build zlib bzip2 >/dev/null
SYSROOT="$(em-config CACHE)/sysroot"
LIBDIR="$SYSROOT/lib/wasm32-emscripten"
mkdir -p "$OUT" "$B"

# liblzma: decoder side is all libarchive's 7z reader needs
emcmake cmake -S "$XZ" -B "$B/xz" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DXZ_THREADS=no -DXZ_NLS=OFF -DXZ_DOC=OFF -DXZ_SANDBOX=no -DXZ_TOOL_XZ=OFF -DXZ_TOOL_XZDEC=OFF \
    -DXZ_TOOL_LZMADEC=OFF -DXZ_TOOL_LZMAINFO=OFF -DXZ_TOOL_SCRIPTS=OFF -DXZ_TOOL_SYMLINKS=OFF \
    -DXZ_TOOL_SYMLINKS_LZMA=OFF -DXZ_CLMUL_CRC=OFF -DXZ_ARM64_CRC32=OFF -DXZ_LOONGARCH_CRC32=OFF \
    -DCMAKE_C_FLAGS="-O3" >/dev/null
cmake --build "$B/xz" --target liblzma -j"$(nproc)" >/dev/null

emcmake cmake -S "$LA" -B "$B/la" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DENABLE_TAR=OFF -DENABLE_CPIO=OFF -DENABLE_CAT=OFF -DENABLE_UNZIP=OFF -DENABLE_TEST=OFF -DENABLE_INSTALL=OFF \
    -DENABLE_WERROR=OFF -DENABLE_COVERAGE=OFF -DENABLE_ACL=OFF -DENABLE_XATTR=OFF -DENABLE_ICONV=OFF \
    -DENABLE_OPENSSL=OFF -DENABLE_MBEDTLS=OFF -DENABLE_NETTLE=OFF -DENABLE_CNG=OFF -DENABLE_LIBB2=OFF \
    -DENABLE_LZ4=OFF -DENABLE_LZO=OFF -DENABLE_ZSTD=OFF -DENABLE_LIBXML2=OFF -DENABLE_EXPAT=OFF \
    -DENABLE_PCREPOSIX=OFF -DENABLE_PCRE2POSIX=OFF -DENABLE_LIBGCC=OFF -DPOSIX_REGEX_LIB=NONE \
    -DENABLE_ZLIB=ON -DZLIB_INCLUDE_DIR="$SYSROOT/include" -DZLIB_LIBRARY="$LIBDIR/libz.a" \
    -DENABLE_BZip2=ON -DBZIP2_INCLUDE_DIR="$SYSROOT/include" -DBZIP2_LIBRARIES="$LIBDIR/libbz2.a" \
    -DBZIP2_LIBRARY_RELEASE="$LIBDIR/libbz2.a" \
    -DENABLE_LZMA=ON -DLIBLZMA_INCLUDE_DIR="$XZ/src/liblzma/api" -DLIBLZMA_LIBRARY="$B/xz/liblzma.a" \
    -DCMAKE_C_FLAGS="-O3 -DLZMA_API_STATIC" >/dev/null
cmake --build "$B/la" --target archive_static -j"$(nproc)" >/dev/null
grep -E '^#define (HAVE_ZLIB_H|HAVE_BZLIB_H|HAVE_LZMA_H) ' "$B/la/config.h" | wc -l | grep -qx 3 \
    || { echo "libarchive configured without zlib/bzip2/lzma"; grep -E 'HAVE_(ZLIB|BZLIB|LZMA)_H' "$B/la/config.h"; exit 1; }

emcc -O3 -DLIBARCHIVE_STATIC -DLZMA_API_STATIC -I"$LA/libarchive" \
    "$HERE/extractlibarchive.c" "$B/la/libarchive/libarchive.a" "$B/xz/liblzma.a" \
    -sUSE_ZLIB=1 -sUSE_BZIP2=1 \
    --pre-js "$HERE/extractlibarchive-pre.js" \
    -sENVIRONMENT=worker -sSINGLE_FILE=1 -sFILESYSTEM=0 \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sMAXIMUM_MEMORY=4GB \
    -sEXPORTED_FUNCTIONS=_es_extract -sEXPORTED_RUNTIME_METHODS=UTF8ToString \
    -o "$OUT/extractlibarchive.js"

{
    echo "// EmulatorStream.js RAR / 7z extractor. Built from tools/emulatorstream/compression/ (GPL-3.0-or-later)"
    echo "// with libarchive $LA_TAG (BSD-2-Clause, commit $LA_COMMIT), xz/liblzma $XZ_TAG (0BSD, commit $XZ_COMMIT),"
    echo "// zlib (Zlib licence) and bzip2 (bzip2 licence) from the Emscripten ports."
    cat "$OUT/extractlibarchive.js"
} > "$OUT/extractlibarchive.js.tmp" && mv "$OUT/extractlibarchive.js.tmp" "$OUT/extractlibarchive.js"
(cd "$OUT" && sha256sum extractlibarchive.js > extractlibarchive.js.sha256)
echo "built $OUT/extractlibarchive.js ($(stat -c %s "$OUT/extractlibarchive.js") bytes) with $(emcc --version | head -1)"
