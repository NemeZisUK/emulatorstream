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
# Audio decoders for ZMusic, cross-built static with -pthread (the core links threaded): libsndfile with
# Ogg/Vorbis/FLAC/Opus (OGG, FLAC, WAV music and sounds, SF3 fonts) and mpg123 (MP3). wasm can't load
# them at run time. Built once per version set into $WORK/build, copied to $src/wasm-audio for CMake.
audver=ogg1.3.5-vorbis1.3.7-flac1.4.3-opus1.5.2-sndfile1.2.2-mpg123-1.32.10
audcache="${WORK:-/work}/build/uzdoom-audio-$audver"
dl="${WORK:-/work}/build/dl-uzdoom"
if [ ! -f "$audcache/lib/libsndfile.a" ] || [ ! -f "$audcache/lib/libmpg123.a" ]; then
  mkdir -p "$dl"
  aw="$audcache.work"; rm -rf "$aw" "$audcache"; mkdir -p "$aw"
  fetch() { # url sha256 file
    [ -f "$dl/$3" ] || curl -fsSL -o "$dl/$3" "$1"
    echo "$2  $dl/$3" | sha256sum -c --quiet
    tar xf "$dl/$3" -C "$aw" --no-same-owner
  }
  # ogg/vorbis hashes = xiph.org SHA256SUMS; the others were pinned at first download
  fetch https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.xz c4d91be36fc8e54deae7575241e03f4211eb102afb3fc0775fbbc1b740016705 libogg-1.3.5.tar.xz
  fetch https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b libvorbis-1.3.7.tar.xz
  fetch https://downloads.xiph.org/releases/flac/flac-1.4.3.tar.xz 6c58e69cd22348f441b861092b825e591d0b822e106de6eb0ee4d05d27205b70 flac-1.4.3.tar.xz
  fetch https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz 65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1 opus-1.5.2.tar.gz
  fetch https://github.com/libsndfile/libsndfile/releases/download/1.2.2/libsndfile-1.2.2.tar.xz 3799ca9924d3125038880367bf1468e53a1b7e3686a934f098b7e1d286cdb80e libsndfile-1.2.2.tar.xz
  fetch https://www.mpg123.de/download/mpg123-1.32.10.tar.bz2 87b2c17fe0c979d3ef38eeceff6362b35b28ac8589fbf1854b5be75c9ab6557c mpg123-1.32.10.tar.bz2
  xbuild() { # <source dir> [cmake args...]
    local d="$1"; shift
    emcmake cmake -S "$d" -B "$d/build-wasm" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DCMAKE_INSTALL_PREFIX="$audcache" -DCMAKE_FIND_ROOT_PATH="$audcache" -DCMAKE_PREFIX_PATH="$audcache" \
      "-DCMAKE_C_FLAGS=-pthread -O2" "-DCMAKE_CXX_FLAGS=-pthread -O2" "$@" > "$d.cmake.log" 2>&1 \
      || { tail -30 "$d.cmake.log"; exit 1; }
    cmake --build "$d/build-wasm" -j"$(nproc)" > "$d.build.log" 2>&1 || { tail -30 "$d.build.log"; exit 1; }
    cmake --install "$d/build-wasm" > "$d.install.log" 2>&1 || { tail -30 "$d.install.log"; exit 1; }
  }
  xbuild "$aw/libogg-1.3.5" -DINSTALL_DOCS=OFF -DBUILD_TESTING=OFF
  xbuild "$aw/libvorbis-1.3.7" -DBUILD_TESTING=OFF
  xbuild "$aw/flac-1.4.3" -DBUILD_CXXLIBS=OFF -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_TESTING=OFF \
    -DBUILD_DOCS=OFF -DINSTALL_MANPAGES=OFF -DWITH_OGG=ON -DWITH_STACK_PROTECTOR=OFF -DWITH_FORTIFY_SOURCE=OFF
  xbuild "$aw/opus-1.5.2" -DOPUS_BUILD_PROGRAMS=OFF -DOPUS_BUILD_TESTING=OFF -DOPUS_STACK_PROTECTOR=OFF \
    -DOPUS_FORTIFY_SOURCE=OFF -DOPUS_DISABLE_INTRINSICS=ON
  xbuild "$aw/libsndfile-1.2.2" -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_TESTING=OFF -DBUILD_REGTEST=OFF \
    -DENABLE_CPACK=OFF -DINSTALL_MANPAGES=OFF -DENABLE_EXTERNAL_LIBS=ON -DENABLE_MPEG=OFF \
    -DCMAKE_DISABLE_FIND_PACKAGE_ALSA=ON -DCMAKE_DISABLE_FIND_PACKAGE_Sqlite3=ON
  xbuild "$aw/mpg123-1.32.10/ports/cmake" -DBUILD_PROGRAMS=OFF -DBUILD_LIBOUT123=OFF -DCMAKE_SYSTEM_PROCESSOR=generic
  for l in ogg vorbis vorbisenc vorbisfile FLAC opus sndfile mpg123; do
    [ -f "$audcache/lib/lib$l.a" ] || { echo "audio: lib$l.a missing"; exit 1; }
  done
  rm -rf "$aw"
fi
rm -rf "$src/wasm-audio" && cp -a "$audcache" "$src/wasm-audio"
echo "audio decoders: $(ls "$src/wasm-audio/lib"/*.a | wc -l) archives"
rm -f "$out/uzdoom-assets.zip"
(cd "$nat" && zip -q -X "$out/uzdoom-assets.zip" uzdoom.pk3 game_support.pk3 lights.pk3)
(cd "$sf" && zip -q -X "$out/uzdoom-assets.zip" soundfonts/TimGM6mb.sf2 soundfonts/TimGM6mb.txt soundfonts/TimGM6mb-GPL-2.txt)
echo "uzdoom-assets.zip: $(stat -c %s "$out/uzdoom-assets.zip") bytes"
