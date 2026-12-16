#!/bin/bash
# Build data/compression/extract7z.js from source: our extract7z.c + the LZMA SDK 7z decoder (public domain).
# Runs on the core build host (same emsdk as the cores, see ../cores/ct-setup.sh).
# Usage: build-extract7z.sh [outdir]      env: WORK (default /work), EMSDK (default $WORK/emsdk)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-/work}"
EMSDK="${EMSDK:-$WORK/emsdk}"
OUT="${1:-$WORK/es-compression/out}"
SDK_TAG="26.06"
SDK_COMMIT="d3296e39e1f1f92c7b41c0c3848e65640428d42d"
SDK="$WORK/src/lzma-sdk-$SDK_TAG"

if [ ! -d "$SDK/C" ]; then
    rm -rf "$SDK"
    git -c advice.detachedHead=false clone -q --depth 1 --branch "$SDK_TAG" --filter=blob:none --sparse https://github.com/ip7z/7zip "$SDK"
    git -C "$SDK" sparse-checkout set C
fi
got="$(git -C "$SDK" rev-parse HEAD)"
[ "$got" = "$SDK_COMMIT" ] || { echo "LZMA SDK commit mismatch: $got (want $SDK_COMMIT)"; exit 1; }

# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
mkdir -p "$OUT"
C="$SDK/C"
SRCS=(7zAlloc.c 7zArcIn.c 7zBuf.c 7zBuf2.c 7zCrc.c 7zCrcOpt.c 7zDec.c 7zStream.c Alloc.c Bcj2.c Bra.c Bra86.c
      BraIA64.c CpuArch.c Delta.c Lzma2Dec.c LzmaDec.c Ppmd7.c Ppmd7Dec.c)

emcc -O3 -DZ7_PPMD_SUPPORT -DZ7_EXTRACT_ONLY -I"$C" \
    "$HERE/extract7z.c" "${SRCS[@]/#/$C/}" \
    --pre-js "$HERE/extract7z-pre.js" \
    -sENVIRONMENT=worker -sSINGLE_FILE=1 -sFILESYSTEM=0 \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sMAXIMUM_MEMORY=4GB \
    -sEXPORTED_FUNCTIONS=_es_extract \
    -o "$OUT/extract7z.js"

{
    echo "// EmulatorStream.js 7z extractor. Built from tools/emulatorstream/compression/ (GPL-3.0-or-later)"
    echo "// with the LZMA SDK $SDK_TAG 7z decoder by Igor Pavlov (public domain), commit $SDK_COMMIT."
    cat "$OUT/extract7z.js"
} > "$OUT/extract7z.js.tmp" && mv "$OUT/extract7z.js.tmp" "$OUT/extract7z.js"
(cd "$OUT" && sha256sum extract7z.js > extract7z.js.sha256)
echo "built $OUT/extract7z.js ($(stat -c %s "$OUT/extract7z.js") bytes) with $(emcc --version | head -1)"
