#!/usr/bin/env bash
# EmulatorStream.js for RomM (docker compose). Run on the machine that runs RomM's containers.
# Docs: integrations/romm/README.md
set -euo pipefail

REPO=NemeZisUK/emulatorstream
MARKER="# emulatorstream-overlay"
TARGET=/var/www/html/assets/emulatorjs/data
CORES_PY=/backend/utils/emulatorjs_cores.py

ROMM_DIR=/opt/romm
DEST=/opt/emulatorstream
SERVICE=romm
PORT=8080
VERSION=latest
ARCHIVE=""
DATA=""
CORES=""
MERGE=""
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

usage() {
    cat <<'EOF'
usage: install.sh ACTION [options]

actions:
  install    put EmulatorStream.js into RomM (files, core table, compose override, recreate the romm service)
  update     same as install; RomM restarts only when the core table or override changed
  rollback   go back to the EmulatorStream.js files from before the last install/update
  revert     take EmulatorStream.js out again: RomM's own player and core table (files kept)
  status     show what is installed and served
  esindex install --library DIR --network NET
             optional seek index + DOS launch hint server next to RomM (proxy routes by hand, see README)
  esindex prebuild FOLDER | status | revert

where the player comes from (install/update; default = latest GitHub release):
  --version X.Y.Z    a release from github.com/NemeZisUK/emulatorstream (or "latest")
  --archive FILE     a release zip, or a .tgz of a data/ folder
  --data DIR         a data/ folder (for example a git checkout's data/ after npm run minify)
  --cores FILE       romm-cores.json to use (default: from the same release, or from the checkout)
  --merge FILE       romm-cores-merge.py to use (default: as --cores)

where RomM is:
  --romm-dir DIR     folder with RomM's docker-compose.yml (default /opt/romm)
  --service NAME     RomM's compose service (default romm)
  --port N           port RomM's web server listens on inside the container (default 8080)
  --dest DIR         where our files go (default /opt/emulatorstream)
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "== $*"; }

ACTION=${1:-}
[ -n "$ACTION" ] || { usage; exit 2; }
shift
SUB=""; SUBARG=""; LIBRARY=""; NETWORK=""
if [ "$ACTION" = esindex ]; then
    SUB=${1:-}; [ -n "$SUB" ] || die "esindex needs install, prebuild, status or revert"
    shift
    if [ "$SUB" = prebuild ]; then SUBARG=${1:?prebuild needs a library folder name, e.g. dos}; shift; fi
fi
while [ $# -gt 0 ]; do
    case "$1" in
        --library) LIBRARY=${2:?}; shift 2 ;;
        --network) NETWORK=${2:?}; shift 2 ;;
        --version) VERSION=${2:?}; shift 2 ;;
        --archive) ARCHIVE=${2:?}; shift 2 ;;
        --data) DATA=${2:?}; shift 2 ;;
        --cores) CORES=${2:?}; shift 2 ;;
        --merge) MERGE=${2:?}; shift 2 ;;
        --romm-dir) ROMM_DIR=${2:?}; shift 2 ;;
        --service) SERVICE=${2:?}; shift 2 ;;
        --port) PORT=${2:?}; shift 2 ;;
        --dest) DEST=${2:?}; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option $1 (see --help)" ;;
    esac
done
VERSION=${VERSION#v}

# ---------------------------------------------------------------- docker compose

if docker compose version >/dev/null 2>&1; then
    dc() { (cd "$ROMM_DIR" && docker compose "$@"); }
elif command -v docker-compose >/dev/null 2>&1; then
    dc() { (cd "$ROMM_DIR" && docker-compose "$@"); }
else
    die "docker compose not found"
fi

# Compose only reads the override that matches the main file's name
override_path() {
    if [ -f "$ROMM_DIR/docker-compose.yml" ]; then echo "$ROMM_DIR/docker-compose.override.yml"
    elif [ -f "$ROMM_DIR/docker-compose.yaml" ]; then echo "$ROMM_DIR/docker-compose.override.yaml"
    elif [ -f "$ROMM_DIR/compose.yaml" ]; then echo "$ROMM_DIR/compose.override.yaml"
    elif [ -f "$ROMM_DIR/compose.yml" ]; then echo "$ROMM_DIR/compose.override.yml"
    else die "no docker-compose.yml or compose.yaml in $ROMM_DIR (use --romm-dir)"
    fi
}

container() { dc ps -q "$SERVICE" 2>/dev/null | head -1; }

ours() { [ -f "$1" ] && head -1 "$1" | grep -qx "$MARKER"; }

mounted() {
    local c; c=$(container); [ -n "$c" ] || return 1
    docker inspect "$c" --format '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' | grep -qx "$1"
}

# "ours", "stock" or "down": what RomM's web server hands out as loader.js
served() {
    local c body; c=$(container)
    [ -n "$c" ] || { echo down; return; }
    body=$(docker exec "$c" python3 -c "import urllib.request,sys; sys.stdout.write(urllib.request.urlopen('http://127.0.0.1:$PORT/assets/emulatorjs/data/loader.js', timeout=5).read().decode('utf-8','replace'))" 2>/dev/null) \
        || body=$(docker exec "$c" sh -c "wget -qO- http://127.0.0.1:$PORT/assets/emulatorjs/data/loader.js || curl -fsS http://127.0.0.1:$PORT/assets/emulatorjs/data/loader.js" 2>/dev/null) \
        || { echo down; return; }
    case "$body" in *EmulatorStream*) echo ours ;; *) echo stock ;; esac
}

wait_for() {
    local i
    for i in $(seq 1 90); do
        [ "$(served)" = "$1" ] && return 0
        sleep 2
    done
    die "RomM did not serve the $1 player within 180 s (docker logs: cd $ROMM_DIR && docker compose logs $SERVICE)"
}

# ---------------------------------------------------------------- getting the player

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is needed for this"; }

fetch() { # URL OUT
    if command -v curl >/dev/null 2>&1; then curl -fL --retry 3 --progress-bar -o "$2" "$1"
    else need wget; wget -q --show-progress -O "$2" "$1"; fi
}

fetch_text() {
    if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -H "Accept: application/vnd.github+json" "$1"
    else need wget; wget -qO- "$1"; fi
}

# Sets TAG, ZIP_URL and ZIP_SHA (may stay empty) for $VERSION
resolve_release() {
    local api json
    if [ "$VERSION" = latest ]; then api="https://api.github.com/repos/$REPO/releases/latest"
    else api="https://api.github.com/repos/$REPO/releases/tags/emustream-v$VERSION"; fi
    json=$(fetch_text "$api") || die "release $VERSION not found on github.com/$REPO"
    TAG=$(printf '%s' "$json" | grep -o '"tag_name": *"[^"]*"' | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
    ZIP_URL=$(printf '%s' "$json" | grep -o '"browser_download_url": *"[^"]*emulatorstream-data-[^"]*\.zip"' | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
    ZIP_SHA=$(printf '%s' "$json" | grep -o 'SHA-256 `[0-9A-Fa-f]\{64\}`' | head -1 | sed 's/.*`\(.*\)`/\1/' | tr 'A-F' 'a-f')
    [ -n "$TAG" ] && [ -n "$ZIP_URL" ] || die "release $VERSION has no emulatorstream-data zip"
}

extract() { # ARCHIVE DIR
    case "$1" in
        *.tgz|*.tar.gz) tar -xzf "$1" -C "$2" ;;
        *.zip)
            if command -v unzip >/dev/null 2>&1; then unzip -q "$1" -d "$2"
            elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -e "$1" "$2"
            else
                local img; img=$(romm_image)
                docker run --rm --entrypoint python3 -v "$(dirname "$(readlink -f "$1")"):/in:ro" -v "$2:/out" "$img" \
                    -m zipfile -e "/in/$(basename "$1")" /out
            fi ;;
        *) die "don't know how to unpack $1 (zip or tgz)" ;;
    esac
}

romm_image() {
    local c img; c=$(container)
    if [ -n "$c" ]; then img=$(docker inspect "$c" --format '{{.Config.Image}}')
    else img=$(dc config --images "$SERVICE" 2>/dev/null | head -1); fi
    [ -n "$img" ] || die "can't find RomM's image (is $SERVICE the right service?)"
    echo "$img"
}

# Fills $STAGE with the new data/ files; sets SRC_DESC, and CORES/MERGE when they come with the source
stage_player() {
    STAGE="$DEST/data.new"
    rm -rf "$STAGE" "$DEST/unpack"; mkdir -p "$STAGE"
    local checkout=""
    if [ -n "$DATA" ]; then
        [ -f "$DATA/loader.js" ] || die "$DATA has no loader.js"
        cp -a "$DATA/." "$STAGE/"
        SRC_DESC="folder $DATA"
        checkout=$(cd "$DATA/.." && pwd)
    else
        local zip="$ARCHIVE"
        if [ -z "$zip" ]; then
            resolve_release
            mkdir -p "$DEST/cache"
            zip="$DEST/cache/$(basename "$ZIP_URL")"
            if [ -f "$zip" ] && [ -n "$ZIP_SHA" ] && [ "$(sha256sum "$zip" | cut -d' ' -f1)" = "$ZIP_SHA" ]; then
                say "using cached $(basename "$zip")"
            else
                say "downloading $(basename "$ZIP_URL") ($TAG)"
                fetch "$ZIP_URL" "$zip.part" && mv "$zip.part" "$zip"
            fi
            if [ -n "$ZIP_SHA" ]; then
                [ "$(sha256sum "$zip" | cut -d' ' -f1)" = "$ZIP_SHA" ] || { rm -f "$zip"; die "SHA-256 of the download doesn't match the release notes"; }
                say "SHA-256 ok"
            else
                echo "note: release notes carry no SHA-256, download not checked"
            fi
            SRC_DESC="release $TAG"
        else
            [ -f "$zip" ] || die "archive $zip not found"
            SRC_DESC="archive $(basename "$zip")"
            [ -d "$SCRIPT_DIR/../../tools/emulatorstream/romm" ] && checkout=$(cd "$SCRIPT_DIR/../.." && pwd)
        fi
        mkdir -p "$DEST/unpack"
        extract "$zip" "$DEST/unpack"
        local root="$DEST/unpack"
        [ -f "$root/data/loader.js" ] && root="$root/data"
        [ -f "$root/loader.js" ] || die "no loader.js in the archive"
        (shopt -s dotglob; mv "$root"/* "$STAGE/")
        rm -rf "$DEST/unpack"
        # Release downloads are only kept until the next one
        [ -n "${ZIP_URL:-}" ] && find "$DEST/cache" -type f ! -name "$(basename "$ZIP_URL")" -delete 2>/dev/null || true
    fi
    [ -f "$STAGE/loader.js" ] && [ -f "$STAGE/emulator.min.js" ] || die "the player has no loader.js/emulator.min.js (run npm run minify in a checkout)"

    local tools="$checkout/tools/emulatorstream/romm"
    if [ -z "$CORES" ] && [ -n "$checkout" ] && [ -f "$tools/romm-cores.json" ]; then CORES="$tools/romm-cores.json"; fi
    if [ -z "$MERGE" ] && [ -n "$checkout" ] && [ -f "$tools/romm-cores-merge.py" ]; then MERGE="$tools/romm-cores-merge.py"; fi
    if [ -z "$CORES" ] || [ -z "$MERGE" ]; then
        [ -n "${TAG:-}" ] || resolve_release
        local raw="https://raw.githubusercontent.com/$REPO/$TAG/tools/emulatorstream/romm"
        mkdir -p "$DEST/romm"
        if [ -z "$CORES" ]; then fetch_text "$raw/romm-cores.json" > "$DEST/romm/romm-cores.json.dl"; CORES="$DEST/romm/romm-cores.json.dl"; fi
        if [ -z "$MERGE" ]; then fetch_text "$raw/romm-cores-merge.py" > "$DEST/romm/romm-cores-merge.py.dl"; MERGE="$DEST/romm/romm-cores-merge.py.dl"; fi
    fi
    VER=$(grep -o 'es_version *= *"[^"]*"' "$STAGE/emulator.min.js" 2>/dev/null | head -1 | sed 's/.*"\(.*\)"/\1/' || true)
    say "player: ${VER:-unknown version} from $SRC_DESC ($(find "$STAGE" -type f | wc -l) files)"
}

# New files into DEST/data in place: the bind mount follows the folder, so the folder itself must stay.
# DEST/data.prev keeps the old set as hard links for rollback.
apply_player() {
    mkdir -p "$DEST/data"
    rm -rf "$DEST/data.prev"
    cp -al "$DEST/data" "$DEST/data.prev"
    [ -f "$DEST/VERSION" ] && cp "$DEST/VERSION" "$DEST/data.prev.VERSION" || rm -f "$DEST/data.prev.VERSION"
    (cd "$STAGE" && find . -type d -print0) | (cd "$DEST/data" && xargs -0 -r mkdir -p)
    local changed=0
    # Unlink before copying so data.prev keeps the old file; unchanged files stay shared
    while IFS= read -r -d '' f; do
        cmp -s "$STAGE/$f" "$DEST/data/$f" 2>/dev/null && continue
        rm -f "$DEST/data/$f"; cp -a "$STAGE/$f" "$DEST/data/$f"; changed=$((changed + 1))
    done < <(cd "$STAGE" && find . -path ./local -prune -o -type f -print0)
    # data/local/ is the site's own (music packs, sound fonts): never removed by an update
    while IFS= read -r -d '' f; do
        [ -e "$STAGE/$f" ] || { rm -f "$DEST/data/$f"; changed=$((changed + 1)); }
    done < <(cd "$DEST/data" && find . -path ./local -prune -o -type f -print0)
    say "files changed: $changed"
    (cd "$DEST/data" && find . -mindepth 1 -type d -empty -delete)
    rm -rf "$STAGE"
    printf '%s\n%s\n' "${VER:-unknown}" "$SRC_DESC" > "$DEST/VERSION"
    say "files: $(find "$DEST/data" -type f | wc -l) in $DEST/data ($(du -sh "$DEST/data" | cut -f1))"
}

# RomM's core table from the IMAGE (the running container may already see ours) plus our cores.
# Sets CORES_CHANGED=1 when the table differs from the one in place.
build_cores() {
    local img w="$DEST/romm"
    img=$(romm_image)
    mkdir -p "$w"
    cp "$CORES" "$w/romm-cores.json.new"; cp "$MERGE" "$w/romm-cores-merge.py"
    rm -f "$w"/*.dl
    mv "$w/romm-cores.json.new" "$w/romm-cores.json"
    docker run --rm --entrypoint cat "$img" "$CORES_PY" > "$w/emulatorjs_cores.base.py" \
        || die "$CORES_PY not found in $img (RomM 4.x or older isn't supported)"
    docker run --rm -v "$w:/w" --entrypoint python3 "$img" /w/romm-cores-merge.py \
        /w/emulatorjs_cores.base.py /w/romm-cores.json /w/emulatorjs_cores.py.new
    local n
    n=$(docker run --rm -v "$w:/w:ro" --entrypoint python3 "$img" -c \
        "import runpy; t = runpy.run_path('/w/emulatorjs_cores.py.new'); print(len(t['EJS_CORES_BY_PLATFORM']))")
    # .bak always holds the table that goes with data.prev
    if [ -f "$w/emulatorjs_cores.py" ]; then cp "$w/emulatorjs_cores.py" "$w/emulatorjs_cores.py.bak"; else rm -f "$w/emulatorjs_cores.py.bak"; fi
    CORES_CHANGED=1
    if [ -f "$w/emulatorjs_cores.py" ] && cmp -s "$w/emulatorjs_cores.py" "$w/emulatorjs_cores.py.new"; then
        CORES_CHANGED=0; rm -f "$w/emulatorjs_cores.py.new"
    else
        mv "$w/emulatorjs_cores.py.new" "$w/emulatorjs_cores.py"
    fi
    docker image inspect "$img" --format '{{.Id}}' > "$w/image.id"
    say "core table: $n platforms from $img$([ "$CORES_CHANGED" = 0 ] && echo ', unchanged')"
}

write_override() { # sets OVERRIDE_CHANGED
    local ov new
    OVERRIDE_CHANGED=0
    [ "${FOREIGN_OK:-0}" = 1 ] && return
    ov=$(override_path)
    new=$(cat <<EOF
$MARKER
# EmulatorStream.js replaces RomM's EmulatorJS files and core table (read-only). Undo: install.sh revert
services:
  $SERVICE:
    volumes:
      - $DEST/data:$TARGET:ro
      - $DEST/romm/emulatorjs_cores.py:$CORES_PY:ro
EOF
)
    OVERRIDE_CHANGED=1
    if [ -f "$ov" ]; then
        if [ "$(cat "$ov")" = "$new" ]; then OVERRIDE_CHANGED=0; return; fi
        mkdir -p "$DEST/backup"
        cp "$ov" "$DEST/backup/$(basename "$ov").$(date +%Y%m%d-%H%M%S)"
    fi
    printf '%s\n' "$new" > "$ov"
    say "wrote $ov"
}

# ---------------------------------------------------------------- actions

preflight() {
    command -v docker >/dev/null 2>&1 || die "docker not found"
    local ov; ov=$(override_path)
    FOREIGN_OK=0
    if [ -f "$ov" ] && ! ours "$ov" && grep -qF "$DEST/data:$TARGET" "$ov" && grep -qF "$DEST/romm/emulatorjs_cores.py:$CORES_PY" "$ov"; then
        FOREIGN_OK=1
        echo "note: $ov isn't ours but has our two volume lines; it stays as it is"
    elif [ -f "$ov" ] && ! ours "$ov"; then
        die "$ov exists and isn't ours. Add these two lines to its $SERVICE volumes by hand, then run this again:
      - $DEST/data:$TARGET:ro
      - $DEST/romm/emulatorjs_cores.py:$CORES_PY:ro"
    fi
    [ -n "$(container)" ] || die "RomM's $SERVICE container isn't running (cd $ROMM_DIR && docker compose up -d)"
    mkdir -p "$DEST"
}

do_install() {
    preflight
    stage_player
    build_cores
    apply_player
    write_override
    if [ "$OVERRIDE_CHANGED" = 1 ] || ! mounted "$TARGET" || ! mounted "$CORES_PY"; then
        say "recreating $SERVICE"
        dc up -d "$SERVICE"
    elif [ "$CORES_CHANGED" = 1 ]; then
        say "restarting $SERVICE (new core table)"
        dc restart "$SERVICE"
    fi
    wait_for ours
    say "done: RomM serves EmulatorStream.js ${VER:-}"
}

do_rollback() {
    [ -d "$DEST/data.prev" ] || die "nothing to roll back to ($DEST/data.prev missing)"
    STAGE="$DEST/data.rollback"
    rm -rf "$STAGE"; cp -al "$DEST/data.prev" "$STAGE"
    VER=$(head -1 "$DEST/data.prev.VERSION" 2>/dev/null || echo unknown)
    SRC_DESC="rollback"
    [ -f "$DEST/data.prev.VERSION" ] && SRC_DESC=$(sed -n 2p "$DEST/data.prev.VERSION")
    apply_player
    local w="$DEST/romm"
    if [ -f "$w/emulatorjs_cores.py.bak" ]; then
        if cmp -s "$w/emulatorjs_cores.py.bak" "$w/emulatorjs_cores.py"; then
            rm -f "$w/emulatorjs_cores.py.bak"
        else
            mv "$w/emulatorjs_cores.py" "$w/emulatorjs_cores.py.swap"
            mv "$w/emulatorjs_cores.py.bak" "$w/emulatorjs_cores.py"
            mv "$w/emulatorjs_cores.py.swap" "$w/emulatorjs_cores.py.bak"
            say "core table rolled back, restarting $SERVICE"
            dc restart "$SERVICE"
            wait_for ours
        fi
    fi
    say "rolled back to $VER"
}

do_revert() {
    local ov; ov=$(override_path)
    if ! [ -f "$ov" ]; then echo "no override: nothing to revert"; return; fi
    ours "$ov" || die "$ov isn't ours, not touching it: remove our two volume lines from it by hand, then: cd $ROMM_DIR && docker compose up -d $SERVICE"
    mkdir -p "$DEST/backup"
    mv "$ov" "$DEST/backup/$(basename "$ov").removed"
    dc up -d "$SERVICE"
    wait_for stock
    say "reverted: RomM serves its own EmulatorJS again (our files stay in $DEST; delete that folder to remove them)"
}

do_status() {
    local ov img_now img_used
    ov=$(override_path)
    if ours "$ov"; then echo "override:     installed ($ov)"; elif [ -f "$ov" ]; then echo "override:     $ov exists, not ours"; else echo "override:     none"; fi
    mounted "$TARGET" && echo "player files: mounted from $DEST/data" || echo "player files: RomM's own"
    mounted "$CORES_PY" && echo "core table:   ours" || echo "core table:   RomM's own"
    echo "served:       $(served)"
    [ -f "$DEST/VERSION" ] && echo "installed:    $(head -1 "$DEST/VERSION") ($(sed -n 2p "$DEST/VERSION"))" || echo "installed:    nothing in $DEST"
    [ -f "$DEST/data.prev.VERSION" ] && echo "rollback to:  $(head -1 "$DEST/data.prev.VERSION")"
    if [ -f "$DEST/romm/image.id" ] && [ -n "$(container)" ]; then
        img_used=$(cat "$DEST/romm/image.id")
        img_now=$(docker image inspect "$(romm_image)" --format '{{.Id}}' 2>/dev/null || true)
        [ "$img_used" = "$img_now" ] || echo "WARNING:      RomM's image changed since the core table was built: run install.sh update"
    fi
    return 0
}

# Seek index server: app = the repo's tools/emulatorstream + data/src, from this checkout or the release's source
do_esindex() {
    local src="" work="$DEST/esindex-src" sh tgz
    if [ -f "$SCRIPT_DIR/../../tools/emulatorstream/index-server.mjs" ] && [ -z "$ARCHIVE" ] && [ "$VERSION" = latest ]; then
        src=$(cd "$SCRIPT_DIR/../.." && pwd)
    fi
    if [ -z "$src" ]; then
        resolve_release
        rm -rf "$work"; mkdir -p "$work"
        say "fetching source of $TAG"
        fetch_text "https://codeload.github.com/$REPO/tar.gz/refs/tags/$TAG" | tar -xz -C "$work" --strip-components=1
        src="$work"
    fi
    sh="$src/tools/emulatorstream/romm/romm-esindex.sh"
    [ -f "$sh" ] || die "romm-esindex.sh not found in $src"
    case "$SUB" in
        install)
            [ -n "$LIBRARY" ] || die "esindex install needs --library (host folder RomM mounts as /romm/library/roms)"
            [ -n "$NETWORK" ] || die "esindex install needs --network (docker network of the reverse proxy)"
            local stage="$DEST/esindex-app.stage"
            rm -rf "$stage"; mkdir -p "$stage/tools/emulatorstream" "$stage/data/src"
            cp "$src"/tools/emulatorstream/*.mjs "$stage/tools/emulatorstream/"
            cp "$src"/data/src/*.js "$stage/data/src/"
            printf '{ "type": "module" }\n' > "$stage/package.json"
            tgz="$DEST/esindex-app.tgz"
            tar -czf "$tgz" -C "$stage" . && rm -rf "$stage"
            bash "$sh" install "$DEST" "$LIBRARY" "$NETWORK" "$tgz"
            ;;
        prebuild) bash "$sh" prebuild "$DEST" "" "" "$SUBARG" ;;
        status|revert) bash "$sh" "$SUB" "$DEST" "" "" "" ;;
        *) die "esindex: unknown action $SUB" ;;
    esac
    rm -rf "$work"
}

case "$ACTION" in
    esindex) do_esindex ;;
    install|update) do_install ;;
    rollback) do_rollback ;;
    revert) do_revert ;;
    status) do_status ;;
    -h|--help|help) usage ;;
    *) usage; exit 2 ;;
esac
