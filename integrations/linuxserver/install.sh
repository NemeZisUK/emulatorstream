#!/usr/bin/env bash
# EmulatorStream.js for linuxserver/emulatorjs (docker compose). Run on the machine that runs the container.
# Docs: integrations/linuxserver/README.md
set -euo pipefail

REPO=NemeZisUK/emulatorstream
MARKER="# emulatorstream-overlay"
TARGET=/emulatorjs/frontend/data
RECORD=/data/config/.emulatorstream.json

EJS_DIR=$(pwd)
DEST=/opt/emulatorstream-linuxserver
SERVICE=emulatorjs
CONTAINER=""
VERSION=latest
ARCHIVE=""
DATA=""
KEEP_CONFIGS=0
SYSTEMS=""

usage() {
    cat <<'EOF'
usage: install.sh ACTION [options]

actions:
  install    put EmulatorStream.js into the container (files + compose override) and switch the
             game lists from the built-in RetroArch player to it
  update     same as install; the container is only recreated when the override changed
  configs    only switch the game lists (run again after "Download default files" or a new system)
  rollback   go back to the EmulatorStream.js files from before the last install/update
  revert     take EmulatorStream.js out again: stock files, game lists switched back (our files kept)
  status     show what is installed, served and switched

where the player comes from (install/update; default = latest GitHub release):
  --version X.Y.Z    a release from github.com/NemeZisUK/emulatorstream (or "latest")
  --archive FILE     a release zip, or a .tgz of a data/ folder
  --data DIR         a data/ folder (for example a git checkout's data/ after npm run minify)

game lists:
  --keep-configs     don't touch the game lists (install/revert)
  --systems a,b      only these folders, for example segaMD,psx (default: every one we can play)

where the container is:
  --ejs-dir DIR      folder with the docker-compose.yml (default: the current folder)
  --service NAME     compose service (default emulatorjs)
  --container NAME   container name; for "configs" and "status" without compose (docker run)
  --dest DIR         where our files go (default /opt/emulatorstream-linuxserver)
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
        --keep-configs) KEEP_CONFIGS=1; shift ;;
        --systems) SYSTEMS=${2:?}; shift 2 ;;
        --ejs-dir) EJS_DIR=${2:?}; shift 2 ;;
        --service) SERVICE=${2:?}; shift 2 ;;
        --container) CONTAINER=${2:?}; shift 2 ;;
        --dest) DEST=${2:?}; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option $1 (see --help)" ;;
    esac
done
VERSION=${VERSION#v}
case "$ACTION" in -h|--help|help) usage; exit 0 ;; esac
command -v docker >/dev/null 2>&1 || die "docker not found"

# ---------------------------------------------------------------- docker compose

compose_ok() {
    [ -f "$EJS_DIR/docker-compose.yml" ] || [ -f "$EJS_DIR/docker-compose.yaml" ] || [ -f "$EJS_DIR/compose.yaml" ] || [ -f "$EJS_DIR/compose.yml" ]
}

if docker compose version >/dev/null 2>&1; then
    dc() { (cd "$EJS_DIR" && docker compose "$@"); }
elif command -v docker-compose >/dev/null 2>&1; then
    dc() { (cd "$EJS_DIR" && docker-compose "$@"); }
else
    dc() { die "docker compose not found"; }
fi

# Compose only reads the override that matches the main file's name
override_path() {
    if [ -f "$EJS_DIR/docker-compose.yml" ]; then echo "$EJS_DIR/docker-compose.override.yml"
    elif [ -f "$EJS_DIR/docker-compose.yaml" ]; then echo "$EJS_DIR/docker-compose.override.yaml"
    elif [ -f "$EJS_DIR/compose.yaml" ]; then echo "$EJS_DIR/compose.override.yaml"
    elif [ -f "$EJS_DIR/compose.yml" ]; then echo "$EJS_DIR/compose.override.yml"
    else die "no docker-compose.yml or compose.yaml in $EJS_DIR (run this in the container's folder or use --ejs-dir)"
    fi
}

container() {
    if [ -n "$CONTAINER" ]; then docker ps -q -f "name=^/${CONTAINER}\$" | head -1
    elif compose_ok; then dc ps -q "$SERVICE" 2>/dev/null | head -1
    fi
}

ours() { [ -f "$1" ] && head -1 "$1" | grep -qx "$MARKER"; }

mounted() {
    local c; c=$(container); [ -n "$c" ] || return 1
    docker inspect "$c" --format '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' | grep -qx "$1"
}

# "ours", "stock" or "down": what the frontend's nginx hands out as data/loader.js
served() {
    local c body; c=$(container)
    [ -n "$c" ] || { echo down; return; }
    body=$(docker exec "$c" curl -fsS "http://127.0.0.1/data/loader.js" 2>/dev/null) || { echo down; return; }
    case "$body" in *EmulatorStream*) echo ours ;; *) echo stock ;; esac
}

# The container starts IPFS and its services before nginx answers
wait_for() {
    local i
    for i in $(seq 1 90); do
        [ "$(served)" = "$1" ] && return 0
        sleep 2
    done
    die "the frontend did not serve the $1 player within 3 minutes (docker logs: cd $EJS_DIR && docker compose logs $SERVICE)"
}

# ---------------------------------------------------------------- game lists

# Runs in the container (its node), edits /data/config/<folder>.json in place so owners stay the same.
# MODE=switch: "libretro-*" emulators -> our system names, first original kept in RECORD.
# MODE=restore: values we set and nobody changed since go back. MODE=count: how many are ours.
configs_js() {
    cat <<'JS'
const fs = require("fs");
const path = require("path");
const MAP = { "3do": "3do", arcade: "mame2003_plus", atari2600: "atari2600", atari5200: "atari5200", atari7800: "atari7800",
    colecovision: "coleco", doom: "doom", gb: "gb", gba: "gba", gbc: "gb", jaguar: "jaguar", lynx: "lynx", msx: "msx", n64: "n64",
    nds: "nds", nes: "nes", ngp: "ngp", odyssey2: "odyssey2", pce: "pce", psx: "psx", sega32x: "sega32x",
    segaCD: "segaCD", segaGG: "segaGG", segaMD: "segaMD", segaMS: "segaMS", segaSaturn: "segaSaturn",
    segaSG: "genesis_plus_gx", snes: "snes", vb: "vb", vectrex: "vectrex", ws: "ws" };
const dir = "/data/config";
const recFile = process.env.RECORD;
const mode = process.env.MODE;
const only = (process.env.SYSTEMS || "").split(",").filter(Boolean);
if (!fs.existsSync(dir)) { console.log("no game lists yet (" + dir + ")"); process.exit(0); }
const rec = fs.existsSync(recFile) ? JSON.parse(fs.readFileSync(recFile, "utf8")) : {};
let changed = 0, ours = 0, skipped = [];
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort()) {
    const sys = path.basename(file, ".json");
    if (sys === "main" || (only.length && !only.includes(sys))) continue;
    const full = path.join(dir, file);
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(full, "utf8")); } catch (e) { skipped.push(file + " (not JSON)"); continue; }
    const spots = [["defaults", cfg.defaults]].concat(Object.entries(cfg.items || {}).map(([k, v]) => ["items." + k, v]));
    let dirty = false;
    for (const [key, obj] of spots) {
        if (!obj || typeof obj.emulator !== "string") continue;
        const id = sys + ":" + key;
        if (mode === "switch") {
            if (!obj.emulator.startsWith("libretro-")) { if (rec[id] && rec[id].to === obj.emulator) ours++; continue; }
            if (!MAP[sys]) { if (key === "defaults") skipped.push(sys + " (no web core here, stays on " + obj.emulator + ")"); continue; }
            if (!rec[id]) rec[id] = { from: obj.emulator, to: MAP[sys] };
            rec[id].to = MAP[sys];
            obj.emulator = MAP[sys]; dirty = true; changed++; ours++;
        } else if (rec[id]) {
            if (obj.emulator === rec[id].to) {
                ours++;
                if (mode === "restore") { obj.emulator = rec[id].from; dirty = true; changed++; delete rec[id]; }
            } else if (mode === "restore") {
                skipped.push(id + " (changed by hand since, left as " + obj.emulator + ")"); delete rec[id];
            }
        }
    }
    if (dirty) fs.writeFileSync(full, JSON.stringify(cfg, null, 2));
}
if (mode === "switch" || mode === "restore") {
    if (mode === "restore" && only.length === 0) for (const k of Object.keys(rec)) delete rec[k];
    if (Object.keys(rec).length) {
        const st = fs.statSync(dir);
        fs.writeFileSync(recFile, JSON.stringify(rec, null, 2));
        try { fs.chownSync(recFile, st.uid, st.gid); } catch (e) { /* not root */ }
    } else if (fs.existsSync(recFile)) fs.unlinkSync(recFile);
}
if (mode === "count") console.log(ours);
else console.log((mode === "switch" ? "switched " : "switched back ") + changed + " setting(s)" + (skipped.length ? "; skipped: " + skipped.join(", ") : ""));
JS
}

run_configs() { # MODE
    local c; c=$(container)
    [ -n "$c" ] || die "the container isn't running (cd $EJS_DIR && docker compose up -d)"
    configs_js | docker exec -i -e MODE="$1" -e RECORD="$RECORD" -e SYSTEMS="$SYSTEMS" "$c" node -
}

do_configs() {
    local out; out=$(run_configs switch)
    say "game lists: $out"
    say "games in switched lists now open in EmulatorStream.js; \"Add roms\" and rescans keep it"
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

ejs_image() {
    local c img; c=$(container)
    if [ -n "$c" ]; then img=$(docker inspect "$c" --format '{{.Config.Image}}')
    else img=$(dc config --images "$SERVICE" 2>/dev/null | head -1); fi
    [ -n "$img" ] || die "can't find the container's image (is $SERVICE the right service?)"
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
    # Older players miss the linuxserver profile: no auto start, a 45 px tall player and no game on a missing BIOS
    if ! grep -q 'optionalBios' "$STAGE/emulator.min.js"; then
        rm -rf "$STAGE"
        die "this player (${VER:-unknown}) is too old for linuxserver/emulatorjs: use a release newer than 0.7.1, or --data from a current checkout"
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
# EmulatorStream.js replaces the frontend's EmulatorJS files (read-only). Undo: install.sh revert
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
    [ -z "$CONTAINER" ] || die "install/update/revert need the compose folder (--ejs-dir), not --container"
    local ov; ov=$(override_path)
    FOREIGN_OK=0
    if [ -f "$ov" ] && ! ours "$ov" && grep -qF "$DEST/data:$TARGET" "$ov"; then
        FOREIGN_OK=1
        echo "note: $ov isn't ours but has our volume line; it stays as it is"
    elif [ -f "$ov" ] && ! ours "$ov"; then
        die "$ov exists and isn't ours. Add this line to its $SERVICE volumes by hand, then run this again:
      - $DEST/data:$TARGET:ro"
    fi
    [ -n "$(container)" ] || die "the $SERVICE container isn't running (cd $EJS_DIR && docker compose up -d)"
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
    say "done: the frontend serves EmulatorStream.js ${VER:-}"
    if [ "$KEEP_CONFIGS" = 1 ]; then say "game lists left as they are (--keep-configs)"; else do_configs; fi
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
    [ -z "$CONTAINER" ] || die "revert needs the compose folder (--ejs-dir), not --container"
    local ov; ov=$(override_path)
    if [ "$KEEP_CONFIGS" != 1 ] && [ -n "$(container)" ]; then
        say "game lists: $(run_configs restore)"
    fi
    if ! [ -f "$ov" ]; then echo "no override: nothing else to revert"; return; fi
    ours "$ov" || die "$ov isn't ours, not touching it: remove our volume line from it by hand, then: cd $EJS_DIR && docker compose up -d $SERVICE"
    mkdir -p "$DEST/backup"
    mv "$ov" "$DEST/backup/$(basename "$ov").removed"
    dc up -d "$SERVICE"
    wait_for stock
    say "reverted: the frontend serves its own EmulatorJS again (our files stay in $DEST; delete that folder to remove them)"
}

do_status() {
    local ov c
    if [ -z "$CONTAINER" ] && compose_ok; then
        ov=$(override_path)
        if ours "$ov"; then echo "override:     installed ($ov)"; elif [ -f "$ov" ]; then echo "override:     $ov exists, not ours"; else echo "override:     none"; fi
    fi
    mounted "$TARGET" && echo "player files: mounted from $(docker inspect "$(container)" --format "{{range .Mounts}}{{if eq .Destination \"$TARGET\"}}{{.Source}}{{end}}{{end}}")" || echo "player files: the image's own"
    echo "served:       $(served)"
    [ -f "$DEST/VERSION" ] && echo "installed:    $(head -1 "$DEST/VERSION") ($(sed -n 2p "$DEST/VERSION"))" || echo "installed:    nothing in $DEST"
    [ -f "$DEST/data.prev.VERSION" ] && echo "rollback to:  $(head -1 "$DEST/data.prev.VERSION")"
    c=$(container)
    if [ -n "$c" ]; then
        echo "game lists:   $(run_configs count) setting(s) switched to EmulatorStream.js"
        echo "image:        $(ejs_image)"
    fi
    return 0
}

case "$ACTION" in
    install|update) do_install ;;
    configs) do_configs ;;
    rollback) do_rollback ;;
    revert) do_revert ;;
    status) do_status ;;
    *) usage; exit 2 ;;
esac
