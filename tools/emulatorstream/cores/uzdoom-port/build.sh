cd /work/uzdoom/uzdoom
mkdir -p build-lr && cd build-lr
if [ ! -f build.ninja ]; then
  cmake .. -G Ninja -DENABLE_LIBRETRO=ON -DCMAKE_BUILD_TYPE=RelWithDebInfo > /work/uzdoom/lr-cmake.log 2>&1 || { echo CMAKE_FAIL; tail -40 /work/uzdoom/lr-cmake.log; exit 1; }
  echo CONFIGURED
fi
start=$(date +%s)
ninja -j6 -k 0 > /work/uzdoom/lr-build.log 2>&1 && echo BUILD_OK || { echo BUILD_FAIL; grep -E "error|undefined reference" /work/uzdoom/lr-build.log | grep -v "^: &&" | sort -u | head -60; }
echo "took $(( $(date +%s) - start ))s"
ls -la *.so 2>/dev/null; ls *.pk3 2>/dev/null
