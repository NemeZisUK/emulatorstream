#!/bin/bash
# EmulatorStream.js: set up a core build host (Debian 12/13, amd64; a container is fine). Run as root.
# Deps from the EmulatorJS/build README + emsdk pinned to the version in its build_env.sh.
# Environment (optional): WORK (default /work), EMSDK_VERSION (default 3.1.74)
set -euo pipefail
WORK="${WORK:-/work}"
EMSDK_VERSION="${EMSDK_VERSION:-3.1.74}"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates jq wget curl gpg p7zip-full binutils-mips-linux-gnu \
  build-essential pkgconf python3 git zip unzip xz-utils libsdl2-dev cmake locales
sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen
mkdir -p "$WORK" && cd "$WORK"
[ -d emsdk ] || git clone --depth 1 https://github.com/emscripten-core/emsdk.git
cd emsdk && ./emsdk install "$EMSDK_VERSION" && ./emsdk activate "$EMSDK_VERSION"
grep -q emsdk_env /root/.bashrc || echo "source $WORK/emsdk/emsdk_env.sh >/dev/null 2>&1" >> /root/.bashrc
cd "$WORK"
[ -d build ] || git clone https://github.com/EmulatorJS/build.git
source "$WORK/emsdk/emsdk_env.sh"
emcc --version | head -1
echo SETUP_OK
