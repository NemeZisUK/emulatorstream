# EmulatorStream.js in linuxserver/emulatorjs

Replaces the EmulatorJS player in [linuxserver/emulatorjs](https://github.com/linuxserver/docker-emulatorjs) (the
self-hosted "EmulatorJS" container with the manager on port 3000 and the game menu on port 80) with EmulatorStream.js.
A compose override bind-mounts our player files over the frontend's EmulatorJS folder, read-only, and the game lists
are switched over to it. One command puts it in, one takes it out.

**Tested:** `lscr.io/linuxserver/emulatorjs:1.9.2-ls173` (built 2025-06-09, ships EmulatorJS 3.1.6), Docker Compose
v5.1.3, Debian 13, Edge, the current `main` of EmulatorStream.js, 2026-12-30. **Needs a release newer than 0.7.1**:
older players don't know this frontend, and the installer refuses them.

**The image is deprecated** (linuxserver stopped building it) and its `latest` tag no longer has an amd64 build: a fresh
`docker pull` of `latest` fails with "no matching manifest for linux/amd64". Existing installs keep working; for a new
one use the tag `1.9.2-ls173`.

## What you get

| | The frontend's own players | With EmulatorStream.js |
|---|---|---|
| Which player | most systems on its built-in RetroArch web player (`"emulator": "libretro-..."`), 3DO and 32X on EmulatorJS 3.1.6 | EmulatorStream.js for every system in the frontend, Doom included |
| Discs (CHD) | whole file downloaded | **streamed**: nginx answers `Range`, the game starts after a few hundred KB, **no copy kept** |
| Zips, cartridges | whole file | whole file (small), no copy kept |
| Saves and states | in the browser | in the browser, per game; save state slots with thumbnails |
| BIOS | the file the game list names (`user/<system>/bios/...`) | the same file when it's there; skipped when it's missing (the stock lists name one for every system), "BIOS missing" only where a core really needs one |
| Cores | RetroArch web builds from 2023-24 | current builds of 72 cores, no CDN calls |
| Gamepads, touch | its own touch pad for the RetroArch player | our pad layouts per system, touch pads for every system, keyboard/gamepad menu |

What doesn't change: the manager (port 3000), scanning, artwork, videos, the menu on port 80, ROM folders, profiles.

## How the switch works

The frontend picks a player from the `emulator` value in each system's game list (`/data/config/<system>.json`):
values starting with `libretro-` load its RetroArch web player, anything else loads EmulatorJS. The installer changes
`"emulator": "libretro-genesis_plus_gx"` to `"emulator": "segaMD"` and so on, the same edit the manager's own help page
describes for choosing EmulatorJS. It notes every value it changed in `/data/config/.emulatorstream.json`; `revert`
puts those back and leaves alone anything you changed by hand since. Rescans and "Add roms" keep the switch (they only
rewrite the game entries, not the defaults).

| Folder | Becomes | | Folder | Becomes |
|---|---|---|---|---|
| `arcade` | `mame2003_plus` (MAME 2003-Plus sets, as before) | | `segaSG` | `genesis_plus_gx` |
| `colecovision` | `coleco` | | `gbc` | `gb` |
| `doom` | `doom` (PrBoom, current libretro build) | | everything else | same name (`nes`, `psx`, `segaMD`, `n64`, ...) |

Systems you add later (for example after "Download default files"): run `install.sh configs` again.

## Install

On the machine that runs the container, in the folder with its `docker-compose.yml`, as root (or a user in the
`docker` group who can write to `/opt`):

```sh
curl -fsSLO https://raw.githubusercontent.com/NemeZisUK/emulatorstream/main/integrations/linuxserver/install.sh
sudo bash install.sh install
```

It downloads the latest release (`emulatorstream-data-<version>.zip`, about 375 MB), checks its SHA-256 against the
release notes, puts the files in `/opt/emulatorstream-linuxserver/data`, writes `docker-compose.override.yml` next to
the compose file, recreates the `emulatorjs` service, waits until the frontend serves our player, then switches the
game lists.

Options:

| Option | Default | |
|---|---|---|
| `--ejs-dir DIR` | current folder | folder with the `docker-compose.yml` (or `compose.yaml`) |
| `--service NAME` | `emulatorjs` | the service name in that file |
| `--container NAME` | | container name, for `configs` and `status` when you use `docker run` |
| `--dest DIR` | `/opt/emulatorstream-linuxserver` | where our files go |
| `--keep-configs` | | don't touch the game lists (`install`, `revert`) |
| `--systems a,b` | all | only these folders, e.g. `segaMD,psx` |
| `--version X.Y.Z` | latest | a specific release |
| `--archive FILE` | | a release zip you downloaded yourself (or a `.tgz` of a `data/` folder) |
| `--data DIR` | | a `data/` folder, e.g. from a git checkout after `npm run minify` |

Needs `bash`, `docker` with compose, `curl` or `wget`, `tar`, and `unzip` or `python3` (without either, a `busybox`
container unpacks the zip). The game lists are edited with the container's own `node`.

**Already have a `docker-compose.override.yml`?** The script never touches an override it didn't write. It stops and
prints the volume line to add to your service by hand:

```yaml
      - /opt/emulatorstream-linuxserver/data:/emulatorjs/frontend/data:ro
```

Then run `install` again to fetch the files and switch the lists (it still won't edit your override).

**Started with `docker run`?** Download a release zip, unpack its `data/` folder to
`/opt/emulatorstream-linuxserver/data`, add `-v /opt/emulatorstream-linuxserver/data:/emulatorjs/frontend/data:ro` to
your `docker run` line, recreate the container, then switch the lists with
`sudo bash install.sh configs --container emulatorjs` (your container's name).

## Update, roll back, remove

```sh
sudo bash install.sh update              # newest release; the container restarts only if the override changed
sudo bash install.sh update --version X.Y.Z
sudo bash install.sh configs             # switch lists added since
sudo bash install.sh rollback            # back to the files from before the last install/update
sudo bash install.sh revert              # stock players and game lists again; our files stay in /opt/emulatorstream-linuxserver
sudo bash install.sh status
```

`revert` switches the game lists back, moves the override to `/opt/emulatorstream-linuxserver/backup/` and recreates
the service. Every override the script replaces is backed up there first. To remove everything afterwards:
`sudo rm -rf /opt/emulatorstream-linuxserver`.

## Saves

Saves and states stay in the browser, as they did with the frontend's own players, so they belong to the browser and
the address you play from. Our player keeps them per game (a folder named after the game) in the browser's storage and
stores them when you leave the game (Back) and when the tab is hidden. Saves made with the RetroArch web player live
in that player's own storage and aren't moved over.

## HTTPS: needed for threaded cores

The frontend's nginx sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`,
but browsers only honour them over HTTPS (or on `localhost`). Over plain `http://` cores that need threads (PSP, Saturn
on YabaSanshiro, DOS) can't start and the player says so; none of the frontend's systems need them by default. Behind a
reverse proxy with HTTPS they work.

## Limits

- **Multi-disc games** named `<game>.disk1`, `.disk2` (the frontend's own scheme) weren't tested; single CHDs with
  their real extension were.
- **Doom add-ons** (PWADs such as No Rest for the Living or Sewers) need the game they add to. The player finds it in
  the add-on's own game list: full games there (an IWAD `.wad`, or a zip holding `DOOM2.WAD`, `TNT.WAD`,
  `HERETIC.WAD`, …) whose names say which game they are ("Doom II", "Plutonia", "Heretic"). It looks inside them by
  `Range` and downloads only the one the add-on needs. If the game isn't in that list, put its IWAD in
  `/data/doom/bios/` (for example `DOOM2.WAD`) and give the add-on's entry in `/data/config/doom.json` its own
  `"bios": "DOOM2.WAD"`.
- **Exit:** Back (browser or our Exit button) returns to the game list, as before. The frontend turns its own keyboard
  shortcuts off while a game runs.

## Why some of this was needed

The frontend was written for EmulatorJS 3.x: it puts the player in an unsized `<div>`, clicks 3.x's play button by
its old class name, clicks `[data-btn="fullscreen"]` at game start and calls the global `Module._cmd_savefiles()` when
you go back. The player recognises the frontend's game URLs (`user/<system>/roms/<file>`) and switches to its
`linuxserver` profile: it fills the window, starts on its own, answers those two calls, and skips a BIOS file that
isn't there instead of stopping with "Network Error".
