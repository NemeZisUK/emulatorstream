# Emscripten build of the core on CT 128 (manual test build, same flags as extra-cores.json)
source /work/emsdk/emsdk_env.sh >/dev/null 2>&1
cd /work/uzdoom/uzdoom
mkdir -p build-wasm && cd build-wasm
if [ ! -f Makefile ] || [ "${RECONF:-0}" = 1 ]; then
  emcmake cmake .. -DCMAKE_BUILD_TYPE=Release -DENABLE_LIBRETRO=ON -DBUILD_NONFREE=OFF -DFORCE_NO_LTO=ON \
    -DIMPORT_EXECUTABLES=/work/uzdoom/uzdoom/build-lr/ImportExecutables.cmake \
    "-DCMAKE_C_FLAGS=-pthread -fwasm-exceptions" "-DCMAKE_CXX_FLAGS=-pthread -fwasm-exceptions" \
    > /work/uzdoom/wasm-cmake.log 2>&1 || { echo CMAKE_FAIL; grep -B2 -A6 "Error" /work/uzdoom/wasm-cmake.log | head -60; exit 1; }
  echo CONFIGURED
fi
start=$(date +%s)
emmake make -j6 -k > /work/uzdoom/wasm-build.log 2>&1 && echo BUILD_OK || { echo BUILD_FAIL; grep -E "error:|Error [0-9]" /work/uzdoom/wasm-build.log | sort -u | head -60; }
echo "took $(( $(date +%s) - start ))s"
ls -la src/*.a 2>/dev/null
ls -la *.pk3 2>/dev/null
