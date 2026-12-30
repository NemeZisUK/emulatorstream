# run.sh <content> <frames> <shots...>   (inside CT 128)
cd /work/uzdoom/test
mkdir -p sys/uzdoom save shots
ln -sf /work/uzdoom/uzdoom/build-lr/*.pk3 sys/uzdoom/ 2>/dev/null
ln -sfn /work/uzdoom/uzdoom/build-lr/fm_banks sys/uzdoom/fm_banks 2>/dev/null
rm -f shots/*
CONTENT=${CONTENT:-doom.wad}
FRAMES=${FRAMES:-600}
SHOTS=${SHOTS:-"1 35 120 300 600"}
export LRTEST_SYSTEM=$PWD/sys LRTEST_SAVE=$PWD/save LRTEST_OUT=$PWD/shots/s_ EGL_PLATFORM=surfaceless
timeout 300 ./lrtest /work/uzdoom/uzdoom/build-lr/uzdoom_libretro.so "$CONTENT" $FRAMES $SHOTS > run.log 2>&1
echo "exit=$?"
grep -vE "^\[INFO\]  *$" run.log | grep -E "\[(EGL|AV|RUN|SHOT|DONE|ERROR|WARN|MSG|AUDIO|WAV)\]|FATAL|rror|GL_VERSION|GL_RENDERER|GLES choosing|Init|IWAD|args" | head -60
echo "--- tail"; tail -15 run.log
python3 /work/uzdoom/port/lrtest/ppm2png.py shots/*.ppm 2>/dev/null; ls shots/*.png 2>/dev/null
