# EmulatorStream.js test results

What was tested, how, and the results. Run on Windows 11 with the dev server
(`tools/emulatorstream/dev-server.mjs --isolate`) unless a row says otherwise.

## Test matrix

| # | Area | What | How |
|---|---|---|---|
| A | Every core | One game per system: boots, audio, input, save/load state, BIOS, RetroAchievements game id | Automated, headless Edge, Chrome and Firefox |
| B | Streaming under load | CD, DOS, floppy and archive titles at full speed, 20, 8 and 2 Mbit, with 0, 50 and 150 ms added latency: start time, seek/FMV stalls, RAM use | Automated, throttled |
| C | Network routes | LAN and Tailscale (tailnet) | Laptop automated, phone manual |
| D | Hosts | RomM overlay, static site (`static-site.mjs`), reference server (`server.mjs`) | Automated |
| E | No copy kept | No ROM, BIOS or patch bytes in IndexedDB, Cache Storage or OPFS after each mode | Automated, after every game in A |
| F | Phone | Touch controls, Bluetooth pad, start time on 4G | Manual checklist |
| G | Safari / iOS | Same as F | **Untested** (no Apple device available) |

### How E is checked

After each game the rig reads every IndexedDB database, Cache Storage entry and OPFS file for the page origin.
Any record over 1 MB fails the run unless the player's own cache metadata marks it as a core, support file
or report. ROM, BIOS, Parent and Patch downloads are never stored (`NO_STORE_TYPES` in `data/src/cache.js`).

## Results

### A + E: every core

Run 2026-12-26: Edge 159, Chrome 159, Firefox 162 (Playwright build), headless, RetroAchievements logged in.

| System | Core | Edge | Chrome | Firefox | RA game id |
|---|---|---|---|---|---|
| PlayStation | pcsx_rearmed | ✅ 2.1 s | ✅ 1.8 s | ✅ 4.6 s | 15616 |
| PlayStation | mednafen_psx_hw | ✅ 1.3 s | ✅ 1.2 s | ✅ 2.0 s | 15616 |
| PC Engine CD | mednafen_pce | ✅ 1.9 s | ✅ 1.7 s | ✅ 2.7 s | 29309 |
| PC-FX | mednafen_pcfx | ✅ 1.5 s | ✅ 2.0 s | ✅ 2.7 s | 16417 |
| 3DO | opera | ✅ 2.9 s | ✅ 1.5 s | ✅ 2.3 s | 8368 |
| Neo Geo CD | neocd | ✅ 2.2 s | ✅ 1.4 s | ✅ 2.0 s | 23897 |
| PSP | ppsspp | ✅ 2.7 s | ✅ 2.4 s | ✅ 5.4 s | 30752 |
| Saturn | yabause | ✅ 1.4 s | ✅ 1.3 s | ✅ 2.7 s | 14511 |
| Saturn (no BIOS) | yabasanshiro | ✅ "BIOS missing" | ✅ "BIOS missing" | ✅ "BIOS missing" | – |
| Saturn | yabasanshiro | ✅ 3.5 s | ✅ 2.8 s | ✅ 3.1 s | 14511 |
| NES | fceumm | ✅ 1.0 s | ✅ 1.0 s | ✅ 1.5 s | 1460 |
| Mega Drive | genesis_plus_gx | ✅ 1.3 s | ✅ 1.3 s | ✅ 2.1 s | 10 |
| Mega Drive | picodrive | ✅ 1.2 s | ✅ 1.1 s | ✅ 1.7 s | 10 |
| Game Boy Advance | mgba | ✅ 1.5 s | ✅ 1.6 s | ✅ 2.2 s | 36483 |
| Jaguar | virtualjaguar | ✅ 1.7 s | ✅ 2.2 s | ✅ 2.3 s | 12684 |
| Nintendo 64 | mupen64plus_next | ✅ 15.1 s | ✅ 18.5 s | ✅ 17.8 s | 10077 |
| MSX | bluemsx | ✅ 1.4 s | ✅ 1.2 s | ✅ 4.2 s | 33969 |
| X68000 | px68k | ✅ 1.3 s | ✅ 1.4 s | ✅ 2.8 s | – (no hash) |
| Atari ST | hatari | ✅ 1.5 s | ✅ 1.4 s | ✅ 2.1 s | – (unknown game) |
| Amiga (ADF) | puae | ✅ 1.6 s | ✅ 1.8 s | ✅ 2.4 s | – (unknown game) |
| Amiga CD32 | puae | ✅ 2.7 s | ✅ 3.0 s | ✅ 3.8 s | – (no hash) |
| DOS | dosbox_pure | ✅ 1.3 s | ✅ 1.2 s | ✅ 1.8 s | – (unknown game) |
| CD-i | same_cdi | ✅ 1.9 s | ✅ 1.9 s | ✅ 2.7 s | – (no hash) |
| Mega CD | genesis_plus_gx | ✅ 1.3 s | ✅ 1.2 s | ✅ 3.2 s | – (no hash) |

Times are page load to "started". Matrix E passed for every case: no ROM, BIOS or patch bytes stored. Battery and
backup-RAM files in the `EmulatorStream-saves` database are allowed (YabaSanshiro keeps an 8 MiB backup cartridge
per game there).

Fixed during the run: Firefox showed repeated "Closed before resume completed" errors on px68k and hatari. Their audio
restarts at boot, and RetroArch's web audio driver closed the AudioContext while `resume()` calls were still
pending. RetroArch patch `0005-webaudio-catch-resume-close.patch` handles both promises; px68k and hatari are
rebuilt with it, and the other cores pick it up at their next rebuild.

### B: streaming under load

Not run yet.

### C: network routes

Not run yet.

### D: hosts

Not run yet.

### F: phone checklist

Not written yet.

## Known limits

- Safari and iOS are untested.
- Firefox in the rig is Playwright's Firefox build (162), not the stock release.
- Firefox starts games about 1.5× slower than Edge and Chrome; Nintendo 64 is the slowest core in every browser (15-19 s).
- YabaSanshiro: RetroAchievements finds the game, but none of its memory addresses are valid, so its achievements
  can't unlock (yabause works).
- No RetroAchievements hash for X68000, CD32, CD-i and Mega CD in this run; the Atari ST, Amiga and DOS test games
  aren't in the RetroAchievements database.
