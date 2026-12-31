#!/usr/bin/env bash
# EmulatorStream.js for Retrom (docker compose). Run on the machine that runs Retrom's server container.
# Docs: integrations/retrom/README.md
set -euo pipefail

REPO=NemeZisUK/emulatorstream
MARKER="# emulatorstream-overlay"
TARGET=/app/data/public/emulator-js/data

RETROM_DIR=$(pwd)
DEST=/opt/emulatorstream-retrom
SERVICE=retrom
PORT=5101
VERSION=latest
ARCHIVE=""
DATA=""

usage() {
    cat <<'EOF'
usage: install.sh ACTION [options]

actions:
  install    put EmulatorStream.js into Retrom (files + compose override, recreate the Retrom service)
  update     same as install; Retrom is only recreated when the override changed
  rollback   go back to the EmulatorStream.js files from before the last install/update
  revert     take EmulatorStream.js out again: Retrom's own EmulatorJS (files kept)
  status     show what is installed and served

where the player comes from (install/update; default = latest GitHub release):
  --version X.Y.Z    a release from github.com/NemeZisUK/emulatorstream (or "latest")
  --archive FILE     a release zip, or a .tgz of a data/ folder
  --data DIR         a data/ folder (for example a git checkout's data/ after npm run minify)

where Retrom is:
  --retrom-dir DIR   folder with Retrom's docker-compose.yml (default: the current folder)
  --service NAME     Retrom's compose service (default retrom)
  --port N           port Retrom listens on inside the container (default 5101)
  --dest DIR         where our files go (default /opt/emulatorstream-retrom)
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "== $*"; }

ACTION=${1:-}
[ -n "$ACTION" ] || { usage; exit 2; }
shift
while [ $# -gt 0 ]; do
    case "$1" in
        --version) VERSION=${2:?}; shift 2 ;;
        --archive) ARCHIVE=${2:?}; shift 2 ;;
        --data) DATA=${2:?}; shift 2 ;;
        --retrom-dir) RETROM_DIR=${2:?}; shift 2 ;;
        --service) SERVICE=${2:?}; shift 2 ;;
        --port) PORT=${2:?}; shift 2 ;;
        --dest) DEST=${2:?}; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option $1 (see --help)" ;;
    esac
done
VERSION=${VERSION#v}
case "$ACTION" in -h|--help|help) usage; exit 0 ;; esac

# ---------------------------------------------------------------- docker compose

if docker compose version >/dev/null 2>&1; then
    dc() { (cd "$RETROM_DIR" && docker compose "$@"); }
elif command -v docker-compose >/dev/null 2>&1; then
    dc() { (cd "$RETROM_DIR" && docker-compose "$@"); }
else
    die "docker compose not found"
fi

# Compose only reads the override that matches the main file's name
override_path() {
    if [ -f "$RETROM_DIR/docker-compose.yml" ]; then echo "$RETROM_DIR/docker-compose.override.yml"
    elif [ -f "$RETROM_DIR/docker-compose.yaml" ]; then echo "$RETROM_DIR/docker-compose.override.yaml"
    elif [ -f "$RETROM_DIR/compose.yaml" ]; then echo "$RETROM_DIR/compose.override.yaml"
    elif [ -f "$RETROM_DIR/compose.yml" ]; then echo "$RETROM_DIR/compose.override.yml"
    else die "no docker-compose.yml or compose.yaml in $RETROM_DIR (run this in Retrom's folder or use --retrom-dir)"
    fi
}

container() { dc ps -q "$SERVICE" 2>/dev/null | head -1; }

ours() { [ -f "$1" ] && head -1 "$1" | grep -qx "$MARKER"; }

mounted() {
    local c; c=$(container); [ -n "$c" ] || return 1
    docker inspect "$c" --format '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' | grep -qx "$1"
}

# "ours", "stock" or "down": what Retrom hands out as loader.js (its image has curl)
served() {
    local c body; c=$(container)
    [ -n "$c" ] || { echo down; return; }
    body=$(docker exec "$c" curl -fsS "http://127.0.0.1:$PORT/rest/public/emulator-js/data/loader.js" 2>/dev/null) || { echo down; return; }
    case "$body" in *EmulatorStream*) echo ours ;; *) echo stock ;; esac
}

# Retrom sets up its embedded database before it answers, which can take a while on a first start
wait_for() {
    local i
    for i in $(seq 1 300); do
        [ "$(served)" = "$1" ] && return 0
        sleep 2
    done
    die "Retrom did not serve the $1 player within 10 minutes (docker logs: cd $RETROM_DIR && docker compose logs $SERVICE)"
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

retrom_image() {
    local c img; c=$(container)
    if [ -n "$c" ]; then img=$(docker inspect "$c" --format '{{.Config.Image}}')
    else img=$(dc config --images "$SERVICE" 2>/dev/null | head -1); fi
    [ -n "$img" ] || die "can't find Retrom's image (is $SERVICE the right service?)"
    echo "$img"
}

extract() { # ARCHIVE DIR
    case "$1" in
        *.tgz|*.tar.gz) tar -xzf "$1" -C "$2" ;;
        *.zip)
            if command -v unzip >/dev/null 2>&1; then unzip -q "$1" -d "$2"
            elif command -v python3 >/dev/null 2>&1; then python3 -m zipfile -e "$1" "$2"
            else
                # no unzip or python3 here: busybox can do it
                docker run --rm -v "$(dirname "$(readlink -f "$1")"):/in:ro" -v "$2:/out" busybox:stable \
                    unzip -q "/in/$(basename "$1")" -d /out
            fi ;;
        *) die "don't know how to unpack $1 (zip or tgz)" ;;
    esac
}

# Fills $STAGE with the new data/ files; sets SRC_DESC and VER
stage_player() {
    STAGE="$DEST/data.new"
    rm -rf "$STAGE" "$DEST/unpack"; mkdir -p "$STAGE"
    if [ -n "$DATA" ]; then
        [ -f "$DATA/loader.js" ] || die "$DATA has no loader.js"
        cp -a "$DATA/." "$STAGE/"
        SRC_DESC="folder $DATA"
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
    VER=$(grep -o 'es_version *= *"[^"]*"' "$STAGE/emulator.min.js" 2>/dev/null | head -1 | sed 's/.*"\(.*\)"/\1/' || true)
    say "player: ${VER:-unknown version} from $SRC_DESC ($(find "$STAGE" -type f | wc -l) files)"
    # Older players miss the Retrom profile and the EmulatorJS 4.2 members Retrom's client reads (it exits at game start)
    if ! grep -q 'restoresByPath' "$STAGE/emulator.min.js"; then
        rm -rf "$STAGE"
        die "this player (${VER:-unknown}) is too old for Retrom: use a release newer than 0.7.1, or --data from a current checkout"
    fi
}

# New files into DEST/data in place: the bind mount follows the folder, so the folder itself must stay.
# DEST/data.prev keeps the set from before the last change as hard links for rollback.
apply_player() {
    mkdir -p "$DEST/data"
    rm -rf "$DEST/data.snap"
    cp -al "$DEST/data" "$DEST/data.snap"
    [ -f "$DEST/VERSION" ] && cp "$DEST/VERSION" "$DEST/data.snap.VERSION" || rm -f "$DEST/data.snap.VERSION"
    (cd "$STAGE" && find . -type d -print0) | (cd "$DEST/data" && xargs -0 -r mkdir -p)
    local changed=0
    # Unlink before copying so data.prev keeps the old file; unchanged files stay shared
    while IFS= read -r -d '' f; do
        cmp -s "$STAGE/$f" "$DEST/data/$f" 2>/dev/null && continue
        rm -f "$DEST/data/$f"; cp -a "$STAGE/$f" "$DEST/data/$f"; changed=$((changed + 1))
    done < <(cd "$STAGE" && find . -path ./local -prune -o -type f -print0)
    while IFS= read -r -d '' f; do
        [ -e "$STAGE/$f" ] || { rm -f "$DEST/data/$f"; changed=$((changed + 1)); }
    done < <(cd "$DEST/data" && find . -path ./local -prune -o -type f -print0)
    say "files changed: $changed"
    (cd "$DEST/data" && find . -mindepth 1 -type d -empty -delete)
    rm -rf "$STAGE"
    if [ "$changed" -gt 0 ]; then
        rm -rf "$DEST/data.prev"; mv "$DEST/data.snap" "$DEST/data.prev"
        if [ -f "$DEST/data.snap.VERSION" ]; then mv "$DEST/data.snap.VERSION" "$DEST/data.prev.VERSION"; else rm -f "$DEST/data.prev.VERSION"; fi
    else
        rm -rf "$DEST/data.snap" "$DEST/data.snap.VERSION"
    fi
    printf '%s\n%s\n' "${VER:-unknown}" "$SRC_DESC" > "$DEST/VERSION"
    say "files: $(find "$DEST/data" -type f | wc -l) in $DEST/data ($(du -sh "$DEST/data" | cut -f1))"
}

write_override() { # sets OVERRIDE_CHANGED
    local ov new
    OVERRIDE_CHANGED=0
    [ "${FOREIGN_OK:-0}" = 1 ] && return
    ov=$(override_path)
    new=$(cat <<EOF
$MARKER
# EmulatorStream.js replaces Retrom's EmulatorJS files (read-only). Undo: install.sh revert
services:
  $SERVICE:
    volumes:
      - $DEST/data:$TARGET:ro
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
    if [ -f "$ov" ] && ! ours "$ov" && grep -qF "$DEST/data:$TARGET" "$ov"; then
        FOREIGN_OK=1
        echo "note: $ov isn't ours but has our volume line; it stays as it is"
    elif [ -f "$ov" ] && ! ours "$ov"; then
        die "$ov exists and isn't ours. Add this line to its $SERVICE volumes by hand, then run this again:
      - $DEST/data:$TARGET:ro"
    fi
    [ -n "$(container)" ] || die "Retrom's $SERVICE container isn't running (cd $RETROM_DIR && docker compose up -d)"
    mkdir -p "$DEST"
}

do_install() {
    preflight
    stage_player
    apply_player
    write_override
    if [ "$OVERRIDE_CHANGED" = 1 ] || ! mounted "$TARGET"; then
        say "recreating $SERVICE"
        dc up -d "$SERVICE"
    fi
    wait_for ours
    say "done: Retrom serves EmulatorStream.js ${VER:-}"
}

do_rollback() {
    [ -f "$DEST/data.prev/loader.js" ] || die "nothing to roll back to ($DEST/data.prev has no player)"
    STAGE="$DEST/data.rollback"
    rm -rf "$STAGE"; cp -al "$DEST/data.prev" "$STAGE"
    VER=$(head -1 "$DEST/data.prev.VERSION" 2>/dev/null || echo unknown)
    SRC_DESC="rollback"
    [ -f "$DEST/data.prev.VERSION" ] && SRC_DESC=$(sed -n 2p "$DEST/data.prev.VERSION")
    apply_player
    say "rolled back to $VER"
}

do_revert() {
    local ov; ov=$(override_path)
    if ! [ -f "$ov" ]; then echo "no override: nothing to revert"; return; fi
    ours "$ov" || die "$ov isn't ours, not touching it: remove our volume line from it by hand, then: cd $RETROM_DIR && docker compose up -d $SERVICE"
    mkdir -p "$DEST/backup"
    mv "$ov" "$DEST/backup/$(basename "$ov").removed"
    dc up -d "$SERVICE"
    wait_for stock
    say "reverted: Retrom serves its own EmulatorJS again (our files stay in $DEST; delete that folder to remove them)"
}

do_status() {
    local ov
    ov=$(override_path)
    if ours "$ov"; then echo "override:     installed ($ov)"; elif [ -f "$ov" ]; then echo "override:     $ov exists, not ours"; else echo "override:     none"; fi
    mounted "$TARGET" && echo "player files: mounted from $DEST/data" || echo "player files: Retrom's own"
    echo "served:       $(served)"
    [ -f "$DEST/VERSION" ] && echo "installed:    $(head -1 "$DEST/VERSION") ($(sed -n 2p "$DEST/VERSION"))" || echo "installed:    nothing in $DEST"
    [ -f "$DEST/data.prev.VERSION" ] && echo "rollback to:  $(head -1 "$DEST/data.prev.VERSION")"
    [ -n "$(container)" ] && echo "image:        $(retrom_image)"
    return 0
}

case "$ACTION" in
    install|update) do_install ;;
    rollback) do_rollback ;;
    revert) do_revert ;;
    status) do_status ;;
    *) usage; exit 2 ;;
esac
