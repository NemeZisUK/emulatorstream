# EmulatorStream.js in Gaseous Server

Replaces the EmulatorJS player inside a [Gaseous Server](https://github.com/gaseous-project/gaseous-server) docker
compose install with EmulatorStream.js. Gaseous's image, database and library aren't changed: a compose override
bind-mounts our player files over Gaseous's EmulatorJS folder, read-only. One command puts it in, one takes it out.

**Tested:** Gaseous Server 2.0.1 (`gaseousgames/gaseousserver:v2.0.1-embeddeddb`), Docker Compose v5.1.3, Debian 13,
EmulatorStream.js 0.7.1 and the current `main`, Edge, 2026-12-30.

## What you get

| | Gaseous's own player | With EmulatorStream.js |
|---|---|---|
| Discs, zips, 7z | Whole file downloaded, then kept in the browser | Whole file downloaded (Gaseous doesn't serve `Range` yet, see below), **no copy kept** |
| Saves and states | Gaseous's sync | **Gaseous's sync, unchanged** (our own save store turns itself off) |
| DOS (DOSBox Pure) | Gaseous's `BOOTUP.BAT` per game | Same; needs HTTPS (see below) |
| Extra cores | | in the files, but Gaseous only offers the cores in its platform map (see "Extra cores") |
| BIOS | Gaseous firmware | Gaseous firmware, checked and renamed for the core; free BIOS used when there is none |

What doesn't change: Gaseous's pages, login, library, imports, save and state sync, screenshots.

The player recognises Gaseous's game URLs (`/api/v1.1/Games/<id>/roms/<id>/<file>`) and switches to its Gaseous
profile: our save store, save notice and auto state are off (Gaseous syncs saves and states itself), and threads are
chosen per game when the page is cross-origin isolated (see "HTTPS").

## Install

On the machine that runs Gaseous's containers, in the folder with Gaseous's `docker-compose.yml`, as root (or a user
in the `docker` group who can write to `/opt`):

```sh
curl -fsSLO https://raw.githubusercontent.com/NemeZisUK/emulatorstream/main/integrations/gaseous/install.sh
sudo bash install.sh install
```

It downloads the latest release (`emulatorstream-data-<version>.zip`, about 375 MB), checks its SHA-256 against the
release notes, puts the files in `/opt/emulatorstream-gaseous/data`, writes `docker-compose.override.yml` next to
Gaseous's compose file and recreates the `gaseous-server` service. It finishes when Gaseous serves our player.

Options (all actions):

| Option | Default | |
|---|---|---|
| `--gaseous-dir DIR` | current folder | folder with Gaseous's `docker-compose.yml` (or `compose.yaml`) |
| `--service NAME` | `gaseous-server` | Gaseous's service name in that file |
| `--dest DIR` | `/opt/emulatorstream-gaseous` | where our files go |
| `--port N` | `80` | port Gaseous listens on inside the container |
| `--version X.Y.Z` | latest | a specific release |
| `--archive FILE` | | a release zip you downloaded yourself (or a `.tgz` of a `data/` folder) |
| `--data DIR` | | a `data/` folder, e.g. from a git checkout after `npm run minify` |

Needs `bash`, `docker` with compose, `curl` or `wget`, `tar`, and `unzip` or `python3` (without either, a `busybox`
container unpacks the zip).

**Already have a `docker-compose.override.yml`?** The script never touches an override it didn't write. It stops and
prints the volume line to add to your `gaseous-server` service by hand:

```yaml
      - /opt/emulatorstream-gaseous/data:/App/wwwroot/emulators/EmulatorJS/data:ro
```

Then run `install` again to fetch the files (it still won't edit your override).

At start Gaseous's entrypoint runs `chown -R` over `/App` and prints one "Read-only file system" line for every file
of ours. That's harmless: the files only need to be readable.

## Update, roll back, remove

```sh
sudo bash install.sh update              # newest release; Gaseous restarts only if the override changed
sudo bash install.sh update --version 0.7.1
sudo bash install.sh rollback            # back to the files from before the last install/update
sudo bash install.sh revert              # Gaseous's own player again; our files stay in /opt/emulatorstream-gaseous
sudo bash install.sh status
```

`revert` moves the override to `/opt/emulatorstream-gaseous/backup/` and recreates the service. Every override the
script replaces is backed up there first. To remove everything afterwards: `sudo rm -rf /opt/emulatorstream-gaseous`.

Without Docker (Gaseous installed from source or the Windows build): copy the release zip's `data/` folder over
`wwwroot/emulators/EmulatorJS/data/` in Gaseous's install folder (keep a copy of the old one to go back).

## HTTPS: needed for DOS, PSP and other threaded cores

Gaseous 2.x sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on its
emulator page, but browsers only honour them over HTTPS (or on `localhost`). On a plain `http://` address the page
isn't isolated, so cores that need threads (DOSBox Pure, PPSSPP, PUAE for CD32/CDTV, YabaSanshiro) can't start: the
player says so instead of hanging. Put Gaseous behind a reverse proxy with HTTPS (Caddy, nginx, Traefik) and they
work. Everything else plays over plain HTTP.

Gaseous decides threads from `cores/cores.json`, which our release doesn't ship, so it always passes
`EJS_threads = false`; the Gaseous profile overrides that per game when the page is isolated.

## DOS games

Gaseous starts DOSBox Pure on `/BOOTUP.BAT`, the per-game boot file you edit in Gaseous (game page → emulator
configuration). It isn't our launch hint system: `.json` launch hints and `.dosc` overlays don't apply under Gaseous.
Our player leaves the game zip under its own name, which is on Gaseous's skip list, so Gaseous's file sync uploads only
what the game writes, not the game.

## Extra cores

Our release has cores Gaseous's platform map doesn't list (Neo Geo CD, Atari ST, X68000, Saturn (YabaSanshiro),
Intellivision, ZX81, Atari 8-bit, PICO-8, Vectrex, SAM Coupé, Enterprise, Thomson and more; full list in the main
README). Gaseous only offers the cores in its platform map. An admin can add one under Settings → Platform Mapping →
the platform → web emulator core (core name as in our `data/cores/`, e.g. `px68k`, `hatari`, `neocd`).

## Limits (Gaseous's side)

- **No streaming yet.** Gaseous serves game files with a plain `FileStream` (no `Range`), so discs load whole before
  they start. With `Range` support in Gaseous's `GamesController` (game file and rom group routes), the same player
  would stream them with no other change.
- **PS1 saves don't sync in Gaseous 2.0.1.** Its upload builds the base64 with `String.fromCharCode(...saveFile)`; a
  128 KB memory card is more arguments than the browser allows ("Maximum call stack size exceeded"). Same with stock
  EmulatorJS. Smaller saves (cartridge SRAM) sync fine.
- Gaseous names the core in the launch link, so a core missing from the platform map can't be picked per game.
- Gaseous 2.0.1's platform map offers 50 EmulatorJS cores; our release has 48 of them. The other two,
  `mednafen_psx` (PlayStation) and `genesis_plus_gx_wide` (Mega Drive, Sega CD, Game Gear), aren't in upstream
  EmulatorJS's builds either: pick `pcsx_rearmed`, `mednafen_psx_hw` or `genesis_plus_gx` for those platforms.
- **Doom add-ons** (PWADs such as No Rest for the Living) don't find their IWAD by themselves here. Gaseous's game
  files have no `Range`, so the player can't look inside the other games, and Gaseous has no Doom platform (map one to
  the `doom` core under Platform Mapping, as in "Extra cores"). What works: full games (an IWAD, or a zip holding
  one), and an add-on zipped together with its IWAD. Gaseous's firmware for the platform reaches the player as its
  BIOS, which is where the player also looks for an IWAD; whether Gaseous accepts an IWAD as firmware is untested.
