# EmulatorStream.js streaming protocol (v1, draft)

How EmulatorStream.js reads game files from a server while the game runs. The emulator runs in the player's
browser; game data is fetched in pieces as the core asks for it and is never stored on the device.

Two levels:

1. **Plain mode**: any HTTP server that supports `Range`. The host only gives a URL. Nothing to install.
2. **Manifest mode** (optional): a small JSON file that lists the game's files, sizes, hashes, disc layout and zip
   index. It saves round trips, enables multi-file games (bin/cue, m3u sets) and lets the host pick auth options.

Server helpers (manifest generator, unpack endpoint) are optional. A static folder behind nginx, Caddy, Apache or an
S3/R2-style bucket is enough.

Keywords MUST / SHOULD / MAY as in RFC 2119.

## 1. HTTP requirements (both modes)

### 1.1 Range requests
- The client sends single byte ranges only: `Range: bytes=START-END` (inclusive). It never asks for multiple ranges
  in one request (no `multipart/byteranges`).
- The server MUST answer `206 Partial Content` with `Content-Range: bytes START-END/TOTAL` for a valid range.
- `416 Range Not Satisfiable` for a range past the end, with `Content-Range: bytes */TOTAL`.
- A server that ignores `Range` and returns `200` with the whole body is detected (see 1.4). The client then falls back
  to loading the whole file into memory, or refuses if the file is bigger than the memory limit (step 11 rules).
- Game files MUST NOT be sent with `Content-Encoding` (gzip/br) on range responses. Byte offsets refer to the stored
  file. Most servers already skip compression for binary types; check this on hosts that compress everything.

### 1.2 Validators (file changed during a session)
- The server SHOULD send `ETag` or `Last-Modified`.
- After the first response, the client sends `If-Range: <etag or date>` on later range requests. If the file changed,
  the server returns `200` (full body) instead of `206`; the client aborts that request and stops the game with a
  "game file changed on the server" message, instead of mixing old and new bytes.
- In manifest mode, `etag` / `size` in the manifest are checked against the first response.

### 1.3 Caching
- Game data SHOULD be served with `Cache-Control: no-store`. The client fetches with `cache: "no-store"` anyway, so
  nothing ends up in the browser's HTTP cache whatever the server sends.
- The manifest itself MAY be cached by the browser (it holds no game data) unless it contains signed URLs (2.6).

### 1.4 Probe
Before the core starts, the client probes each file it will stream:

```
GET <url>
Range: bytes=0-<first block - 1>
```

The first block is useful data (headers, cue/CHD/zip signatures), so the probe costs nothing extra. From the reply:

| Reply | Meaning |
|---|---|
| `206` + `Content-Range` with total | streaming OK, size = total |
| `200` | server ignores Range → memory-only fallback (body already arriving, so it is kept, not refetched) |
| `416` | empty file → error |
| `401` / `403` | auth needed or expired (2.6) |
| `404` | missing file → error naming the file |
| network/CORS error | CORS not set up (1.5) → error explaining which headers are missing |

`HEAD` is not used: some object stores and CDNs answer it differently from `GET`, and it costs a round trip that
returns no data.

### 1.5 CORS (game files on another origin)
Needed when the page and the game files are on different origins (scheme + host + port). The server MUST send:

```
Access-Control-Allow-Origin: <page origin>        (or * when no cookies are used)
Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, ETag, Last-Modified
```

and SHOULD answer the preflight:

```
OPTIONS <url>
→ 204
Access-Control-Allow-Origin: <page origin>
Access-Control-Allow-Methods: GET
Access-Control-Allow-Headers: Range, If-Range, Authorization
Access-Control-Max-Age: 86400
```

A single `bytes=N-M` range is a CORS-safelisted header in the current Fetch standard, but not every browser
implements that yet, and `If-Range` / `Authorization` always trigger a preflight. Hosts should allow them.
Without `Expose-Headers`, the browser hides `Content-Range` and the client can't learn the file size.

With cookie auth (2.6), `Access-Control-Allow-Origin` MUST be the exact page origin (not `*`) and the server MUST
send `Access-Control-Allow-Credentials: true`.

Cross-origin isolation (COOP/COEP, needed by threaded cores) adds nothing for game files: they are fetched with
CORS, so the headers above are enough. Details: [cross-origin-isolation.md](cross-origin-isolation.md).

Example configs: appendix A.

## 2. Manifest

### 2.1 How the host passes it
```js
EJS_gameManifest = "https://games.example/psx/Alien Trilogy/manifest.json"; // URL, or
EJS_gameManifest = { emulatorstream: 1, files: [ ... ] };                  // object
```
`EJS_gameUrl` keeps working (plain mode). If both are set, the manifest wins.

Plain mode streams too, for single-file disc images (`.chd`, `.iso`, `.cso`, `.pbp`), zips of disc games (2.5.3)
and cores that mount a game zip themselves (DOSBox Pure): the client sends a 1-byte range
request, and if the server answers `206` and the file is at least 8 MiB, it is streamed as a one-file manifest (and its
seek index is looked for, 2.5.2). Otherwise it's loaded whole as before. Hosts change this with
`EJS_streamGameUrl = false` (never) or `true` (any core).

The manifest is loaded when the player presses start, before the core, so `system` / `core` can choose it. Which
core runs: a specific core set by the host in `EJS_core` (e.g. `mednafen_psx_hw`) > manifest `core` > manifest
`system` > `EJS_core` as a system name. `title` fills `EJS_gameName` when the host didn't set one.

Files with `stream: true` (2.3) are read block by block while the game runs; the rest are loaded whole into memory
(probe block + one range for the rest, guarded by `If-Range`). Track files of a cue/gdi/ccd/toc set with no `stream`
flag are streamed whatever their size. Only the first streamed file is probed before start; further streamed files
from the same origin are probed by their first read (`If-Range` from then on). `generated` files are written next to
them, and a boot zip/7z is loaded whole and unpacked as in plain mode unless its members are mounted (2.5.3). If the
server ignores `Range`, streamed files fall back to a whole load. Code: `data/src/streampolicy.js` (load rules),
`data/src/stream.js` (manifest, whole loads), `data/src/streamfs.js` (block reads).

Memory: files loaded whole must fit a RAM budget, a quarter of `navigator.deviceMemory` (4 GB desktop / 2 GB phone
when the browser doesn't say), 256 MB to 2 GB; zips being unpacked count twice. A game that doesn't fit and can't be
streamed (no `Range`) stops with a message before anything is downloaded. Block cache = 1/16 of the budget, 32 to
128 MB (RAM only, shared by the game's streamed files, freed on exit). Host overrides:
```js
EJS_streamMemoryBudget = 1024; // MB
EJS_streamCacheSize = 64;      // MB, minimum 4
```
After start, once a streamed file has fetched 2 MB, the link speed is checked once: below 4x the system's drive rate
(about 6 Mbit/s for 1x CD systems, 11 Mbit/s for 2x, 23 Mbit/s for PSP/DOS) read-ahead doubles and the player sees
"Slow connection (N Mbit/s): expect pauses while loading". `emulator.streamStats()` reports `budget` and `link`.

#### 2.1.1 Streaming settings (host + player)
The player's settings menu has a **Streaming** section for games read from a server. Each choice is saved per game
with the other settings. **The player's choice wins unless the host locks that setting.**

| Setting | Player values | Host default | Effect |
|---|---|---|---|
| `mode` | Auto / Stream when possible / Load whole into memory | `EJS_streamMode = "auto" \| "stream" \| "whole"` | auto = the rules above; stream = probe and stream wherever the server allows (as `EJS_streamGameUrl = true`, zip members + lazy disks on); whole = every file loaded into RAM before start (disks of a set too, seek indexes skipped), still checked against the RAM budget first. Needs a restart. |
| `cacheSize` | Auto, 32, 64, 128, 256 MB | `EJS_streamCacheSize` (MB) | block cache size. Needs a restart. |
| `preload` | on / off | `EJS_streamPreload = true \| false` (default off) | after start, fetch the streamed files whole into RAM in the background (never stored), so a dropping link can't stall the game later. Only what fits the RAM budget left after the whole loads, the disc in the drive first. A blocking read from the core aborts the chunk in flight and preload pauses 300 ms; misses are still a bit slower while it runs. Turning it off keeps what already arrived. |
| `autoDiscSwap` | on / off (shown for disc/disk sets) | `EJS_autoDiscSwap` (default on) | manifest autoSwap rules (2.4.1) + disk prompt detector (2.4.2). Applies at once. |

```js
EJS_streamMode = "whole";
EJS_streamPreload = true;
EJS_streamLock = true;               // every setting fixed to the host's value, hidden from the player
EJS_streamLock = ["mode", "preload"]; // or only these (array or "mode,preload")
```
A game too big for RAM in whole mode stops before the download with "… Set Streaming mode to Auto in the settings to
stream it."; the settings menu is open on that error screen, so the player can switch and reload.
`emulator.streamStats()` reports `settings` (values, `locked`, `source` of each: player / host / default) and
`preload` (`state` running / done / partial / stopped / too big, `bytes`, `total`, `room`).

### 2.2 Format
JSON, UTF-8. Schema: [`streaming-manifest.schema.json`](streaming-manifest.schema.json).

```json
{
  "emulatorstream": 1,
  "id": "romm:4512",
  "title": "Alien Trilogy (Europe)",
  "system": "psx",
  "base": "https://games.example/psx/Alien Trilogy/",
  "boot": "Alien Trilogy (Europe).cue",
  "files": [
    { "path": "Alien Trilogy (Europe).cue", "size": 312,
      "sha1": "…", "crc32": "1a2b3c4d" },
    { "path": "Alien Trilogy (Europe) (Track 1).bin", "size": 118243680,
      "sha1": "…", "crc32": "…", "etag": "\"6634-5f0a\"" },
    { "path": "Alien Trilogy (Europe) (Track 2).bin", "size": 31536240 }
  ]
}
```

| Field | Req. | Meaning |
|---|---|---|
| `emulatorstream` | yes | Protocol major version, `1`. Client refuses an unknown major. Unknown fields are ignored. |
| `id` | no | Stable game ID chosen by the host (saves/states key). Default: `sha1` of the boot file, else its URL. |
| `title` | no | Shown in the UI. |
| `system` | no | EmulatorJS system name (`psx`, `segaCD`, `pce`, …). Overrides `EJS_core` detection when set. |
| `core` | no | Specific core (`mednafen_psx_hw`). Host config `EJS_core` still wins. |
| `base` | no | Base URL for relative `url`/`path`. Default: the manifest's own URL directory. |
| `boot` | yes* | `path` of the file handed to the core (cue, chd, m3u, zip, exe…). *Optional when there is one file. |
| `files[]` | yes | Every file the game may open (see 2.3). |
| `discs[]` | no | Multi-disc sets (2.4). |
| `autoSwap[]` | no | Auto disc switching rules (2.4.1). |
| `generated` | no | Small text files built by the client in memory, e.g. an m3u (2.4). |
| `auth` | no | Auth options (2.6). |
| `expires` | no | ISO 8601 time the signed URLs stop working (2.6). |
| `blockSize` | no | Hint for the read block size in bytes (power of two, 64 KiB-4 MiB). Default chosen by the client. |
| `raHash` | no | RetroAchievements hash of the game (first disc for sets), 32 lower-case hex. Each `discs[]` entry can carry its own `raHash` for disc swaps. Needed for images the core can't hash itself (CHD). `manifest.mjs --ra-hash` adds them. `EJS_raHash` from the host wins. |
| `dosLaunch` | no | DOSBox Pure launch hint for a zip boot file (program to run, image to insert, typed keys, settings, variants), see [dos-launch.md](dos-launch.md). `EJS_dosLaunch` from the host wins. |

### 2.3 Files
| Field | Req. | Meaning |
|---|---|---|
| `path` | yes | Name/relative path as the core sees it in the emulator filesystem (`/` separators, no `..`). Cue sheets refer to these names. |
| `url` | no | Where to fetch it. Absolute, or relative to `base`. Default: `base` + `path` (URL-encoded per segment). |
| `size` | yes | Bytes. Lets the client skip the probe for size and lay out the virtual filesystem before any data arrives. |
| `role` | no | `rom` (default), `bios`, `parent`, `patch`, `support`. All but `support` are never stored (no-store rule). |
| `sha1`, `crc32`, `md5` | no | Whole-file hashes, lower-case hex. Used for game identity, BIOS checks and patch matching. **Not** checked while streaming (that would need the whole file). |
| `etag` | no | Expected `ETag`; mismatch on the first reply = "file changed" (1.2). |
| `stream` | no | `true` (default for files ≥ 8 MiB) = read by range; `false` = fetch whole into memory at start (cue, small files). |
| `zip` | no | Index of a zip file (2.5). |
| `parts` | no | Split archive (`name.7z.001…`, `name.part1.rar…`): `[{ "url", "size", "etag"? }, …]` in order, read as one file; the sizes must add up to `size`. `url` is absolute or relative to `base`. The file's own `url` is then the first part's, and its seek index is `<first part URL>.esidx`. |

### 2.4 Multi-disc sets
```json
"boot": "Final Fantasy VII.m3u",
"generated": {
  "Final Fantasy VII.m3u": "Final Fantasy VII (Disc 1).chd\nFinal Fantasy VII (Disc 2).chd\nFinal Fantasy VII (Disc 3).chd\n"
},
"discs": [
  { "name": "Disc 1", "path": "Final Fantasy VII (Disc 1).chd" },
  { "name": "Disc 2", "path": "Final Fantasy VII (Disc 2).chd" },
  { "name": "Disc 3", "path": "Final Fantasy VII (Disc 3).chd" }
]
```
- `generated` files are written into memory as-is; they never come from the server. Hosts with a real m3u just list
  it in `files`.
- `discs[]` gives the disc-swap menu its names. A disc that is not in the drive is never fetched (beyond the probe,
  which is skipped when `size` is known).
- Floppy sets use the same structure (`name: "Disk 2"`). Small disks/discs of a set (`stream: false`) are
  **fetched on demand**: the first one before boot, every other one in one request the first time the core reads it
  (or in the background as soon as it's inserted, so the core doesn't wait). Writes (disk saves) change only the
  in-memory copy of that disk; it never grows and is never sent to the server. Hosts turn this off with
  `EJS_lazyDiscs = false` (every file of the set loads at start, as before). Note: some cores open every disk of an
  m3u at boot anyway, e.g. puae with its default `puae_floppy_multidrive=enabled` (disks 2-4 go into DF1-DF3).
- `discs[]` must be in the same order as the m3u: disc index `0` = first line.
- `discs[].name` is what the Disks menu and the notices show; without one the player uses the m3u `file|label`,
  then a short form of the file name ("Disc 2 (NOD)", "Disk C"), then "Disc N".
- Every disc change (menu, auto, Next/Previous disc control) shows "`<name>` inserted" and fires the `discchange`
  event (`{ disc, name, auto, rule, drive }`; `disc: null` = drive emptied, `drive` = `"FDD0"`/`"FDD1"` on X68000,
  else `null`). Hosts can call `EJS_emulator.insertDisc(index)` / `removeDisc()` / `stepDisc(1 | -1)` themselves;
  see [embedding.md §3.13](embedding.md#313-disc-swapping).

#### 2.4.1 Auto disc switching
A rule says "when the game reads this part of this file, put disc `to` in the drive". Pick a range the game only reads
when it asks for the other disc, e.g. the "insert disc 2" picture or sound, or the file it checks for on that disc.
```json
"autoSwap": [
  { "from": 0, "to": 1, "file": "Final Fantasy VII (Disc 1).chd", "offset": 401014784, "length": 32768,
    "label": "insert disc 2 screen" }
]
```
| Field | Req. | Meaning |
|---|---|---|
| `to` | yes | Disc index to insert (0-based, `discs[]` order). |
| `from` | no | Only fire while this disc is in the drive. Default: any disc but `to`. |
| `file` | yes | A streamed file from `files[]`. Offsets are bytes of that file as served (for CHD: the compressed file). |
| `offset`, `length` | yes, no | Byte range; any read that overlaps it fires the rule. `length` default 1. |
| `delayMs` | no | Wait before swapping (default 1000 ms, max 60000), so the game reaches its "insert disc" wait first. |
| `label` | no | Note for people; shown in debug logs. |

- Rules only see reads of files that are streamed (not `stream: false`, not loaded whole because the server ignored
  `Range`). The manifest tool warns about rules on files that won't stream.
- A rule fires once, then waits 5 s before it can fire again. The swap is lid open → swap → lid close.
- Hosts turn every rule off with `EJS_autoDiscSwap = false` (default on; the player's Auto Disc Swap setting wins unless
  locked, 2.1.1). Bad rules are skipped with a console warning.
- To find a range: just before the game asks for the disc, run `EJS_emulator.streamReadTrace(true)` in the console;
  once the "insert disc" screen is up, `EJS_emulator.streamReadTrace(false)` returns every read
  (`[ms, offset, length]` per file). Take a range that only shows up there, then check that normal play doesn't read it.
- Most PS1 "insert disc" screens wait for the lid and read little or nothing while they wait, so the rule usually
  has to watch what the game reads *just before* the prompt (the prompt picture/text), not the wait itself.

#### 2.4.2 Floppy "insert disk N" detector (no manifest rules needed)
For floppy sets (every disk fetched on demand, 2.4) the client also detects disk prompts by itself. At an "insert
disk N, press fire" screen the game waits without reading, then checks the disk in the drive by reading only its
first cylinder (bytes 0-11263 of a DD image) and waits again. Once the game has read past the first cylinder at least
once (it's past booting), such a check (no reads for 1 s before and after it, no read starting past the cylinder)
puts the **next** disk of the set in the drive and shows "Disk N inserted". The detector can't know which disk the
game wants: a wrong guess is rejected by the game's next check, which moves on to the disk after (wrapping to disk 1).
On Mortal Kombat II (4 disks, asks for disk 3): fire → Disk 2 → fire → Disk 3 → fire → game continues; disk 4 is never
fetched. Only the disk in the drive counts, so multi-drive setups never swap. `EJS_autoDiscSwap = false` turns it off
along with the manifest rules. `EJS_emulator.diskDetector.fired` lists the swaps it made.

### 2.5 Zip index
Lets the client read files out of a zip by range without first downloading the central directory.

```json
{ "path": "Monkey Island 2.zip", "size": 8123456,
  "zip": { "entries": [
    { "name": "MONKEY2/MONKEY2.EXE", "method": 0, "dataOffset": 112, "csize": 304512, "size": 304512, "crc32": "…" },
    { "name": "MONKEY2/MONKEY2.000", "method": 8, "dataOffset": 304700, "csize": 41231, "size": 98304, "crc32": "…" }
  ] } }
```
- `dataOffset` = first byte of the entry's data (after its local header, whose extra field can differ from the central
  directory's, so the generator reads the local header).
- `method` 0 (stored) entries stream by range like a normal file. `method` 8 (deflate) entries are fetched
  (`dataOffset`…`+csize`) and inflated in memory, or streamed through a seek index (§2.5.3).
- Without a zip index (manifest without `zip`, or no manifest at all), the client reads the zip's
  end-of-central-directory and central directory by range itself (the last 64 KiB, usually one request; zip64
  supported), then each member's 30-byte local header for its `dataOffset`. Headers within 256 KiB of each other share a
  request, up to 6 requests run at once. Works on any Range server. Done for a plain game URL ending in `.zip`, 8 MiB or
  more, on a core that doesn't open zips itself (see §2.5.3). An encrypted member, a damaged directory or a missing local
  header means the zip loads whole as before.
- A disk of a set (`discs`, 2+ entries) that is a zip holding one image (one non-directory entry, `method` 0 or 8,
  listed in the zip index) is fetched on demand like any other disk, but only `dataOffset`…`+csize` is requested. The
  client unpacks it in RAM, checks `crc32` and gives the core `<zip path without .zip>.<entry extension>`; m3u lines
  naming the zip are rewritten to that name. Cores that open zips themselves (DOSBox Pure, arcade) get the zip as is.

#### 2.5.1 Seek index (big Deflate members, e.g. zipped CD images)
A Deflate member can only be read from its start. To jump into the middle of a zipped 600 MB CD image, a core needs
restart points. `tools/emulatorstream/seekindex.mjs build` writes them to a sidecar file `<zip>.esidx`, listed as a
streamed support file whose path is the zip's path + `.esidx`:

```json
{ "path": "Full Throttle (1995).zip.esidx", "size": 25551012, "role": "support", "stream": true,
  "url": "https://idx.example/dos/Full%20Throttle%20(1995).zip.esidx" }
```
- The client mounts it next to the zip and reads it with random-access paging (no read-ahead). Cores that know the
  format use it (DOSBox Pure, patched); a core that doesn't just ignores the file.
- `url` is optional: without it the index is served next to the zip. The index can live outside the game library (the
  library stays read-only).
- The index is bound to the zip by size and to each member by offset, sizes and CRC. A stale index is ignored, never
  used to decode the wrong data.
- `manifest.mjs generate` adds the index when it finds `<zip>.esidx` next to the zip (or in `--index-dir`).
- File format: [seek-index.md](seek-index.md).

#### 2.5.2 Index lookup and servers that build indexes
For a streamed boot zip on a zip-mounting core, when the manifest lists no `<zip>.esidx` (or there is no manifest), the
client asks for one at the zip's URL + `.esidx` with `Range: bytes=0-0`:

| Reply | Client |
|---|---|
| `206` | adds the index as a streamed support file (as in 2.5.1) |
| `202` + JSON (below) | the server is building it: shows "Preparing game for first play NN%" and asks again after `retryMs` |
| anything else (`404`, network error) | plays without an index |

```json
{ "emulatorstream": "indexing", "done": 52428800, "total": 396361728, "queued": 0, "etaSeconds": 61, "retryMs": 1000 }
```
- `done` / `total` = uncompressed bytes read so far / to read; `queued` = builds ahead of this one (0 = running);
  `etaSeconds` may be `null` until the server has a speed estimate. `retryMs` is clamped to 250-5000 ms by the client.
- The `202` carries no `Content-Range`, so a plain static server never triggers it. Values go in the body because
  `Retry-After` isn't readable cross-origin without `Expose-Headers`.
- The first play of a game waits for the index once; later plays get `206` at once. A host can avoid the wait by
  indexing its library in advance (`seekindex.mjs build-all`).
- Reference implementation: `tools/emulatorstream/indexer.mjs`, used by `dev-server.mjs --index-dir DIR --auto-index`
  (one build at a time in a worker thread, indexes written to DIR only, never into the game library; a zip with nothing
  to index gets a small `<zip>.esidx.none` marker so it's checked once; a changed zip gets a new index). It answers
  `.zip`, `.7z`, `.rar` and first-part (`.7z.001`, `.part1.rar`) `.esidx` requests; for 7z/RAR `total` is `0` until the
  worker has read the archive's directory.
  `index-server.mjs` is the same thing on its own (indexes only, under a URL prefix) for hosts whose game URLs can't
  carry a sidecar.
- Host profiles can move the lookup: under RomM (whose content URLs answer any name with the rom) the client asks
  `<EJS_seekIndexBase or /emulatorstream/idx/><rom full_path>.esidx` instead, or nothing (romm.md).
- Any host can do the same without a profile: `EJS_seekIndexBase` (+ `EJS_libraryBase`) → `<base><library path>.esidx`,
  `false` = no lookup (embedding.md §3.12). A manifest keeps its own index entry.

#### 2.5.3 Zip members as files (cores that don't open zips themselves)
A streamed boot zip (`stream: true`, normally 8 MiB or more) with a zip index is not downloaded and unpacked as a whole.
Each member is given to the core as its own file at the member's path:

| Member | Client |
|---|---|
| stored (`method` 0) | read by Range straight out of the zip |
| Deflate, under 8 MiB (cue, small tracks) | fetched (`dataOffset`…`+csize`) and inflated in RAM the first time it's read |
| Deflate, 8 MiB+, restart points in the seek index | inflated between restart points as it's read; each piece is kept in the RAM block cache, its compressed bytes come by Range with read-ahead |
| Deflate, 8 MiB+, no index | fetched + inflated whole: the image the game boots from (the cue's first `FILE`, else every big non-audio member) before the start, the rest when first read |

- The client asks for `<zip>.esidx` once as in §2.5.2 but doesn't wait for a `202`: the first play goes ahead without
  the index, and a server that started building has it ready for the next play. With the Wait for Server Index
  setting (`EJS_streamIndexWait = true`) it waits as in §2.5.2 instead (same for 7z/RAR, §2.5.4).
- A restart point's stored CRC is checked when its piece is inflated; a mismatch stops the game with the "damaged"
  message instead of giving the core wrong data.
- No manifest: a plain `EJS_gameUrl` zip gets its zip index by range (§2.5) and is then handled the same way, when it
  holds more than one file or a disc image (iso, bin, img, chd, cue, cso, pbp, mdf/mds, ccd, toc, gdi, nrg, ecm, m3u,
  cdi). A zip holding a single cartridge image loads whole, since the core reads the whole ROM anyway. The seek index
  lookup is the same one-shot `<zip URL>.esidx` probe.
- Not used for cores that open zips themselves (`dontExtractIfCore`: DOSBox Pure, arcade), when the server ignores
  Range, or when the host sets `EJS_zipMembers = false` (or `EJS_streamGameUrl = false` for plain URLs).
- Only stored and Deflate members; a zip with any other method loads whole as before.

#### 2.5.4 7z and RAR5 by URL
A plain `EJS_gameUrl` ending in `.7z` or `.rar` gets the same treatment when every member can be read by Range or
with the player's own decoders. The player reads the member list by Range (no manifest or server help needed):

- **7z:** the 32-byte signature header, then the end header in one more request (LZMA-packed headers are unpacked in
  the player). A member alone in a Copy folder, or several members in one Copy folder, is read by Range like a stored
  zip member; a member alone in a Deflate folder is handled like a Deflate zip member.
- **7z LZMA / LZMA2:** folders under 8 MiB (also BCJ + LZMA/LZMA2) are fetched and unpacked before the start. Bigger
  LZMA/LZMA2 folders stream through a v2 seek index (`<archive URL>.esidx`, looked up the same way as a zip's, see
  [seek-index-v2.md](seek-index-v2.md)): each read decodes from the nearest checkpoint. Without an index the archive
  loads whole, because the whole-archive unpacker is faster than decoding it in the page.
- **RAR5:** the file headers come from the quick open record that `rar` writes near the end by default (2-4 requests);
  headers it lacks, or archives without one, are found by walking the block headers. Stored (`-m0`) members that
  aren't encrypted are read by Range.
- **RAR5 compressed:** the player's own RAR5 decoder (`data/src/rar5stream.js`) reads each non-solid file, or each
  solid run of files, as one group. Groups under 8 MiB are fetched and unpacked before the start; bigger ones stream
  through a v2 seek index like 7z folders, and without one the archive loads whole.
- **Split archives:** a game URL naming the first part (`name.7z.001`, `name.part1.rar`, any zero padding) makes the
  player probe part 2, 3, … next to it (one 1-byte Range request each, until one is missing) and read all parts as
  one file. 7z parts are a plain byte split; RAR volumes are walked one after another and a member split across them
  is read piece by piece. The seek index is `<first part URL>.esidx`. Without one, big compressed members are unpacked
  in the page before the start (the whole-archive unpacker only takes one URL). In a manifest a split archive is one
  file whose `parts` list each part's `url` and `size` in order (sizes add up to `size`); its index entry is
  `<path>.esidx` with the `url` of `<first part>.esidx`.
- **Manifests:** a manifest's boot 7z/RAR (or zip without a `zip` field) gets its member list by Range the same way.
- **Index lookup** is §2.5.2's: `<archive URL>.esidx`, answered by the same auto-indexer (`indexer.mjs` builds 7z,
  RAR5 and split archives too, 202 + progress while it works). The client asks once and loads whole when the index
  isn't ready, unless Wait for Server Index is on.
- A 7z with other coders (PPMd, BZip2, Deflate64, BCJ2, big BCJ folders), encrypted headers or members, or RAR4 loads
  whole and is unpacked as before. Their seek indexes are designed in
  [seek-index-v2.md](seek-index-v2.md) and not built yet.

### 2.6 Auth
The protocol carries no passwords. Three options, chosen by the host:

| Type | How | Notes |
|---|---|---|
| `cookie` | Fetches use `credentials: "include"`. | Same origin: works with no setup. Cross-origin: exact `Allow-Origin` + `Allow-Credentials: true` (1.5), cookie `SameSite=None; Secure`. Good for RomM (session cookie). |
| `bearer` | Host passes a token in JS: `EJS_streamAuth = { type: "bearer", token: "…" }` or `getToken: async () => "…"`. Sent as `Authorization: Bearer …`. | Token never goes in the manifest. Always preflights (1.5). `getToken` is called again on `401`. |
| `signed` | Each `url` in the manifest is a signed URL (S3/R2 presigned, CloudFront, own HMAC). | Manifest SHOULD set `expires` and `auth.refresh` (URL that returns a fresh manifest). Manifest not cached by the browser. |

```json
"auth": { "type": "signed", "refresh": "https://games.example/api/manifest/4512" },
"expires": "2026-12-23T22:00:00Z"
```

On `401`/`403` during play the client pauses the core, refreshes once (new token / new manifest, matching files by
`path`, `size` and `etag`), retries, and only then shows an error. It also refreshes ahead of `expires`.

## 3. Client behaviour (summary; the details are in the streaming file layer, step 6)
- Block size default 256 KiB. Blocks are only the fetch unit; reads from the core are byte-exact, so sector size
  (2048/2352) doesn't matter. Read-ahead grows on sequential reads (FMV, CD audio). Small RAM block cache, nothing on disk.
- Retries: network errors and `5xx` retried with backoff (3 tries, then "waiting for data" in the UI, keep trying);
  `4xx` other than 401/403/408/429 are fatal. `429`/`503` honour `Retry-After`.
- Requests use `cache: "no-store"`, `credentials` per auth type, `If-Range` after the first reply.
- The no-store rule applies to every role except `support`.
- Blocks fetched on a cache miss use a synchronous request, which can't set `cache: "no-store"`; the "no copy kept"
  guarantee for those relies on the server's `Cache-Control: no-store` (1.3).
- A read error during play (connection lost, file changed, auth expired) is sticky for that file: the core gets a
  read error and the player sees the message from section 4, which stays on screen.

## 4. Errors shown to the player
| Case | Message |
|---|---|
| CORS blocked | "The game server doesn't allow this site to read its files (CORS). Host: see docs/streaming-protocol.md 1.5." |
| No Range support, file too big | "This game is N MB, too big to load into memory on this device (limit N MB). The game server needs Range support to stream it." (shown before any download) |
| Whole mode, file too big | "This game is N MB, too big to load into memory on this device (limit N MB). Set Streaming mode to Auto in the settings to stream it." |
| Archive that can't be unpacked (password, multi-part RAR, damaged, unsupported method) | "Couldn't unpack the RAR archive: …" (or 7z / zip) with the reason |
| 404 | "Game file not found: <path>" |
| File changed | "The game file changed on the server while playing. Reload to start again." |
| Auth failed after refresh | "Not allowed to read the game files (signed in? link expired?)." |
| Server gone during play | "Lost the connection to the game server." |
| Unknown manifest version | "This game list needs a newer EmulatorStream.js (manifest version N)." |

## Appendix A: server examples

**nginx** (Range + validators are built in):
```nginx
location /games/ {
    alias /srv/games/;
    gzip off;
    add_header Cache-Control "no-store" always;
    add_header Access-Control-Allow-Origin "https://play.example" always;
    add_header Access-Control-Expose-Headers "Content-Range, Content-Length, Accept-Ranges, ETag, Last-Modified" always;
    if ($request_method = OPTIONS) {
        add_header Access-Control-Allow-Origin "https://play.example";
        add_header Access-Control-Allow-Methods "GET";
        add_header Access-Control-Allow-Headers "Range, If-Range, Authorization";
        add_header Access-Control-Max-Age 86400;
        return 204;
    }
}
```

**Caddy** (`file_server` handles Range/ETag):
```caddy
handle_path /games/* {
    root * /srv/games
    header Cache-Control "no-store"
    header Access-Control-Allow-Origin "https://play.example"
    header Access-Control-Expose-Headers "Content-Range, Content-Length, Accept-Ranges, ETag, Last-Modified"
    @preflight method OPTIONS
    handle @preflight {
        header Access-Control-Allow-Methods "GET"
        header Access-Control-Allow-Headers "Range, If-Range, Authorization"
        header Access-Control-Max-Age 86400
        respond 204
    }
    file_server
}
```

**S3 / R2 bucket CORS**:
```json
[{ "AllowedOrigins": ["https://play.example"], "AllowedMethods": ["GET"],
   "AllowedHeaders": ["Range", "If-Range", "Authorization"],
   "ExposeHeaders": ["Content-Range", "Content-Length", "Accept-Ranges", "ETag", "Last-Modified"],
   "MaxAgeSeconds": 86400 }]
```

**Dev server**: `node tools/emulatorstream/dev-server.mjs --games DIR` does Range, strong `ETag` + `If-Range`,
CORS (incl. the preflight above) and `no-store`. `--no-range` makes it ignore Range on game files, to test the
memory-only fallback. `--token T` answers `401` unless `Authorization: Bearer T` is sent, to test bearer auth.
Test page: `tools/emulatorstream/test.html?manifest=/games/x/manifest.json` (`&token=` / `&gettoken=` for bearer).
Client tests: `node tools/emulatorstream/test-stream.mjs`.

## Appendix B: manifest tool

`tools/emulatorstream/manifest.mjs` (Node 22.2+, no dependencies) only reads game files.

```
node tools/emulatorstream/manifest.mjs generate <file|dir> [file...] [--out F] [--base URL] [--system S] [--no-hash]
node tools/emulatorstream/manifest.mjs validate manifest.json [--dir DIR [--hash]] [--probe [URL]] [--origin O]
```

- `generate` follows cue / m3u / gdi / ccd references (warns when a reference only matches ignoring case), adds
  sha1 + crc32, writes a zip index for zips (offsets from the local headers, zip64 supported) and turns a single
  `(Disc N)` file into the whole set with a `generated` m3u and `discs[]` (`--no-siblings` to stop).
- `--ra-hash` (with `--system`, or `--ra-console N`) adds RetroAchievements hashes: `raHash` for the game and for
  each disc. It runs `tools/emulatorstream/rahash/rahash.cjs` (rcheevos' own hashing plus a CHD reader, built to wasm,
  so it runs anywhere Node does). Only a few sectors of each disc are read.
- `validate` checks the schema rules plus cross-references (boot/discs/m3u lines exist, no secrets, zip entries inside
  the file). `--dir` compares sizes (and hashes with `--hash`) with a local folder. `--probe` checks a server: `206`
  + size, no `Content-Encoding`, `If-Range` with the current validator gives `206` and a stale one gives `200`, CORS
  headers with `--origin`.
- Tests: `node tools/emulatorstream/test-manifest.mjs`.
