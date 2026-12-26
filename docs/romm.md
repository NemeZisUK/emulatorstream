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

From the repo root on a machine with ssh access to the docker host (the ssh alias is `docker` here):

```powershell
npm run minify                                                    # fresh data/emulator.min.js
.\tools\emulatorstream\romm\romm-overlay.ps1 install -Ssh docker  # copy files, core table, override, recreate romm
.\tools\emulatorstream\romm\romm-overlay.ps1 sync    -Ssh docker  # new data/ files only, no restart
.\tools\emulatorstream\romm\romm-overlay.ps1 status  -Ssh docker
.\tools\emulatorstream\romm\romm-overlay.ps1 revert  -Ssh docker  # RomM's own player and core table again
```

Defaults: RomM compose folder `/opt/romm`, our files in `/opt/emulatorstream` (`-RommDir`, `-Dest`).

- `install` writes `docker-compose.override.yml` (first line `# emulatorstream-overlay`; an override that isn't ours
  is never touched) and runs `docker compose up -d romm`. It waits until RomM serves our `loader.js`.
- The core table is built at install time from `utils/emulatorjs_cores.py` **in the RomM image** (not the running
  container), plus `tools/emulatorstream/romm/romm-cores.json`. Cores RomM already lists keep their order; ours are
  added after them. After a RomM upgrade, run `install` again so the table is rebuilt from the new image.
- `sync` updates the files in place (the bind mount is pinned to the folder). The core table needs `install`.
- `revert` removes the override and recreates the romm service. Our files stay in `/opt/emulatorstream`.

## RomM mode (host profile)

The player detects RomM from the game URL (`/api/roms/<id>/content/…` with `EJS_gameID`), or from `EJS_host = "romm"`
(`EJS_host = "none"` turns detection off). In RomM mode:

- **Saves and states stay with RomM.** RomM's player syncs them through `/api/saves` and `/api/states` (devices,
  slots, snapshots, autosave). Our save store is set to `none` (save files live in memory for the visit and RomM moves
  them), our state slots and "auto save state" are hidden, and the browser state RomM's "Load latest state" button
  reads is left alone. RomM's handlers for Save State, Load State and Sync Save run exactly as with upstream.
- **Threads:** RomM passes `EJS_threads = false` for every core except dosbox_pure/ppsspp/azahar. Games that cannot
  run without threads (Amiga CD32/CDTV, YabaSanshiro) still get them when the page is cross-origin isolated, which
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

## Limits

- Atari ST IPF images need the SPS capsimage library, which our Hatari doesn't include: the player says so. Use ST,
  MSA or STX images.
- RomM lists an `.m3u` as its own rom, without the disks it names, so m3u sets don't load from RomM; single disks do.

- RetroAchievements needs a proxy for the RA API (`EJS_raProxy`); RomM's page doesn't set one, so achievements are
  off in RomM for now.
- Every core RomM lists must be in our `data/cores`; the overlay replaces the whole EmulatorJS folder and our build has
  no CDN fallback.
