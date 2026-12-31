# Static folder mode

`tools/emulatorstream/static-site.mjs` turns a plain game library into a static website: a list page, a play page,
`library.json` and one streaming manifest per game. Any static web server (or object storage) can host the result. No
server code runs, and the library itself is only read.

```
node tools/emulatorstream/static-site.mjs build --games /srv/roms --out /srv/site --copy-data
```

## Library layout

One folder per system, named the way RetroBat, Batocera, ES-DE or RomM name them (`psx`, `megacd`, `segacd`,
`amigacd32`, `amigacdtv`, `dos`, `x68000`, `pcfx`, `neogeocd`, `megadrive`, …). Inside a system folder:

| What | Becomes |
|---|---|
| A single file (`.chd`, `.iso`, `.zip`, `.adf`, …) | one game |
| `.cue` / `.gdi` / `.ccd` + their tracks | one game (the tracks aren't listed on their own) |
| `.m3u` + its discs, or `Game (Disc 1).chd`, `Game (Disc 2).chd`, … | one game with a disc list |
| A sub folder holding one game | one game |
| A sub folder holding several games | a category: each game inside is listed |

Artwork, `gamelist.xml`, saves and other frontend files are skipped, and so are folders like `images`, `videos` and
`manuals`. A folder whose name isn't known is skipped with a note; map it with `--map FOLDER=SYSTEM[:core]` (system
names from `data/src/consts.js`, e.g. `--map ps1games=psx`).

## Output

| File | What it is |
|---|---|
| `index.html`, `play.html`, `site.css`, `site.js` | list page (systems, search) and play page (`play.html?g=<id>`) |
| `library.json` | systems, games (id, title, system, manifest, size, discs, hint/index flags), data URL, BIOS URLs, Doom IWADs per folder |
| `manifests/<folder>/<game>.json` | one streaming manifest per game ([streaming-protocol.md](streaming-protocol.md)), `base` = the game's folder |
| `coi-sw.js` | cross-origin isolation service worker for hosts that can't send COOP/COEP ([cross-origin-isolation.md](cross-origin-isolation.md)) |
| `_headers` | header rules for Netlify / Cloudflare Pages |
| `server-headers/` | the same rules for nginx, Caddy and Apache, to copy into your server config |
| `data/` | with `--copy-data`: the EmulatorStream.js loader and cores |

**Doom add-ons.** In a Doom folder (`doom`, `prboom`, `uzdoom`) the build looks for the full games: IWADs (`.wad`
files with an IWAD header) and zips or game folders holding one (`DOOM2.WAD`, `TNT.WAD`, `PLUTONIA.WAD`, `HERETIC.WAD`,
…). They go into `library.json` as `doomIwads`, and the play page hands them to the player as `EJS_doomIwads`, so an
add-on such as No Rest for the Living fetches only the IWAD it needs ([doom.md](doom.md)). Add IWADs kept elsewhere
with `--doom-iwad`.

Running `build` again only rewrites the manifests of games whose files, hint or index changed, and deletes manifests of
games that are gone.

## Options

| Option | Default | What it does |
|---|---|---|
| `--games DIR` | | the library (read only) |
| `--out DIR` | | the site; must not be inside the library |
| `--games-url URL` | `games/` | where the library is served, relative to the site or an absolute URL on another host |
| `--data-url URL` | `data/` | where the EmulatorStream.js `data/` folder is served |
| `--copy-data` | off | copy this repo's `data/` into `OUT/data` |
| `--title T` | `Game library` | site title |
| `--systems a,b` | all | only these library folders |
| `--map F=S[:core]` | | system for a folder name (repeatable) |
| `--bios KEY=URL[,URL]` | | BIOS file(s) for a library folder or system, relative to the play page (repeatable) |
| `--doom-iwad KIND=URL` | | an IWAD for Doom add-ons that isn't in the library (`doom`, `doom2`, `tnt`, `plutonia`, `heretic`, `hexen`, `strife`, `chex`; repeatable); see "Doom add-ons" below |
| `--hints DIR` | | DOS launch hints in library layout (`DIR/dos/Game.zip.json`), copied into the manifests ([dos-launch.md](dos-launch.md)) |
| `--index-dir DIR` | `OUT/idx` | seek indexes in library layout (`DIR/dos/Game.zip.esidx`) ([seek-index.md](seek-index.md)) |
| `--index-url URL` | | where `--index-dir` is served, when it's outside `OUT` |
| `--site-url URL` | | the site's own URL; needed for indexes in `OUT/idx` when `--games-url` is absolute |
| `--build-index` | off | build missing seek indexes for big Deflate zips into `--index-dir` (reads each whole zip once) |
| `--hash` | off | add sha1/crc32 to the manifests (slow on big libraries) |
| `--no-coi-sw` | off | don't use the service worker (the server must then send COOP/COEP for threaded cores) |
| `--force` | off | rewrite every manifest |

## Serving it

The game files need `Range`, CORS (when they're on another host, with `Access-Control-Expose-Headers`) and
`Cache-Control: no-store`; the pages need COOP/COEP for threaded cores (PSP, DOSBox Pure, CD32/CDTV, YabaSanshiro) or the
copied `coi-sw.js`. `server-headers/` has ready rules; the full list is in [embedding.md](embedding.md) §4.

Two layouts work:

- **Everything on one server:** serve `OUT` as the site root and the library at `/games/` (the default `--games-url`).
- **Games on another host:** `--games-url https://files.example/roms/`; that host needs CORS + `Range`. The site can be
  any static host, even one that can't set headers (the service worker adds COOP/COEP).
- **Reference server:** [server.md](server.md) builds and serves the site, the library, indexes and hints from one config
  file (`"site": { "build": true }`), rebuilding on a timer.

## Tested (2026-12-26)

Headless Edge, 17/17:

- **One server:** dev server with COOP/COEP serving the site and `R:\roms`, 1656 games in 11 systems (build 140-160 s
  from a network share, re-run with no changes 49 s). List page: systems, search, system filter, click into the play page.
  Played PS1 CHD (start 1.5 s, 7.4 MB), Mega CD CHD + BIOS, DOS Discworld (hint + index, into the game with no clicks,
  20 MB of 226 MB), CD32 zip (threads), CDTV CHD + Kickstart, PC-FX, Neo Geo CD, PSP (threads), X68000 2-disk m3u, Mega
  Drive zip, PS1 2-disc set.
- **Header-less static host:** plain `http-server` (no COOP/COEP, weak ETags) with `--copy-data`, games and BIOS on a
  second server (other origin). PS1, Mega CD, DOS Discworld (threads through `coi-sw.js`, index from the site's own
  `idx/`) and CD32 all play. No requests to any CDN.
