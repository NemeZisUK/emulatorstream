# sf.sh: FluidSynth sound font choice (inside CT 128). Needs /tmp/sfchk/usr/share/sounds/sf2/TimGM6mb.sf2.
# Results in /work/uzdoom/test/sf/
cd /work/uzdoom/test
SF=/tmp/sfchk/usr/share/sounds/sf2/TimGM6mb.sf2
mkdir -p sys/uzdoom sf
ln -sf /work/uzdoom/uzdoom/build-lr/*.pk3 sys/uzdoom/ 2>/dev/null
rm -rf sf/* save sys/uzdoom/soundfonts
printf 'doom.wad\n-warp 1 1\n-skill 3\n' > e1m1.m3u
export LRTEST_SYSTEM=$PWD/sys LRTEST_SAVE=$PWD/save EGL_PLATFORM=surfaceless
CORE=/work/uzdoom/uzdoom/build-lr/uzdoom_libretro.so

run() { # name
  rm -rf save; mkdir -p save
  LRTEST_WAV=$PWD/sf/$1.wav LRTEST_OPT="0:uzdoom_music=fluidsynth" timeout 300 ./lrtest $CORE e1m1.m3u 240 "" > sf/$1.log 2>&1
  echo "== $1 exit=$?"
  grep -oE "sound font: .*|\+snd_mididevice [-0-9]+|\+fluid_patchset [^ ]*( [^ +-]*)?|FluidSynth needs.*" sf/$1.log | sort -u
  grep "\[AUDIO\]" sf/$1.log | tail -2
  md5sum sf/$1.wav | cut -c1-12
}

run none
mkdir -p sys/uzdoom/soundfonts && cp $SF sys/uzdoom/soundfonts/TimGM6mb.sf2
run bundled
cp $SF "sys/uzdoom/soundfonts/Zed Font.sf2"
run own
rm -rf sys/uzdoom/soundfonts
