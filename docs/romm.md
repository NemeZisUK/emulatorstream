# EmulatorStream.js in RomM

RomM (5.x) ships upstream EmulatorJS for its in-browser player. EmulatorStream.js can replace it without changing
RomM's image or database: a docker compose override bind-mounts our `data/` folder over RomM's EmulatorJS files and
our core table over RomM's, both read-only. One command puts it in, one takes it out.

## What changes

| | RomM's own player | With EmulatorStream.js |
|---|---|---|
| Game files | Downloaded whole, kept in the browser cache (IndexedDB) | Read from RomM by HTTP Range as the core needs them, nothing kept |
| Discs (CHD, bin/cue, iso) | Whole image in RAM before start | Streamed, starts in seconds |
| DOS zips | Whole zip | Members read on demand (seek index if present) |
| Saves and states | RomM's sync | **RomM's sync, unchanged** (see below) |
| Extra cores | n/a | neocd (Neo Geo CD), hatari (Atari ST), px68k (X68000), bluemsx (MSX), yabasanshiro (Saturn), puae for CDTV |
| BIOS | RomM firmware | RomM firmware, checked and renamed for the core; free BIOS used when none is given |

## Install, update, revert

On the docker host: **[integrations/romm/install.sh](../integrations/romm/README.md)** (install, update, rollback,
revert, status; downloads a release or takes a local zip/folder):

```sh
curl -fsSLO https://raw.githubusercontent.com/NemeZisUK/emulatorstream/main/integrations/romm/install.sh
sudo bash install.sh install
```

From a Windows checkout with ssh access to the docker host (alias `docker` here), the same script runs on the host:

```powershell
npm run minify                                                     # fresh data/emulator.min.js
.\tools\emulatorstream\romm\romm-overlay.ps1 install  -Ssh docker  # this checkout's data/, core table, override
.\tools\emulatorstream\romm\romm-overlay.ps1 sync     -Ssh docker  # same; restarts RomM only if the table changed
.\tools\emulatorstream\romm\romm-overlay.ps1 rollback -Ssh docker
.\tools\emulatorstream\romm\romm-overlay.ps1 status   -Ssh docker
.\tools\emulatorstream\romm\romm-overlay.ps1 revert   -Ssh docker  # RomM's own player and core table again
```

Defaults: RomM compose folder `/opt/romm`, our files in `/opt/emulatorstream` (`--romm-dir`/`--dest`, or `-RommDir`/`-Dest`).

- The override (`docker-compose.override.yml`, or `compose.override.yaml` next to a `compose.yaml`) starts with
  `# emulatorstream-overlay`; an override that isn't ours is never touched. The script waits until RomM serves our
  `loader.js`.
- The core table is built from `utils/emulatorjs_cores.py` **in the RomM image** (not the running container), plus
  `tools/emulatorstream/romm/romm-cores.json` of the same release. Cores RomM already lists keep their order; ours are
  added after them, except a core written as `"^name"`, which becomes the platform's default (first) core (Doom:
  UZDoom first, PrBoom second). After a RomM upgrade, run `update` so the table is rebuilt from the new image.
- Files are updated in place (the bind mount is pinned to the folder); `data.prev` keeps the previous set as hard links
  for `rollback`.
- `revert` moves the override to `DEST/backup/` and recreates the romm service. Our files stay in `/opt/emulatorstream`.

## RomM mode (host profile)

The player detects RomM from the game URL (`/api/roms/<id>/content/…` with `EJS_gameID`), or from `EJS_host = "romm"`
(`EJS_host = "none"` turns detection off). In RomM mode:

- **Saves and states stay with RomM.** RomM's player syncs them through `/api/saves` and `/api/states` (devices,
  slots, snapshots, autosave). Our save store is set to `none` (save files live in memory for the visit and RomM moves
  them), our state slots and "auto save state" are hidden, and the browser state RomM's "Load latest state" button
  reads is left alone. RomM's handlers for Save State, Load State and Sync Save run exactly as with upstream.
- **DOS saves:** DOSBox Pure keeps game saves and the player's Auto Start choice (`AUTOBOOT.DBP`) in
  `DOSBox-pure/<name>.pure.zip`, not in the `.srm` RomM syncs, and RomM refuses a plain zip as a save. In RomM mode the
  `.srm` carries the zip behind an 8-byte `ESPURE1\n` header: refreshed from the zip whenever RomM asks for the save,
  unpacked back when RomM writes one. DOSBox Pure reads its save only when it mounts C:, before RomM restores saves
  (game start), so the player fetches the newest `dosbox_pure` save from the rom record and writes both files before
  the core starts. A different save picked in RomM while playing resets the core once so C: is mounted again (game
  files come back; DOSBox Pure reads `AUTOBOOT.DBP` only on the first boot).
- **Doom saves:** PrBoom writes one file per save slot (`PrBoom/<name>/prbmsav<n>.dsg`) and none at the save path RomM
  syncs. In RomM mode that save file carries every slot file behind an `ESDSG1\n` header (per file: name, size,
  bytes): rebuilt whenever RomM asks for the save, unpacked into the slot folder when RomM writes one. PrBoom reads
  the slots when you open Load Game, so no reset is needed. Unpacking never deletes slots the save doesn't have.
  UZDoom (the default Doom core) works the same way with its `uzdoom/savegames/*.zds` files.
- **Doom add-ons:** a PWAD (No Rest for the Living, Sewers, Master Levels...) needs its IWAD. The player loads every
  firmware file RomM has for the Doom platform, so an IWAD added there (for example `DOOM2.WAD`) is found; without one
  the player stops with "IWAD missing". Full games (a `.wad`, or a zip holding one) need nothing extra. A sound font
  (`.sf2`) added as Doom firmware is used by UZDoom's FluidSynth music option ([doom.md](doom.md)).
- **Threads:** RomM passes `EJS_threads = false` for every core except dosbox_pure/ppsspp/azahar. Games that cannot
  run without threads (Amiga CD32/CDTV, YabaSanshiro, UZDoom) still get them when the page is cross-origin isolated, which
  RomM's player page is.
- Explicit `EJS_saveStorage`, `EJS_storage`, `EJS_storageUrl`, `EJS_saveNotice`, `EJS_autoSaveState` from the page win.
- **Rom record:** the player reads `/api/roms/<id>` once (same origin) for the platform (Amiga CD32/CDTV need threads
  and their own BIOS rule; CDTV also gets `puae_model_cd=CDTV`) and `ra_hash`.
- **Firmware:** RomM's page passes one BIOS file at most (only when the platform has one, or the player picked one).
  When the BIOS check finds something missing, the player lists the platform's firmware (`/api/firmware?platform_id=`),
  keeps what the game's BIOS rule takes (e.g. X68000 IPL + CG ROM, the Neo Geo CDZ BIOS) and tries again; the free
  BIOS is the last fallback.
- BIOS files RomM sends into RetroArch's system folder (`EJS_externalFiles`, Amiga Kickstarts) are checked there and
  that folder stays the core's `system_directory`.

## Reverse proxy: do not cache game data

Our block reads use synchronous XHR, which can't ask the browser not to cache. Have the proxy in front of RomM send
`Cache-Control: no-store` on the content URLs, for example Caddy:

```caddy
@romdata path_regexp romdata ^/api/(roms|firmware)/[^/]+/content/
header @romdata {
	Cache-Control "no-store"
	defer
}
```

nginx:

```nginx
location ~ ^/api/(roms|firmware)/[^/]+/content/ {
    add_header Cache-Control "no-store" always;
    proxy_pass http://romm:8080;
}
```

RomM already answers Range requests on these URLs (206, strong ETag), so nothing else is needed.

## Seek indexes for big zipped DOS games (optional)

DOSBox Pure jumps around inside zipped CD images; without a seek index (`seek-index.md`) every forward jump inflates
everything before it (Full Throttle in RomM: 233 MB fetched before the game's menu, 11 MB with an index). RomM answers
any file name under `/content/` with the rom itself, so indexes can't sit next to the zip. Instead:

- The player (RomM mode) asks for `<origin>/emulatorstream/idx/<rom full_path>.esidx`, e.g.
  `/emulatorstream/idx/roms/dos/Full%20Throttle%20(1995).zip.esidx`, and never `<content URL>.esidx`. Multi-file roms and
  non-zip roms aren't looked up. `EJS_seekIndexBase` sets another base URL; `false` turns lookups off.
- `tools/emulatorstream/index-server.mjs` answers only those paths: 206 + Range for a ready index, 202 + progress while
  it builds one (the player shows "Preparing game for first play"), 404 when the zip has nothing to index. Game folder
  read only, indexes in their own folder.
- Install it as a container next to RomM (node:22-alpine, library mounted read only, indexes in `DEST/idx`), on the
  host with `sudo bash install.sh esindex install --library <dir> --network <net>` (also `prebuild <folder>`,
  `status`, `revert`), or from a Windows checkout:

```powershell
.\tools\emulatorstream\romm\romm-esindex.ps1 install -Ssh <docker host> -Library <RomM library roms folder> -Network <proxy's docker network>
.\tools\emulatorstream\romm\romm-esindex.ps1 prebuild -Ssh <docker host> -Folder dos   # optional: index a platform folder now
.\tools\emulatorstream\romm\romm-esindex.ps1 status -Ssh <docker host>
.\tools\emulatorstream\romm\romm-esindex.ps1 revert -Ssh <docker host>                 # indexes stay in DEST/idx
```

- Route it in the reverse proxy, **behind RomM's login** (an index holds decompressed game data), Caddy:

```caddy
@esindex path /emulatorstream/idx/* /emulatorstream/hints/*
handle @esindex {
	forward_auth romm:8080 {
		uri /api/users/me
	}
	reverse_proxy esindex:3000
}
handle {
	reverse_proxy romm:8080
}
```

Not signed in → RomM's 401 is passed through and nothing reaches the index server.

If the Caddyfile is bind-mounted as a single file, edit it in place (an editor that writes a new file, or `sed -i`,
leaves the container on the old copy), or reload from a copy: `docker cp Caddyfile caddy:/tmp/C && docker exec caddy
caddy reload --config /tmp/C --adapter caddyfile`.

### DOS launch hints

The same container serves launch hints ([dos-launch.md](dos-launch.md)) from `DEST/hints`, read only:
`/emulatorstream/hints/<rom full_path>.json`, e.g. `DEST/hints/roms/dos/Full Throttle (1995).zip.json`. A hint is
only served if it parses and has something usable left (problems go to `docker logs esindex`); anything else is a 404,
and the game starts with DOSBox Pure's start menu. Keep the hints in a local folder laid out like the library and push
them (replaces the whole folder, restarts the container):

```powershell
.\tools\emulatorstream\romm\romm-esindex.ps1 hints -Ssh <docker host> -HintsDir <local hints folder>
```

## Limits

- Atari ST IPF images play with Hatari's built-in decoder but are read-only: writes to the disk are lost
  ([ipf.md](ipf.md)).
- RomM lists an `.m3u` as its own rom, without the disks it names, so m3u sets don't load from RomM; single disks do.

- RetroAchievements needs a proxy for the RA API (`EJS_raProxy`); RomM's page doesn't set one, so achievements are
  off in RomM for now.
- Every core RomM lists must be in our `data/cores`; the overlay replaces the whole EmulatorJS folder and our build has
  no CDN fallback.
