# cp5.sh: core options, config saving, reset (inside CT 128). Results in /work/uzdoom/test/cp5/
cd /work/uzdoom/test
mkdir -p sys/uzdoom cp5
ln -sf /work/uzdoom/uzdoom/build-lr/*.pk3 sys/uzdoom/ 2>/dev/null
ln -sfn /work/uzdoom/uzdoom/build-lr/fm_banks sys/uzdoom/fm_banks 2>/dev/null
rm -rf cp5/* save
mkdir -p save
printf 'doom.wad\n-warp 1 1\n-skill 3\n' > e1m1.m3u
export LRTEST_SYSTEM=$PWD/sys LRTEST_SAVE=$PWD/save EGL_PLATFORM=surfaceless
CORE=/work/uzdoom/uzdoom/build-lr/uzdoom_libretro.so
M=/work/uzdoom/port/lrtest/montage.py
INI=save/uzdoom/uzdoom.ini

# type <frame> <text>: console keys, one every 2 frames, Enter at the end
type() {
  f=$1; s=$2; out=""
  for ((i = 0; i < ${#s}; i++)); do
    c=$(printf '%d' "'${s:i:1}")
    out="$out;$f-$f:k:$c:1"; f=$((f + 2))
  done
  echo "$out;$f-$f:k:13:1"
}

run() { # name frames "shots" input opt [env...]
  name=$1; frames=$2; shots=$3; inp=$4; opt=$5; shift 5
  env "$@" LRTEST_OUT=$PWD/cp5/${name}_ LRTEST_INPUT="$inp" LRTEST_OPT="$opt" timeout 300 ./lrtest $CORE e1m1.m3u $frames $shots > cp5/$name.log 2>&1
  echo "== $name exit=$?"
  grep -E "\[(AV|RUN|SHOT|RESET|ERROR|MSG)\]|\[DONE\]|FATAL|args:|config saved|\] set |no cvar|mididevice|vid_rendermode|gl_texture_filter|opl_core|cl_run" cp5/$name.log \
    | sed 's#/work/uzdoom/test/##g' | grep -v OPTDEF | head -40
  ls cp5/${name}_*.ppm > /dev/null 2>&1 && python3 $M cp5/$name.png 4 320 $(ls cp5/${name}_*.ppm) > /dev/null
}

# 1. defaults go in as +cvar arguments; menu open/close saves the ini; stop without unload (closed tab)
run defaults 200 "150" "100-100:k:27:1;130-130:k:27:1" "" LRTEST_NOUNLOAD=1
echo "-- ini after closed tab:"; ls -la $INI 2>&1; grep -E "^(snd_mididevice|opl_core|cl_run|gl_texture_filter|vid_rendermode|freelook)=" $INI

# 2. second start: ini exists (no +freelook), live changes: software, then hardware + bilinear, music ADL, OPL Nuked, run off
run live 330 "150 200 260 320" "" "160:uzdoom_renderer=software;220:uzdoom_renderer=hardware;225:uzdoom_texture_filter=bilinear;240:uzdoom_music=adl;250:uzdoom_opl_core=nuked;260:uzdoom_always_run=off"
grep -c "\[AUDIO\]" cp5/live.log; grep "\[AUDIO\]" cp5/live.log | tail -3

# 3. reset after a live change: music OPN at 120, reset at 160, then ask the console for the value
run reset 420 "150 200 300 410" "$(type 330 'snd_mididevice' | sed 's/^;//');300-300:k:96:1" "120:uzdoom_music=opn" LRTEST_RESET=160
grep -E "is \"|snd_mididevice\" is|-8" cp5/reset.log | grep -v args | head -5
grep -cE "W_Init|Init Playloop|P_Init" cp5/reset.log

ls cp5/*.png
