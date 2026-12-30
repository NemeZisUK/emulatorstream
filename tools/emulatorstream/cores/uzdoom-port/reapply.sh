set -e
mkdir -p /work/uzdoom/port && cd /work/uzdoom/port && rm -rf ./* && tar xzf /tmp/uzport.tgz
cd /work/uzdoom/uzdoom
git reset -q --hard
git checkout -q -B es-libretro 5.0.5
git reset -q --hard 5.0.5
rm -rf src/common/platform/libretro
mkdir -p src/common/platform/libretro
cp /work/uzdoom/port/src/common/platform/libretro/* src/common/platform/libretro/
cp /work/libretro-pr1/RetroArch/libretro-common/include/libretro.h src/common/platform/libretro/
python3 /work/uzdoom/port/apply_es.py .
git add -A && git commit -qm "EmulatorStream libretro platform layer" && git log --oneline -1
# test frontend
mkdir -p /work/uzdoom/test && cd /work/uzdoom/test
gcc -O2 -Wall -o lrtest /work/uzdoom/port/lrtest/lrtest.c -I/work/uzdoom/uzdoom/src/common/platform/libretro -ldl -lEGL -lGLESv2 -lm && echo LRTEST_OK
