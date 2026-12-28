# Switching from EmulatorJS

EmulatorStream.js reads the same page settings (`EJS_*` globals) as EmulatorJS, so an existing EmulatorJS site can
switch without changing its pages. The safest way is to put EmulatorStream.js **next to** your current `data/`
folder, so going back is a one-line change.

Using RomM? Don't swap files by hand, use the RomM add-on instead: [romm.md](romm.md).

## 1. Download

Get `emulatorstream-data-<version>.zip` from the
[latest release](https://github.com/NemeZisUK/emulatorstream/releases/latest) and unpack it. Each release zip is the
complete player, not an update: you don't need an earlier version, and updating later means replacing the folder
with the new one. It has:

```
data/               the player: loader.js, emulator.min.js, cores/, compression/, localization/, bios/, src/
check-install.mjs   checks a data/ folder against your pages (step 3)
LICENSE, THIRD_PARTY.md, README.md
```

## 2. Install next to the old folder

Copy the zip's `data/` folder to your site under a new name, for example `data-emustream/`, and leave your old
`data/` folder where it is:

```
your-site/
  data/              ← stock EmulatorJS, unchanged
  data-emustream/    ← EmulatorStream.js
  play.html
```

## 3. Check your pages (optional, needs Node.js 18+)

```
node check-install.mjs your-site/data-emustream your-site
```

It looks for every `EJS_core = "..."` in your site's files and reports:

- **ERROR**: a system or core your pages use that this folder doesn't have, or a core name this version doesn't know.
- **WARNING**: cores that need a cross-origin isolated page (PSP, DOSBox Pure, YabaSanshiro, Amiga CD32/CDTV) and
  cores licensed for **non-commercial use only** (no ads, paywalls or selling access, see
  [THIRD_PARTY.md](../THIRD_PARTY.md)).
- **note**: things to check by hand (an `EJS_core` set from code, cores players can switch to that are missing).

Exit code 0 = nothing to fix, 1 = a core your pages use is missing, 2 = the folder isn't a player folder.
Add `--json` for a machine-readable report.

## 4. Point the page at it

In the page that starts the player, change the loader and, if the page sets it, `EJS_pathtodata`:

```html
<script>
  window.EJS_pathtodata = "data-emustream/";   // only if your page sets it; otherwise the loader's folder is used
</script>
<script src="data-emustream/loader.js"></script>
```

Everything else on the page stays as it is. Open a game and check the browser console: the player names itself
`EmulatorStream.js v<version>` in its menu.

Once you're happy, you can delete the old folder, or rename `data-emustream/` to `data/` and undo step 4.

## 5. Going back

Change step 4 back. Stock EmulatorJS works again, and nothing it stored is deleted:

| What | After switching | After going back |
|---|---|---|
| In-game saves made with EmulatorJS (IndexedDB `/data/saves`) | **copied** into EmulatorStream.js the first time each game runs; the old database is only read | still there, as they were |
| Browser save state made with EmulatorJS (`EmulatorJS-states`) | **copied** into state slot 1 (if slot 1 is empty) | still there, as it was |
| Progress made while on EmulatorStream.js | kept in IndexedDB `EmulatorStream-saves` (or the storage your page picked) | **not** visible to EmulatorJS: use **Export Save File** in EmulatorStream.js first, then **Import Save File** in EmulatorJS |
| Cached cores | same cache database (`EmulatorJS-Cache`), separate entries (different URLs and build numbers) | EmulatorJS uses its own entries |
| Player settings, controls, cheats (localStorage `ejs-settings` + one key per game) | read and kept; a control map that was still the old default moves to the new per-system layout | shared: EmulatorJS reads what was saved last, ignores options it doesn't know. If controls feel wrong, reset them in its Control Settings |

Saves are per browser and per site (origin), so this only works on the same domain. Moving the player to a new
domain starts with empty saves, as with stock EmulatorJS.

## What behaves differently

- **Games are streamed**, not downloaded first, when the server answers HTTP Range requests (almost every web server
  does). If it doesn't, the whole file is downloaded as before. Games are no longer cached in IndexedDB.
- **No `cdn.emulatorjs.org` requests.** A core missing from `cores/` gives "Error downloading core" and a console
  message naming the file. Copy the core in, or set `EJS_cdnFallback = true` to let the player try the EmulatorJS CDN.
- **Threaded cores** need a cross-origin isolated page. Without it, the player says so instead of starting. See
  [cross-origin-isolation.md](cross-origin-isolation.md) (server headers, or the included service worker `coi-sw.js`).
- **Saves** go into one folder per game ([saves.md](saves.md)), and states into slots 1-9 plus auto.
- **Archives:** game zips are streamed or mounted member by member; 7z and RAR/RAR5 are unpacked in memory.
- **Core options and controller layouts** have new defaults for some systems ([controls.md](controls.md)); settings a
  player already saved are kept.

The full list of page settings, including the new ones, is in [embedding.md](embedding.md).

## Versions

Release notes give the EmulatorJS version each release is based on. EmulatorStream.js keeps that version's page
API; settings EmulatorJS adds later appear here after an upstream merge.
