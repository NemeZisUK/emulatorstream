#!/bin/bash
# Seek index server for a RomM install (docs/romm.md "Seek indexes for big DOS games"), run on the docker host.
# romm-esindex.sh install|revert|status|prebuild DEST LIBRARY NETWORK APP_TGZ
#   DEST     folder for the app, compose file, indexes (DEST/idx) and DOS launch hints (DEST/hints, read only to the app)
#   LIBRARY  host folder RomM mounts as /romm/library/roms (read only here too)
#   NETWORK  docker network the reverse proxy is on (container name esindex, port 3000)
set -euo pipefail
action=$1 dest=$2 library=$3 network=$4 tgz=${5:-}
dir="$dest/esindex"
marker="# emulatorstream-esindex"

compose() { docker compose -f "$dir/compose.yml" "$@"; }

case "$action" in
install)
    [ -d "$library" ] || { echo "library folder $library not found"; exit 1; }
    docker network inspect "$network" >/dev/null 2>&1 || { echo "docker network $network not found"; exit 1; }
    if [ -f "$dir/compose.yml" ] && ! grep -q "$marker" "$dir/compose.yml"; then echo "$dir/compose.yml isn't ours, not touching it"; exit 1; fi
    mkdir -p "$dir/app" "$dest/idx" "$dest/hints"
    rm -rf "$dir/app.new" && mkdir "$dir/app.new"
    tar -xzf "$tgz" -C "$dir/app.new" && rm -f "$tgz"
    rm -rf "$dir/app" && mv "$dir/app.new" "$dir/app"
    chown -R 1000:1000 "$dest/idx"
    cat > "$dir/compose.yml" <<EOF
$marker (written by romm-esindex.sh; remove with: romm-esindex.ps1 revert)
services:
  esindex:
    image: node:22-alpine
    container_name: esindex
    restart: unless-stopped
    user: "1000:1000"
    working_dir: /app
    command: ["node", "tools/emulatorstream/index-server.mjs", "--games", "/library", "--index-dir", "/idx", "--host", "0.0.0.0", "--port", "3000", "--hints-dir", "/hints"]
    volumes:
      - ./app:/app:ro
      - $library:/library/roms:ro
      - $dest/idx:/idx
      - $dest/hints:/hints:ro
    networks: [proxy]
networks:
  proxy:
    name: $network
    external: true
EOF
    compose up -d --force-recreate
    for i in $(seq 1 20); do
        if docker logs esindex 2>&1 | grep -q "index server:"; then docker logs esindex 2>&1 | tail -1; exit 0; fi
        sleep 1
    done
    echo "esindex didn't start:"; docker logs esindex 2>&1 | tail -20; exit 1
    ;;
revert)
    if [ -f "$dir/compose.yml" ]; then
        grep -q "$marker" "$dir/compose.yml" || { echo "$dir/compose.yml isn't ours, not touching it"; exit 1; }
        compose down
        rm -rf "$dir"
        echo "esindex removed (indexes kept in $dest/idx, hints in $dest/hints; delete those folders to drop them)"
    else
        echo "esindex not installed"
    fi
    ;;
status)
    docker ps --filter name=^esindex$ --format 'container: {{.Names}} {{.Status}}' | grep . || echo "container: not running"
    echo "indexes: $(find "$dest/idx" -name '*.esidx' 2>/dev/null | wc -l) built, $(find "$dest/idx" -name '*.esidx.none' 2>/dev/null | wc -l) with nothing to index, $(du -sh "$dest/idx" 2>/dev/null | cut -f1)"
    echo "hints: $(find "$dest/hints" -name '*.zip.json' 2>/dev/null | wc -l)"
    ;;
hints)
    # Replace DEST/hints with the folder packed in $tgz (paths inside = library paths, e.g. roms/dos/Game.zip.json)
    [ -d "$dest/hints" ] || { echo "esindex not installed ($dest/hints missing)"; exit 1; }
    rm -rf "$dest/hints.new" && mkdir "$dest/hints.new"
    tar -xzf "$tgz" -C "$dest/hints.new" && rm -f "$tgz"
    find "$dest/hints.new" -type f ! -name '*.zip.json' -delete
    chown -R 1000:1000 "$dest/hints.new"
    rm -rf "$dest/hints.old" && mv "$dest/hints" "$dest/hints.old" && mv "$dest/hints.new" "$dest/hints" && rm -rf "$dest/hints.old"
    docker restart esindex >/dev/null
    echo "hints: $(find "$dest/hints" -name '*.zip.json' | wc -l) installed"
    ;;
prebuild)
    # Index every zip, 7z and RAR in a library folder now (sub folder of LIBRARY given in $tgz's place), skipping fresh ones
    sub=${tgz:-}
    docker exec esindex node tools/emulatorstream/seekindex.mjs build-all "/library/roms/$sub" --out-dir "/idx/roms/$sub"
    ;;
*) echo "unknown action $action"; exit 2 ;;
esac
