#!/bin/bash
# EmulatorStream.js overlay for a RomM docker compose install. Runs on the docker host.
# usage: romm-overlay.sh install|sync|revert|status ROMM_DIR DEST [ARCHIVE]
#   install  copy the files in ARCHIVE to DEST/data, build the core table (/tmp/romm-cores.json + merge script),
#            add the compose override, recreate the romm service
#   sync     copy the files in ARCHIVE to DEST/data (no restart; the bind mount sees them at once; core table unchanged)
#   revert   remove the compose override and recreate the romm service (RomM's own player again)
#   status   show what is active
set -euo pipefail
ACTION=${1:?action}; ROMM_DIR=${2:?romm dir}; DEST=${3:?dest dir}; ARCHIVE=${4:-}
OVERRIDE="$ROMM_DIR/docker-compose.override.yml"
MARKER="# emulatorstream-overlay"
TARGET=/var/www/html/assets/emulatorjs/data
SERVICE=romm
URL=http://127.0.0.1:8080/assets/emulatorjs/data/loader.js

ours() { [ -f "$OVERRIDE" ] && head -1 "$OVERRIDE" | grep -qx "$MARKER"; }

served() { curl -fsS --max-time 5 "$URL" 2>/dev/null | grep -q "EmulatorStream" && echo ours || echo stock; }

wait_for() {
    for _ in $(seq 1 60); do
        if curl -fsS --max-time 5 -o /dev/null "$URL" 2>/dev/null; then
            [ "$(served)" = "$1" ] && return 0
        fi
        sleep 2
    done
    echo "ERROR: RomM did not serve the $1 player within 120 s" >&2
    return 1
}

sync_files() {
    [ -n "$ARCHIVE" ] && [ -f "$ARCHIVE" ] || { echo "ERROR: archive missing: $ARCHIVE" >&2; exit 1; }
    mkdir -p "$DEST/data"
    rm -rf "$DEST/data.new"; mkdir "$DEST/data.new"
    tar -xzf "$ARCHIVE" -C "$DEST/data.new"
    [ -f "$DEST/data.new/loader.js" ] && [ -f "$DEST/data.new/emulator.min.js" ] || { echo "ERROR: archive has no loader.js/emulator.min.js" >&2; exit 1; }
    # Update in place: the bind mount is pinned to the directory, so it must not be replaced
    (cd "$DEST/data.new" && find . -type d -print0) | (cd "$DEST/data" && xargs -0 -r mkdir -p)
    cp -a "$DEST/data.new/." "$DEST/data/"
    (cd "$DEST/data" && find . -type f -print0) | while IFS= read -r -d '' f; do
        [ -e "$DEST/data.new/$f" ] || rm -f "$DEST/data/$f"
    done
    (cd "$DEST/data" && find . -mindepth 1 -type d -empty -delete)
    rm -rf "$DEST/data.new" "$ARCHIVE"
    echo "files: $(find "$DEST/data" -type f | wc -l) in $DEST/data ($(du -sh "$DEST/data" | cut -f1))"
}

# RomM's core table from the image (not the running container, which may already see our copy) plus our cores
build_cores() {
    local add=/tmp/romm-cores.json merge=/tmp/romm-cores-merge.py image
    [ -f "$add" ] && [ -f "$merge" ] || { echo "core table: no additions given, RomM's own table stays"; return 1; }
    image=$(docker inspect "$SERVICE" --format '{{.Config.Image}}')
    mkdir -p "$DEST/romm"
    mv "$add" "$merge" "$DEST/romm/"
    docker run --rm --entrypoint cat "$image" "$CORES_PY" > "$DEST/romm/emulatorjs_cores.base.py"
    docker run --rm -v "$DEST/romm:/w" --entrypoint python3 "$image" /w/romm-cores-merge.py \
        /w/emulatorjs_cores.base.py /w/romm-cores.json /w/emulatorjs_cores.py
    python_ok=$(docker run --rm -v "$DEST/romm:/w:ro" --entrypoint python3 "$image" -c \
        "import runpy; t = runpy.run_path('/w/emulatorjs_cores.py'); print(len(t['EJS_CORES_BY_PLATFORM']))")
    echo "core table: $python_ok platforms ($image)"
}
CORES_PY=/backend/utils/emulatorjs_cores.py

case "$ACTION" in
install)
    if [ -f "$OVERRIDE" ] && ! ours; then
        echo "ERROR: $OVERRIDE exists and is not ours; merge the volume line by hand" >&2; exit 1
    fi
    sync_files
    CORES_LINE=""
    if build_cores; then CORES_LINE="      - $DEST/romm/emulatorjs_cores.py:$CORES_PY:ro"; fi
    cat > "$OVERRIDE" <<EOF
$MARKER
# EmulatorStream.js replaces RomM's EmulatorJS files and core table (read-only). Undo: romm-overlay revert
services:
  $SERVICE:
    volumes:
      - $DEST/data:$TARGET:ro
$CORES_LINE
EOF
    (cd "$ROMM_DIR" && docker compose up -d "$SERVICE")
    wait_for ours
    echo "installed: RomM now serves EmulatorStream.js"
    ;;
sync)
    sync_files
    ours && echo "overlay active: RomM serves the new files now" || echo "overlay not installed: files staged only"
    ;;
revert)
    if ! [ -f "$OVERRIDE" ]; then echo "no override: nothing to revert"; exit 0; fi
    ours || { echo "ERROR: $OVERRIDE is not ours, not touching it" >&2; exit 1; }
    mv "$OVERRIDE" "$DEST/override.removed.yml" 2>/dev/null || rm -f "$OVERRIDE"
    (cd "$ROMM_DIR" && docker compose up -d "$SERVICE")
    wait_for stock
    echo "reverted: RomM serves its own EmulatorJS again (files kept in $DEST/data)"
    ;;
status)
    if ours; then echo "override: installed ($OVERRIDE)"; else echo "override: none"; fi
    if docker inspect "$SERVICE" --format '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' 2>/dev/null | grep -qx "$TARGET"; then
        echo "container: overlay mounted"
    else
        echo "container: no overlay mount"
    fi
    if docker inspect "$SERVICE" --format '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' 2>/dev/null | grep -qx "$CORES_PY"; then
        echo "core table: ours mounted"
    else
        echo "core table: RomM's own"
    fi
    echo "served player: $(served)"
    [ -d "$DEST/data" ] && echo "staged files: $(find "$DEST/data" -type f | wc -l) in $DEST/data" || echo "staged files: none"
    ;;
*) echo "unknown action: $ACTION" >&2; exit 2 ;;
esac
