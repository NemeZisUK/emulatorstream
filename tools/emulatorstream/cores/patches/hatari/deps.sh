#!/bin/bash
# bash deps.sh <hatari src dir>
# With HATARI_IPF=1: fetch the SPS IPF library (capsimg) for a private IPF build and put its licence next to
# Hatari's GPL in the core package. Without it: nothing (the normal, redistributable build).
set -e
src="$1"
[ "${HATARI_IPF:-0}" = 1 ] || exit 0
CAPSIMG_REPO=https://github.com/rsn8887/capsimg.git
CAPSIMG_COMMIT=c92d17b4383ebf432788f7b5a38fdd6902376f00
git clone -q "$CAPSIMG_REPO" "$src/capsimg-src"
git -C "$src/capsimg-src" checkout -q "$CAPSIMG_COMMIT"
{
  cat "$src/gpl.txt"
  printf '\n\n========================================================================\n'
  printf 'This build also contains the SPS Decoder Library (capsimg %s, %s).\n' "$CAPSIMG_COMMIT" "$CAPSIMG_REPO"
  printf 'It is NOT under the GPL. Non-commercial use only. Do not redistribute this core package.\n'
  printf 'Hatari allows linking with it (see Hatari readme.txt); RetroArch, also in this package, does not.\n'
  printf '========================================================================\n\n'
  cat "$src/capsimg-src/LICENCE.txt"
} > "$src/license-ipf.txt"
echo "deps: capsimg $CAPSIMG_COMMIT for the IPF build"
