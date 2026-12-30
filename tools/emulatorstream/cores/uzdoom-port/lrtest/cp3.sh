# cp3.sh: input + resize runs in lrtest (inside CT 128). Results in /work/uzdoom/test/cp3/
cd /work/uzdoom/test
mkdir -p sys/uzdoom cp3
ln -sf /work/uzdoom/uzdoom/build-lr/*.pk3 sys/uzdoom/ 2>/dev/null
rm -rf cp3/* save
mkdir -p save
printf 'doom.wad\n-warp 1 1\n-skill 3\n' > e1m1.m3u
export LRTEST_SYSTEM=$PWD/sys LRTEST_SAVE=$PWD/save EGL_PLATFORM=surfaceless
CORE=/work/uzdoom/uzdoom/build-lr/uzdoom_libretro.so
M=/work/uzdoom/port/lrtest/montage.py

run() { # name frames "shots" input opt
  name=$1; frames=$2; shots=$3
  LRTEST_OUT=$PWD/cp3/${name}_ LRTEST_INPUT="$4" LRTEST_OPT="$5" timeout 300 ./lrtest $CORE e1m1.m3u $frames $shots > cp3/$name.log 2>&1
  echo "== $name exit=$?"
  grep -E "\[(AV|RUN|SHOT|GEOM|OPT|OPTDEF|ERROR)\]|FATAL|resolution|args:" cp3/$name.log | sed 's#/work/uzdoom/test/##g' | head -30
  python3 $M cp3/$name.png 4 320 $(ls cp3/${name}_*.ppm) > /dev/null
}

# keyboard (UZDoom default binds): W = forward, D = strafe right, Ctrl = fire, Esc = menu, Down = next item, Enter = open it
run kbd 340 "90 165 225 232 275 300 335" \
  "100-160:k:119:1;180-215:k:100:1;228-234:k:306:1;260-262:k:27:1;285-287:k:274:1;320-322:k:13:1"

# pad: L stick forward, R stick turn, R stick up = look up, R2 fire, Start = menu, D-pad down, A(right) = back
run pad 420 "90 165 205 265 287 345 368 410" \
  "100-160:a:1:-32767;180-200:a:2:25000;220-260:a:3:-32767;280-290:j:13:1;330-332:j:3:1;355-357:j:5:1;390-392:j:8:1"

# mouse + resolution: start 640x480, turn, look, fire, switch to 1920x1080 at 200
run mouse 280 "90 135 175 183 215 275" \
  "100-130:mx:0:15;140-170:my:0:-10;180-186:mb:2:1" \
  "0:uzdoom_resolution=640x480;200:uzdoom_resolution=1920x1080"

# wipe: Esc, New Game, episode, skill -> level start melts over several frames
run wipe 260 "160 170 180 190 200 215 230 250" \
  "100-102:k:27:1;115-117:k:13:1;130-132:k:13:1;145-147:k:13:1"

ls cp3/*.png
