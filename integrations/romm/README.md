# EmulatorStream.js in RomM

Replaces the EmulatorJS player inside a [RomM](https://github.com/rommapp/romm) docker compose install with
EmulatorStream.js. RomM's image, database and library aren't changed: a compose override bind-mounts our player
files and our core table over RomM's, both read-only. One command puts it in, one takes it out.

**Tested:** RomM 5.5.2 (`rommapp/romm:5.5.2`), Docker Compose v5.1.3, Debian 13, EmulatorStream.js 0.7.0 and 0.7.1,
2026-12-29. Needs RomM 5.x (the core table lives in `backend/utils/emulatorjs_cores.py`).

## What you get

| | RomM's own player | With EmulatorStream.js |
|---|---|---|
| Discs (CHD, bin/cue, iso) | Whole image downloaded before start, kept in the browser | Streamed by HTTP Range, starts in seconds, no copy kept |
| Zips, 7z, RAR | Whole file | Members read on demand (seek index for compressed ones) |
| Saves and states | RomM's sync | **RomM's sync, unchanged** (DOS saves too) |
| Extra cores | | Neo Geo CD, Atari ST, X68000, MSX (bluemsx), Saturn (YabaSanshiro), CDTV, Intellivision, ZX81, Atari 8-bit, PICO-8, bsnes, Vectrex, Odyssey², Channel F, Pokémon Mini, Supervision, Mega Duck, Uzebox, SameBoy, Mesen, SAM Coupé, Enterprise, Thomson |
| BIOS | RomM firmware | RomM firmware, checked and renamed for the core; free BIOS used when there is none |

What doesn't change: RomM's pages, login, library, scans and save sync. Full details (RomM mode, limits):
[docs/romm.md](../../docs/romm.md).

## Install

On the machine that runs RomM's containers, as root (or a user in the `docker` group who can write to `/opt`):

```sh
curl -fsSLO https://raw.githubusercontent.com/NemeZisUK/emulatorstream/main/integrations/romm/install.sh
sudo bash install.sh install
```

It downloads the latest release (`emulatorstream-data-<version>.zip`, about 375 MB), checks its SHA-256 against the
release notes, puts the files in `/opt/emulatorstream/data`, builds the core table from **your** RomM image plus our
cores, writes `docker-compose.override.yml` next to RomM's compose file and recreates the `romm` service. It finishes
when RomM serves our player.

Options (all actions):

| Option | Default | |
|---|---|---|
| `--romm-dir DIR` | `/opt/romm` | folder with RomM's `docker-compose.yml` (or `compose.yaml`) |
| `--service NAME` | `romm` | RomM's service name in that file |
| `--dest DIR` | `/opt/emulatorstream` | where our files go |
| `--port N` | `8080` | port RomM's web server listens on inside the container |
| `--version X.Y.Z` | latest | a specific release |
| `--archive FILE` | | a release zip you downloaded yourself (or a `.tgz` of a `data/` folder) |
| `--data DIR` | | a `data/` folder, e.g. from a git checkout after `npm run minify` |

Needs `bash`, `docker` with compose, `curl` or `wget`, `tar`, and `unzip` or `python3` (without either, RomM's own
image unpacks the zip).

**Already have a `docker-compose.override.yml`?** The script never touches an override it didn't write. It stops and
prints the two volume lines to add to your `romm` service by hand:

```yaml
      - /opt/emulatorstream/data:/var/www/html/assets/emulatorjs/data:ro
      - /opt/emulatorstream/romm/emulatorjs_cores.py:/backend/utils/emulatorjs_cores.py:ro
```

Then run `install` again to fetch the files and build the table (it still won't edit your override).

## Update, roll back, remove

```sh
sudo bash install.sh update              # newest release; RomM restarts only if the core table changed
sudo bash install.sh update --version 0.7.0
sudo bash install.sh rollback            # back to the files (and core table) from before the last install/update
sudo bash install.sh revert              # RomM's own player and core table again; our files stay in /opt/emulatorstream
sudo bash install.sh status
```

**After upgrading RomM**, run `update`: the core table is built from RomM's image, so a new RomM may list new
platforms. `status` warns when RomM's image changed since the table was built.

**Your own files** go in `/opt/emulatorstream/data/local/` (RomM serves them at `/assets/emulatorjs/data/local/`):
`update` and `rollback` never remove anything there. Doom music packs live in `data/local/doom-music/` with a
`packs.json` ([docs/doom.md](../../docs/doom.md#music-packs)).

`revert` moves the override to `/opt/emulatorstream/backup/` and recreates `romm`. Every override the script replaces
is backed up there first. To remove everything afterwards: `sudo rm -rf /opt/emulatorstream`.

## Recommended: tell the proxy not to cache game data

Our block reads can't ask the browser not to cache, so have the reverse proxy in front of RomM send
`Cache-Control: no-store` on `/api/(roms|firmware)/*/content/`. Caddy and nginx snippets:
[docs/romm.md, "Reverse proxy"](../../docs/romm.md#reverse-proxy-do-not-cache-game-data).

## Optional: seek indexes and DOS launch hints

Big compressed games (DOSBox Pure CD images in zips, LZMA 7z, RAR5) start much faster with a seek index. RomM can't
serve files next to the rom, so a small container (`esindex`, node:22-alpine) builds and serves them, and also serves
DOS launch hints:

```sh
sudo bash install.sh esindex install --library /path/to/library/roms --network <your proxy's docker network>
sudo bash install.sh esindex prebuild dos     # optional: index a whole platform folder now
sudo bash install.sh esindex status
sudo bash install.sh esindex revert           # indexes stay in /opt/emulatorstream/idx
```

`--library` is the host folder RomM mounts as `/romm/library/roms`. The container joins the proxy's network as
`esindex:3000`. **The proxy route is a manual step**, and it must sit behind RomM's login (an index holds unpacked game
data): see [docs/romm.md, "Seek indexes"](../../docs/romm.md#seek-indexes-for-big-zipped-dos-games-optional). Launch
hints go in `/opt/emulatorstream/hints/` laid out like the library (e.g. `roms/dos/Game.zip.json`), then
`docker restart esindex`.

## From a Windows checkout (developers)

`tools/emulatorstream/romm/romm-overlay.ps1 install|sync|rollback|revert|status -Ssh <host>` packs the checkout's
`data/` and runs this script on the host over ssh. The `romm-esindex.ps1` script does the same for the index server.

## Limits

- An `.m3u` in RomM is a rom of its own without the disks it names, so m3u sets don't load; single disks do.
- RetroAchievements needs an RA proxy (`EJS_raProxy`), which RomM's page doesn't set: achievements are off in RomM.
- Atari ST IPF images play read-only.
- The overlay replaces the whole EmulatorJS folder; every core RomM lists is in our release (no CDN fallback).
