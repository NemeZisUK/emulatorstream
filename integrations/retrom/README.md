# EmulatorStream.js in Retrom

Replaces the EmulatorJS player in [Retrom](https://github.com/JMBeresford/retrom)'s web client (in-browser play) with
EmulatorStream.js, for a Retrom server running in docker compose. Retrom's image, database and library aren't changed:
a compose override bind-mounts our player files over Retrom's EmulatorJS folder, read-only. One command puts it in,
one takes it out.

**Tested:** Retrom 0.8.4 (`ghcr.io/jmberesford/retrom-service:latest`, embedded database), Docker Compose v5.1.3,
Debian 13, Edge, the current `main` of EmulatorStream.js, 2026-12-30. **Needs a release newer than 0.7.1**: older
players lack what Retrom's web client reads, and the installer refuses them.

## What you get

| | Retrom's own player (EmulatorJS 4.2.3) | With EmulatorStream.js |
|---|---|---|
| Discs, zips | Whole file downloaded | Whole file downloaded (Retrom doesn't serve `Range` yet, see below), **no copy kept** |
| File names | the file id (`1`), so a CHD's save is `1.srm` | the real name and extension from Retrom (`Gex (USA).chd`) |
| Saves and states | Retrom's sync | **Retrom's sync, unchanged** (our own save store turns itself off); saves made with the old player are picked up |
| DOS (DOSBox Pure) | needs HTTPS | same; DOSBox Pure's start menu |
| Cores | Retrom's 42 built-in emulators | the same 42, newer builds; no CDN calls |
| BIOS | none passed by Retrom | none passed by Retrom; a clear "BIOS missing" where a core needs one (PS1 uses the built-in HLE BIOS) |

What doesn't change: Retrom's pages, library, emulator settings, its in-game menu (save/load state slots, cloud saves,
core options, controller bindings), play time.

The player recognises Retrom's game URLs (`/rest/file/<id>`) and switches to its Retrom profile: our save store, save
notice and auto state are off (Retrom syncs saves and states itself).

## Install

On the machine that runs Retrom's container, in the folder with Retrom's `docker-compose.yml`, as root (or a user in
the `docker` group who can write to `/opt`):

```sh
curl -fsSLO https://raw.githubusercontent.com/NemeZisUK/emulatorstream/main/integrations/retrom/install.sh
sudo bash install.sh install
```

It downloads the latest release (`emulatorstream-data-<version>.zip`, about 375 MB), checks its SHA-256 against the
release notes, puts the files in `/opt/emulatorstream-retrom/data`, writes `docker-compose.override.yml` next to
Retrom's compose file and recreates the `retrom` service. It finishes when Retrom serves our player.

Options (all actions):

| Option | Default | |
|---|---|---|
| `--retrom-dir DIR` | current folder | folder with Retrom's `docker-compose.yml` (or `compose.yaml`) |
| `--service NAME` | `retrom` | Retrom's service name in that file |
| `--dest DIR` | `/opt/emulatorstream-retrom` | where our files go |
| `--port N` | `5101` | port Retrom's server listens on inside the container |
| `--version X.Y.Z` | latest | a specific release |
| `--archive FILE` | | a release zip you downloaded yourself (or a `.tgz` of a `data/` folder) |
| `--data DIR` | | a `data/` folder, e.g. from a git checkout after `npm run minify` |

Needs `bash`, `docker` with compose, `curl` or `wget`, `tar`, and `unzip` or `python3` (without either, a `busybox`
container unpacks the zip).

**Already have a `docker-compose.override.yml`?** The script never touches an override it didn't write. It stops and
prints the volume line to add to your `retrom` service by hand:

```yaml
      - /opt/emulatorstream-retrom/data:/app/data/public/emulator-js/data:ro
```

Then run `install` again to fetch the files (it still won't edit your override).

Retrom's entrypoint runs a recursive `chown` over `/app/data` at start and prints a "Read-only file system" line for
each of our files. That's harmless: the files only need to be readable.

## Update, roll back, remove

```sh
sudo bash install.sh update              # newest release; Retrom restarts only if the override changed
sudo bash install.sh update --version X.Y.Z
sudo bash install.sh rollback            # back to the files from before the last install/update
sudo bash install.sh revert              # Retrom's own player again; our files stay in /opt/emulatorstream-retrom
sudo bash install.sh status
```

`revert` moves the override to `/opt/emulatorstream-retrom/backup/` and recreates the service. Every override the
script replaces is backed up there first. To remove everything afterwards: `sudo rm -rf /opt/emulatorstream-retrom`.

**Updating Retrom itself:** if a new Retrom pins a different EmulatorJS version (0.8.4 pins 4.2.3), it deletes and
re-downloads its `emulator-js` folder at start. With our folder mounted inside it, that fails and the Retrom container
exits ("EmulatorJS version mismatch" then a panic in its log). Run `install.sh revert` before updating Retrom and
`install.sh install` after. If it already happened: `install.sh revert` brings Retrom back up (it re-downloads its
player), then `install.sh install`.

Without Docker (Retrom server installed another way): copy the release zip's `data/` folder over
`<Retrom data dir>/public/emulator-js/data/` (keep a copy of the old one to go back). Leave
`public/emulator-js/package.json` as it is: Retrom re-downloads its player when that file's version changes.

## Saves

Retrom keeps the path a save was uploaded from and restores it by writing the file back to that path. Our player keeps
saves in a per-game folder (`/data/saves/game<id>-<hash>/<core>/`), Retrom's old player in `/data/saves/<core>/`. A
save made with the old player is still restored: the player copies it to where the core looks when Retrom loads it.
The next upload stores it under the new path, and Retrom keeps the old file as a backup.

Going back to Retrom's own player: saves made with ours for zipped cartridges have the same file name and load; for a
single-file game (a CHD, an `.md`) ours is named after the game (`Gex (USA).srm`) and the old player looks for the file
id (`1.srm`), so restore the backup from before the switch (Retrom's menu → Cloud Save Backups) or rename it.

## HTTPS: needed for DOS, PSP and other threaded cores

Retrom sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` on every
response, but browsers only honour them over HTTPS (or on `localhost`). On a plain `http://` address the page isn't
isolated, Retrom passes `EJS_threads = false`, and cores that need threads (DOSBox Pure, PPSSPP, PUAE for CD32/CDTV,
YabaSanshiro) can't start: the player says so instead of hanging. Put Retrom behind a reverse proxy with HTTPS (Caddy,
nginx, Traefik) and they work. Everything else plays over plain HTTP.

## Limits (Retrom's side)

- **No streaming yet.** Retrom's `/rest/file/<id>` route streams the whole file with status 200 and no `Range`, so
  discs load whole before they start (and bigger than the memory budget refuse with a message). Serving that route
  through `tower_http`'s `ServeFile`, as Retrom already does for its public folder, would add `Range` and the same
  player would stream with no other change.
- **One file per launch.** Retrom passes one file (the game's default file). Cue/bin sets and multi-disc games need
  every file: a single CHD per game works best.
- **DOS:** DOSBox Pure starts on its own start menu. Retrom has no place for our launch hints or seek indexes.
- Retrom's web client launches its 42 built-in emulators. Our extra cores (Neo Geo CD, Atari ST, X68000, Saturn
  (YabaSanshiro), Intellivision, PICO-8 and more) are in the files but Retrom doesn't offer them.
- Retrom has no BIOS setting for in-browser play, so cores that need a real BIOS (Mega CD, PC Engine CD, 3DO, Saturn,
  Neo Geo CD) say "BIOS missing".
- **Doom add-ons** (PWADs such as No Rest for the Living) can't get their IWAD here: Retrom's files have no `Range`
  and no BIOS setting, so the player has nowhere to find Doom II. Full games (an IWAD, or a zip holding one) work, and
  so does an add-on zipped together with its IWAD.

## Why some of this was needed

Retrom's web client was written for EmulatorJS 4.2.3 and reads some of its internals: the control menu rows (to
label its binding screen), `settings`, `changeSettingOption()`. EmulatorJS 4.3 moved those to
`EJS_emulator.frontend`, and its canvas got `z-index: 1`, which covered Retrom's in-game Menu button. Our player
forwards the old names and keeps its layers inside its own element, so Retrom works unchanged
([embedding.md](../../docs/embedding.md#hosts-written-for-emulatorjs-42)).

Details from the test install: [frontends.md](../../docs/frontends.md#retrom).
