#!/bin/bash
# libretro-uzem has no licence file. The sources the libretro build compiles are MIT (header of avr8.cpp);
# write that notice to LICENSE so build.sh packs it with the core.
# Usage: deps.sh <uzem source dir>
set -eu
SRC="$1"
sed -n '2,/^THE SOFTWARE\.$/p' "$SRC/avr8.cpp" > "$SRC/LICENSE"
grep -q 'The MIT License' "$SRC/LICENSE" || { echo "deps: MIT header not found in avr8.cpp"; exit 1; }
