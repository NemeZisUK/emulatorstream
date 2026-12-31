# Reference server

`emulatorstream-server` (`tools/emulatorstream/server.mjs`) is a small, dependency-free Node server that does everything
a host needs in one process, set up from one JSON file:

- the **game library** over HTTP `Range` with strong `ETag`/`If-Range` and `Cache-Control: no-store` (read only)
- **BIOS** files (read only)
- **seek indexes** for big Deflate zips (DOS, CD32), built in the background the first time a player asks
  ([seek-index.md](seek-index.md))
- **DOS launch hints** from their own folder, checked before they're served ([dos-launch.md](dos-launch.md))
- a **save store** for `EJS_storageUrl` with per-account tokens ([storage-api.md](storage-api.md))
- the **RetroAchievements proxy** for `EJS_raProxy` ([retroachievements.md](retroachievements.md))
- the **player** (`data/` folder: loader, cores)
- a **library site** (list + play pages) built from the library and rebuilt on a timer ([static-site.md](static-site.md))
- COOP/COEP for threaded cores, CORS for pages on other origins, bearer tokens for the library

None of this is required: any static server with `Range` works ([embedding.md](embedding.md) §4). The server is for hosts
that want the extras without wiring them up one by one. `dev-server.mjs` stays the test tool (throttle, latency, no-Range
modes); don't expose it.

## Quick start

Node 22 or newer, no `npm install` needed:

```sh
cat > emulatorstream-server.json <<'EOF'
{
    "library": { "dir": "/srv/roms" },
    "indexes": { "dir": "/var/lib/emulatorstream/idx" },
    "site": { "dir": "/var/lib/emulatorstream/site", "build": true }
}
EOF
node tools/emulatorstream/server.mjs --check   # shows what will be served, changes nothing
node tools/emulatorstream/server.mjs           # http://127.0.0.1:8080/
```

The library uses the RetroBat/Batocera/ES-DE/RomM folder names (`psx/`, `megacd/`, `dos/` …); see
[static-site.md](static-site.md) "Library layout". With `npm link` (or a global install of the repo) the same tools are on
the path as `emulatorstream-server`, `emulatorstream-static-site`, `emulatorstream-manifest`, `emulatorstream-seekindex`,
`emulatorstream-exo-hints` and `emulatorstream-index-server`.

```
emulatorstream-server [--config FILE] [--host H] [--port N] [--check]
emulatorstream-server build-site [--config FILE]
```

- `--config FILE`: default `$EMULATORSTREAM_CONFIG`, then `./emulatorstream-server.json`.
- `--host` / `--port`: override `listen` from the file.
- `--check`: read and check the config, print the plan, exit (0 = fine, 2 = problems, all listed at once).
- `build-site`: build the library site once in the foreground and print every note (unknown folders, broken cue
  files …), then exit.

`SIGTERM`/`SIGINT` stop it cleanly (open connections get 2 s).

## Docker

```sh
npm run minify                 # data/emulator.min.js
# install the cores into data/cores/ (tools/emulatorstream/cores/build-remote.ps1 or a release core pack)
docker build -f tools/emulatorstream/docker/Dockerfile -t emulatorstream-server .
docker run -d --name emulatorstream -p 8080:8080 \
  -v /srv/roms:/library:ro -v emulatorstream-state:/var/lib/emulatorstream emulatorstream-server
```

- Image: `node:22-alpine`, the player (`data/` with cores) and the server tools, no game data. Runs as uid 1000
  (`node`); the library must be readable by it.
- Default config `/etc/emulatorstream/server.json`: library `/library`, indexes + site in `/var/lib/emulatorstream`
  (a volume). Mount your own config over it for BIOS, hints, saves, tokens. Keep the port at 8080 inside the container
  (the health check asks `http://127.0.0.1:8080/emulatorstream/health`) and map it with `-p`.
- `tools/emulatorstream/docker/compose.example.yml` is a compose version.
- Behind a reverse proxy (Caddy, nginx, Traefik) terminate HTTPS there and pass `Range`/`If-Range` through; threaded cores
  need HTTPS (or localhost).

## Config file

JSON. Paths are relative to the config file's folder. Keys starting with `_` or `$` are ignored (use them for notes).
Unknown keys are errors, so typos don't silently turn a feature off. A section set to `false` or left out is off.

```json
{
    "listen": { "host": "0.0.0.0", "port": 8080 },
    "library": { "dir": "/srv/roms", "path": "/games/" },
    "bios": { "dir": "/srv/bios", "path": "/bios/" },
    "indexes": { "dir": "/var/lib/emulatorstream/idx", "auto": true },
    "hints": { "dir": "/srv/emulatorstream-hints" },
    "saves": { "dir": "/var/lib/emulatorstream/saves", "accountsFile": "/etc/emulatorstream/accounts.json" },
    "retroAchievements": { "proxy": true },
    "site": { "dir": "/var/lib/emulatorstream/site", "build": true, "rebuildMinutes": 60, "title": "Our games",
              "bios": { "megacd": "/bios/bios_CD_E.bin", "amigacd32": ["/bios/kick40060.CD32", "/bios/kick40060.CD32.ext"] } },
    "access": { "tokensFile": "/etc/emulatorstream/tokens.txt" },
    "isolation": { "enabled": true, "coep": "require-corp" },
    "cors": { "origins": ["https://games.example"] },
    "log": "requests"
}
```

| Setting | Default | Meaning |
|---|---|---|
| `listen.host` / `listen.port` | `127.0.0.1` / `8080` | where to listen (Docker image: `0.0.0.0`) |
| `player.dir` / `player.path` | this repo's `data/` / `/data/` | the EmulatorStream.js data folder; `"player": false` = served elsewhere |
| `library.dir` / `library.path` | | the game library (only read) and its URL path |
| `bios.dir` / `bios.path` | / `/bios/` | BIOS files (only read) |
| `indexes.dir` | | seek indexes, library layout (`dos/Game.zip.esidx`); written, must be outside the library |
| `indexes.path` | `/emulatorstream/idx/` | URL path for `EJS_seekIndexBase`; indexes are also answered at `<game URL>.esidx` |
| `indexes.auto` | `true` | build a missing index when it's asked for (202 + progress until ready, player waits); `false` = existing only |
| `indexes.stepKiB` / `indexes.minSizeMiB` | 256 / indexer default | restart point spacing; smallest zip member worth an index |
| `hints.dir` / `hints.path` | / `/emulatorstream/hints/` | DOS launch hints, library layout (`dos/Game.zip.json`), for `EJS_dosLaunchBase`; also copied into the site's manifests |
| `saves.dir` / `saves.path` | / `/saves/` | save store for `EJS_storageUrl`; files in `DIR/<account>/<kind>/<game>/` |
| `saves.accounts` / `saves.accountsFile` | | `{ "token": "account" }` (inline or a JSON file); each bearer token maps to one account |
| `saves.open` | `false` | `true` = no account list: every bearer token is its own account, no token = `guest`. Only behind a login. |
| `retroAchievements.proxy` / `.path` | on when the section is there / `/ra` | RA API proxy for `EJS_raProxy` (RetroAchievements hosts only, honest User-Agent, bodies never logged) |
| `site.dir` | | library site; with `build: false` an existing folder you made yourself (e.g. `static-site.mjs`) |
| `site.path` | `/` | URL path of the site; everything not matched by another path falls to it |
| `site.build` | `false` | build the site from the library at start, in a worker (the server answers meanwhile: `503` until the first build, then the previous build while rebuilding) |
| `site.rebuildMinutes` | `0` | rebuild every N minutes (0 = only at start); unchanged games are reused, so reruns are quick |
| `site.title`, `site.systems`, `site.map`, `site.bios`, `site.hash` | | as `static-site.mjs` `--title`, `--systems`, `--map`, `--bios`, `--hash` (lists instead of repeated flags) |
| `site.doomIwads` | | `{ "doom2": "/bios/DOOM2.WAD", … }`: IWADs for Doom add-ons on top of the ones found in the library's Doom folders, as `static-site.mjs` `--doom-iwad` |
| `access.tokens` / `access.tokensFile` | | bearer tokens for library, BIOS, indexes and hints (file: one per line, `#` comments). Off = open |
| `isolation.enabled` / `.coep` | `true` / `require-corp` | COOP/COEP on every answer (threaded cores); `credentialless` is the other choice |
| `cors.origins` | same origin only | page origins allowed to read from another origin (`"*"` = any, no cookies/credentials) |
| `log` | `requests` | `requests` = one line per request, `errors` = 5xx + indexer/site messages, `off` |

What the server answers, by path (defaults):

| Path | Answer | Cache-Control |
|---|---|---|
| `/emulatorstream/health` | `{"ok":true,"version":…,"site":"ready"\|"building"\|"rebuilding","indexing":…}` | `no-store` |
| `/games/…` | library files, `Range`; `….zip.esidx` = seek index (202 while building) | `no-store` |
| `/bios/…` | BIOS files, `Range` | `no-store` |
| `/emulatorstream/idx/<library path>.esidx` | seek index (202 while building) | `no-store` |
| `/emulatorstream/hints/<library path>.json` | DOS launch hint, 404 if missing or invalid (logged) | `no-store` |
| `/saves/<kind>/<game>/…` | save store (GET list/file, PUT, DELETE) | `no-store` |
| `/ra` | RetroAchievements proxy | `no-store` |
| `/data/…` | the player | `no-cache` |
| `/…` | the site (`index.html` for folders) | `no-cache` |

Never answered: folder listings, dot files (`.git`, `.hidden`), anything outside the configured folders. URL paths
that overlap are a config error.

## Security notes

- Folders the server writes (`indexes`, `saves`, a built `site`) must be outside the library, BIOS and player folders;
  the library is only ever read. Run it as a user that can't write the library at all (the Docker image does).
- Listening on anything but `127.0.0.1` with no `access` tokens means anyone who reaches the port can read the
  library (it warns at start). For a login, put it behind a reverse proxy that checks the session (e.g. Caddy
  `forward_auth`), like the RomM setup in [romm.md](romm.md); browsers then send the cookie with every range request.
  `access` tokens suit hosts with their own pages that set `EJS_streamToken`/`EJS_streamGetToken`; the built site
  doesn't send tokens.
- Save accounts are separate from library tokens. `saves.open` lets anyone with any token write saves (64 MiB per
  file, no total quota): only use it behind a login.
- The RA proxy only reaches RetroAchievements hosts and replaces any User-Agent that doesn't name EmulatorStream.js.
- Tokens are compared as SHA-256 digests and never logged.

## Tested (2026-12-26)

- Unit: `tools/emulatorstream/test-server.mjs` **108/108** (config checks incl. every error, all paths, Range/If-Range/
  416/HEAD, tokens, dot files and `..` escapes, index 202 → ready at both URLs, hints, saves accounts, CORS + preflight,
  COOP/COEP/CORP, site 503 → built in the worker, CLI `--check`/`build-site`/errors).
- Headless Edge, one server with `R:\roms` (1168 games in 6 systems, site built in 88 s, re-run 26 s with 1167 reused):
  list page (isolated), PS1 CHD (1.5 s, 8.7 MB), Mega CD + BIOS, **DOS Discworld first play: "Preparing game for first
  play" while the server built the index (49 s), then into the game with the hint; second play 1.2 s**, Keen 4, CD32 zip +
  Kickstart pair (threads), PSP (threads), Mega Drive, PS1 2-disc set, save store with account tokens. 11/11, no CDN
  requests.
- Docker (on a Debian docker host): image builds in 85 s (343 MB), health check `healthy`, site of 563 games built in
  0.7 s, `Range` 206 + `no-store` on games, `docker stop` → exit 0 in 2 s, restart serves the previous site at once.
