#!/bin/bash
# EmulatorStream.js: build libretro cores with the upstream EmulatorJS/build repo, one at a time.
# Run on the build host (Debian amd64, set up with ct-setup.sh).
#
# Usage: bash build-cores.sh core1 core2 ...   (or "all" for every core in cores.json)
#
# Environment (all optional):
#   WORK     work dir with emsdk/ and build/ (default /work)
#   PATCHES  patch dir (default: the patches/ folder next to this script)
#   HATARI_IPF=1  build hatari with the SPS IPF library (private use only, never redistribute; see docs/ipf.md)
#
# Output: $WORK/build/output/<core>-*wasm.data + reports/<core>.json
# Per-core log: $WORK/build-<core>.log ; summary: $WORK/build-summary.tsv
#
# Patches: $PATCHES/<core>/*.patch are applied to compile/<core> and $PATCHES/RetroArch/*.patch to
# compile/RetroArch before build.sh runs. Both trees are reset first, so patches never stack. build.sh then
# does `git pull`; that only fails if upstream changed a patched file -> the log shows it, refresh the patch.
# If $PATCHES/<core>/deps.sh exists it runs after the patches (bash deps.sh <core src dir>) to add pinned
# third-party sources that a patch builds against, or to change the files build.sh packs (also with no patches).
#
# Toolchain: emsdk in $WORK/emsdk (the version upstream's build_env.sh pins). If $PATCHES/<core>/emsdk exists
# it holds another emsdk version for that core; it is installed into $WORK/emsdk-<version> on first use.
#
# Extra cores: entries in extra-cores.json (next to this script) are added to upstream cores.json, so cores
# that EmulatorJS doesn't list yet build the same way. An entry with "override": true is instead deep-merged into
# the upstream entry of the same name (e.g. to add options). cores.json is reset to upstream first.
# "commit": "<full sha>" pins a core to that commit instead of the branch head.
WORK="${WORK:-/work}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCHES="${PATCHES:-$HERE/patches}"
source "$WORK/emsdk/emsdk_env.sh" >/dev/null 2>&1
cd "$WORK/build" || exit 1
git checkout -- cores.json || exit 1
if [ -f "$HERE/extra-cores.json" ]; then
  jq -s '.[0] as $up | (.[1] | map(select(.override == true) | del(.override))) as $ov
    | ($up | map(. as $c | ([$ov[] | select(.name == $c.name)] | first) as $o | if $o then $c * $o else $c end))
    + [.[1][] | select(.override != true) | select(.name as $n | ($up | map(.name) | index($n)) == null)]' \
    cores.json "$HERE/extra-cores.json" > cores.json.new \
    && mv cores.json.new cores.json || exit 1
fi
# build.sh reads build_command through an unquoted `echo $(...)`, which glob-expands a bare `*` in the
# current dir; zip "." instead (same entry names) so ppsspp-assets.zip gets the assets.
jq '(.[] | select(.makeoptions.build_command? != null) | .makeoptions.build_command) |= gsub("(?<z>zip -r [^ ]+) \\*"; "\(.z) .")' \
  cores.json > cores.json.new && mv cores.json.new cores.json || exit 1
# Pinned cores ("commit": full sha) build from local branch es-pin, set up in apply_patches
jq '(.[] | select(.commit? != null) | .branch) = "es-pin"' cores.json > cores.json.new \
  && mv cores.json.new cores.json || exit 1
if [ "${HATARI_IPF:-0}" = 1 ]; then
  export HATARI_IPF
  echo "HATARI_IPF=1: hatari gets the SPS IPF library (non-commercial licence). Do not redistribute that core."
  jq '(.[] | select(.name=="hatari")) |= (.license = "license-ipf.txt")' \
    cores.json > cores.json.new && mv cores.json.new cores.json || exit 1
fi
cores=("$@")
[ ${#cores[@]} -gt 0 ] || { echo "usage: build-cores.sh core1 [core2 ...] | all"; exit 2; }
if [ "${cores[0]}" = "all" ]; then
  mapfile -t cores < <(jq -r '.[].name' cores.json)
fi
apply_patches() {
  local c="$1" dir="$PATCHES/$1" src="$WORK/build/compile/$1"
  local repo branch commit
  repo=$(jq -r --arg n "$c" '.[] | select(.name==$n) | .repo' cores.json)
  branch=$(jq -r --arg n "$c" '.[] | select(.name==$n) | .branch // empty' cores.json)
  commit=$(jq -r --arg n "$c" '.[] | select(.name==$n) | .commit // empty' cores.json)
  if [ -n "$commit" ]; then branch=""; fi
  # A checkout from another repo (e.g. after switching a core to a different fork) is moved aside
  local origin old
  if [ -d "$src" ]; then
    origin=$(git -C "$src" remote get-url origin 2>/dev/null)
    if [ "${origin%.git}" != "${repo%.git}" ]; then
      old="$src.old-$(date +%s)"
      echo "compile/$c is from $origin, not $repo: moved to $old"
      mv "$src" "$old" || return 1
    fi
  fi
  # build.sh clones --depth 1 before checking out the branch, so clone non-default branches here
  local work=0
  { ls "$dir"/*.patch >/dev/null 2>&1 || [ -f "$dir/deps.sh" ]; } && work=1
  if [ ! -d "$src" ] && { [ -n "$branch" ] || [ -n "$commit" ] || [ "$work" = 1 ]; }; then
    mkdir -p compile && git clone --depth 1 ${branch:+-b "$branch"} "$repo" "$src" \
      && (cd "$src" && git submodule update --init --recursive) || return 1
  fi
  # A pinned commit goes on local branch es-pin (build.sh checks it out; its git pull has no upstream to move to)
  if [ -n "$commit" ]; then
    (cd "$src" && git fetch -q --depth 1 origin "$commit" && git checkout -q -f -B es-pin FETCH_HEAD \
      && git submodule update --init --recursive) || return 1
    git -C "$src" branch --unset-upstream es-pin 2>/dev/null
    [ "$(git -C "$src" rev-parse HEAD)" = "$commit" ] || { echo "pin failed: $c is not at $commit"; return 1; }
  fi
  [ "$work" = 1 ] || return 0
  # reset --hard + clean also drops files that a previous run's patches or deps.sh added or removed
  (cd "$src" && git reset -q --hard && git clean -fdq && for p in "$dir"/*.patch; do [ -f "$p" ] || continue; echo "patch: $p"; git apply "$p" || exit 1; done) || return 1
  if [ -f "$dir/deps.sh" ]; then WORK="$WORK" bash "$dir/deps.sh" "$src" || return 1; fi
}
# RetroArch frontend patches (e.g. the noCHD list): reset + re-apply before every core.
apply_retroarch_patches() {
  local dir="$PATCHES/RetroArch" src="$WORK/build/compile/RetroArch"
  ls "$dir"/*.patch >/dev/null 2>&1 || return 0
  [ -d "$src" ] || { echo "RetroArch not cloned yet: run build.sh once first"; return 1; }
  (cd "$src" && git checkout -- . && for p in "$dir"/*.patch; do echo "patch: $p"; git apply "$p" || exit 1; done)
}
# Switch to the core's own emsdk version, if it has one
use_core_emsdk() {
  local f="$PATCHES/$1/emsdk" v d
  [ -f "$f" ] || return 0
  v=$(tr -d ' \r\n' < "$f")
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad emsdk version in $f: $v"; return 1; }
  d="$WORK/emsdk-$v"
  if [ ! -x "$d/upstream/emscripten/emcc" ]; then
    { [ -d "$d" ] || git clone -q --depth 1 https://github.com/emscripten-core/emsdk.git "$d"; } \
      && (cd "$d" && ./emsdk install "$v" && ./emsdk activate "$v") || return 1
  fi
  source "$d/emsdk_env.sh" >/dev/null 2>&1
  echo "emsdk: $(emcc --version | head -1)"
}
fail=0
for c in "${cores[@]}"; do
  if ! jq -e --arg n "$c" 'any(.[]; .name==$n)' cores.json >/dev/null; then
    echo "unknown core: $c (not in cores.json)"; fail=1; continue
  fi
  s=$(date +%s)
  # outputs from an earlier build would be counted (and shipped) if this one fails
  rm -f output/"$c"-*wasm.data
  ( use_core_emsdk "$c" && apply_retroarch_patches && apply_patches "$c" && bash build.sh --core="$c" ) > "$WORK/build-$c.log" 2>&1
  rc=$?
  # build.sh ignores a failing custom build_command and links the previous objects; catch that here
  if [ "$rc" = 0 ] && grep -qE 'make(\[[0-9]+\])?: \*\*\*' "$WORK/build-$c.log"; then
    echo "make failed (see $WORK/build-$c.log)"; rc=1
  fi
  n=$(ls output/"$c"-*wasm.data 2>/dev/null | wc -l)
  [ "$rc" = 0 ] || fail=1
  extra=""; [ "$c" = hatari ] && [ "${HATARI_IPF:-0}" = 1 ] && extra=$'\tIPF-private'
  printf '%s\trc=%s\tsecs=%s\tvariants=%s\t%s%s\n' "$c" "$rc" "$(( $(date +%s) - s ))" "$n" "$(date -Is)" "$extra" | tee -a "$WORK/build-summary.tsv"
done
exit $fail
