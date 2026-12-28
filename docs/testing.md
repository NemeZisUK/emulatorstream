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

Step 20 cores, run 2026-12-28 (same browsers, same rig, RetroAchievements logged in). SuperGrafx games run on
`mednafen_pce` (the core spots them by checksum and switches to SuperGrafx mode, so no separate core is needed):

| System | Core | Edge | Chrome | Firefox | RA game id |
|---|---|---|---|---|---|
| Vectrex | vecx | ✅ 1.9 s | ✅ 1.5 s | ✅ 2.7 s | 4465 |
| Odyssey² / Videopac | o2em | ✅ 1.0 s | ✅ 0.9 s | ✅ 1.5 s | 16959 |
| Channel F | freechaf | ✅ 0.9 s | ✅ 0.9 s | ✅ 2.2 s | 10303 |
| Pokémon Mini | pokemini | ✅ 0.8 s | ✅ 0.8 s | ✅ 1.5 s | 11781 |
| Watara Supervision | potator | ✅ 0.8 s | ✅ 1.0 s | ✅ 1.4 s | 17601 |
| Mega Duck | sameduck | ✅ 0.9 s | ✅ 0.8 s | ✅ 1.5 s | 10786 |
| Uzebox | uzem | ✅ 1.5 s | ✅ 0.8 s | ✅ 1.6 s | 24716 |
| SuperGrafx (1941) | mednafen_pce | ✅ 1.3 s | ✅ 1.1 s | ✅ 1.8 s | 6205 |
| SuperGrafx (Daimakaimura) | mednafen_pce | ✅ 1.2 s | ✅ 1.1 s | ✅ 1.9 s | 9212 |

Step 21 cores, run 2026-12-28 (same browsers, same rig, RetroAchievements logged in). RetroAchievements has no
Enterprise, Thomson or SAM Coupé sets, so those rows check boot, sign-in and storage only:

| System | Core | Edge | Chrome | Firefox | RA game id |
|---|---|---|---|---|---|
| Game Boy (Super Mario Land) | sameboy | ✅ 1.9 s | ✅ 1.7 s | ✅ 6.3 s | 504 |
| Game Boy Color (Donkey Kong Country) | sameboy | ✅ 1.4 s | ✅ 1.4 s | ✅ 1.9 s | 5021 |
| NES (Mega Man) | mesen | ✅ 1.1 s | ✅ 1.1 s | ✅ 1.6 s | 1448 |
| Enterprise 64/128 (Catacomb) | ep128emu | ✅ 1.0 s | ✅ 1.0 s | ✅ 1.8 s | – |
| Thomson TO8 (Pulsar II) | theodore | ✅ 1.0 s | ✅ 0.9 s | ✅ 1.6 s | – |
| SAM Coupé (13 Out, MGT) | simcp | ✅ 1.4 s | ✅ 1.1 s | ✅ 1.8 s | – |

Times are page load to "started". Matrix E passed for every case: no ROM, BIOS or patch bytes stored. Battery and
backup-RAM files in the `EmulatorStream-saves` database are allowed (YabaSanshiro keeps an 8 MiB backup cartridge
per game there).

Fixed during the run: Firefox showed repeated "Closed before resume completed" errors on px68k and hatari. Their audio
restarts at boot, and RetroArch's web audio driver closed the AudioContext while `resume()` calls were still
pending. RetroArch patch `0005-webaudio-catch-resume-close.patch` handles both promises; px68k and hatari are
rebuilt with it, and the other cores pick it up at their next rebuild.

### B: streaming under load

Run 2026-12-26: Edge 159, headless. The dev server throttled the game data only (`--throttle <Mbit> --latency <ms>`);
the page and cores came from an unthrottled server. Test titles: CD = Alien Trilogy (PS1, CHD, pcsx_rearmed, intro
FMV), DOS = Discworld (zip with seek index, dosbox_pure), floppy = Mortal Kombat II (4 ADFs, puae, one drive),
archive = Soccer Kid (CD32, 625 MB zip, plain URL). After start, each run was measured for 30 s: the time the core was
blocked waiting for data, and frame gaps of 1 s or more.

All 40 cases passed: the game started, no read errors, nothing stored (matrix E).

Each cell: start time / time blocked in the 30 s window / frame gaps ≥ 1 s.

| Link | CD | DOS | Floppy | Archive |
|---|---|---|---|---|
| full | 1.7 s / 0.6 s / 0 | 2.1 s / 0 s / 0 | 1.6 s / 0 s / 0 | 9.7 s / 0.9 s / 0 |
| 20 Mbit, 0 ms | 1.4 s / 1.0 s / 0 | 2.3 s / 0 s / 0 | 2.2 s / 0 s / 0 | 11.7 s / 1.2 s / 0 |
| 20 Mbit, 50 ms | 1.5 s / 1.7 s / 0 | 2.9 s / 0 s / 0 | 2.0 s / 0 s / 0 | 11.5 s / 2.8 s / 0 |
| 20 Mbit, 150 ms | 2.3 s / 2.7 s / 0 | 4.7 s / 0 s / 0 | 1.9 s / 0 s / 0 | 18.7 s / 4.6 s / 0 |
| 8 Mbit, 0 ms | 1.8 s / 1.3 s / 0 | 2.6 s / 0 s / 0 | 2.3 s / 0 s / 0 | 12.1 s / 2.3 s / 0 |
| 8 Mbit, 50 ms | 1.7 s / 1.8 s / 0 | 3.7 s / 0 s / 0 | 2.3 s / 0 s / 0 | 16.5 s / 3.5 s / 0 |
| 8 Mbit, 150 ms | 3.4 s / 3.6 s / 0 | 6.9 s / 0 s / 0 | 2.5 s / 0 s / 0 | 23.0 s / 6.2 s / 0 |
| 2 Mbit, 0 ms | 2.6 s / 19.3 s / 1 | 3.6 s / 0 s / 0 | 5.0 s / 0 s / 0 | 38.5 s / 9.9 s / 3 |
| 2 Mbit, 50 ms | 3.1 s / 19.8 s / 1 | 5.2 s / 0 s / 0 | 5.0 s / 0 s / 0 | 43.1 s / 11.7 s / 5 |
| 2 Mbit, 150 ms | 3.9 s / 21.4 s / 5 | 7.7 s / 0 s / 0 | 5.3 s / 0 s / 0 | 49.9 s / 15.2 s / 9 |

- CD: 8 Mbit or more plays the intro FMV with short pauses (longest 1.3 s at 8 Mbit + 150 ms). At 2 Mbit the
  FMV is blocked for about two thirds of the time (45-52 fps instead of the browser's full rate): a 2x CD needs about
  2.8 Mbit, so below that the stream can't keep up.
- DOS: no stalls after start at any speed; latency only adds to the start time.
- Floppy: each disk is fetched whole when it's inserted (0.9 MB), so there are no stalls; start time follows the link speed.
- Archive: the slowest case. About 8.3 MB of zip directory and first members are read before start, so start time
  tracks latency and bandwidth (10-50 s), and at 2 Mbit single reads blocked for up to 10.7 s.
- Memory: wasm heap 512 MB for pcsx_rearmed and 128 MB for the others; JS heap 14-82 MB; stream block cache 0-39 MB.

### C: network routes

Run 2026-12-26: Edge 159, headless, on a laptop on home Wi-Fi. The game data came from the reference server
(`server.mjs` in a `node:22-alpine` container, library mounted read only, existing seek indexes, COOP/COEP, CORS `*`)
on a separate machine on the same LAN. The same server was reached at its LAN address and its Tailscale address; the page and cores came from
the laptop. Same four titles and 30 s window as B.

All 8 cases passed: the game started, no read errors, nothing stored (matrix E).

Each cell: start time / time blocked in the 30 s window / frame gaps ≥ 1 s.

| Route | CD | DOS | Floppy | Archive |
|---|---|---|---|---|
| localhost (B "full") | 1.7 s / 0.6 s / 0 | 2.1 s / 0 s / 0 | 1.6 s / 0 s / 0 | 9.7 s / 0.9 s / 0 |
| LAN | 2.2 s / 0.7 s / 0 | 1.3 s / 0 s / 0 | 1.5 s / 0 s / 0 | 6.8 s / 0.8 s / 0 |
| Tailscale | 1.0 s / 0.5 s / 0 | 1.6 s / 0 s / 0 | 1.5 s / 0 s / 0 | 4.5 s / 0.7 s / 0 |

- Tailscale took a direct path (`tailscale ping`: 1 ms, via the LAN address), so it behaves like the LAN plus
  WireGuard; the two routes are within run-to-run noise of each other. Measured rate 16-43 Mbit on the Wi-Fi link,
  round trip 16-53 ms for block reads.
- The longest single read in the window was 0.39 s (CD) and 0.67 s (archive); no frame gap reached 1 s.
- A relayed (DERP) or long-distance Tailscale path wasn't tested; B's latency rows (50 and 150 ms) are the stand-in
  for those. Tailscale Funnel (public internet) was not run.

### D: hosts

Run 2026-12-26: Edge 159, headless, current client (`data/` and the minified build). Games from the library
drive, read only. All 45 cases passed: game started, right core, no page errors, nothing from the CDN.

| Host | Setup | Cases | Result |
|---|---|---|---|
| Static site, isolated | `static-site.mjs` output (1656 games, 11 systems) served by the dev server with COOP/COEP | 12 (list page + 11 games) | 12/12 |
| Static site, no headers | Same output on plain `http-server` (no COOP/COEP, `coi-sw.js` does isolation), games and BIOS from another origin | 5 (list page + 4 games) | 5/5 |
| Reference server | `server.mjs` with one config file: library, BIOS, seek indexes, DOS hints, save store, site built at start | 11 (list page + 9 games + save store) | 11/11 |
| RomM overlay | Live RomM with the overlay installed: player boots, RomM theme preset, F1 menu, state browser hidden | 4 (PS1 CHD, Mega CD CHD, Mega Drive zip, DOS) | 4/4 |
| RomM save sync | RomM's own save/state sync driving our fork: state and save upload, resume from newest, our store off | 13 checks | 13/13 |

Start time / MB fetched before start (whole-loaded files such as cartridges and the CD32 zip show 0 MB streamed):

| Game | Static, isolated | Static, no headers | Reference server |
|---|---|---|---|
| PS1 CHD (Alien Trilogy) | 1.3 s / 9.4 MB | 1.1 s / 10.9 MB | 1.3 s / 9.5 MB |
| Mega CD CHD (Final Fight CD) | 2.1 s / 2.1 MB | 1.4 s / 2.1 MB | 1.1 s / 2.1 MB |
| DOS zip + hint + index (Discworld) | 1.6 s / 19.3 MB | 1.2 s / 20.8 MB | 1.4 s / 16.5 MB |
| Amiga CD32 zip (Akira, threads) | 4.0 s | 4.9 s | 2.9 s |
| PS1 two-disc set (Retaliation) | 1.1 s / 5.7 MB | | 1.2 s / 5.2 MB |
| PSP CHD (Lumines, threads) | 2.1 s / 8.6 MB | | 2.2 s / 8.3 MB |
| CDTV CHD | 2.9 s / 2.8 MB | | |
| PC-FX CHD | 2.0 s / 4.2 MB | | |
| Neo Geo CD CHD | 1.5 s / 2.3 MB | | |
| X68000 m3u (2 disks) | 1.4 s / 2.4 MB | | |
| Mega Drive zip | 1.0 s | | 0.9 s |
| DOS small zip (Keen 4) | | | 1.1 s |

- The reference server's "first play waits for the index" case reused an index from an earlier run, so it measured a
  second play; the first-index wait (49 s for Discworld from the library drive) was measured when `server.mjs` was built.
- The site with no headers lists 609 games because the rig built it from 5 systems (CD32, CDTV, DOS, Mega CD, PS1).

### F: phone checklist

Manual, on an Android phone in Chrome (Firefox optional). Host = the live RomM install with the overlay, at its
HTTPS address. Before starting: Tailscale on the phone (for the 4G rows), a Bluetooth pad paired, phone volume up,
and Chrome → Settings → Site settings → All sites → the RomM site → **Clear & reset** so the run starts clean.

Test games: PS1 CHD (Alien Trilogy), Mega Drive zip, DOS zip (Discworld), Mega CD CHD (Final Fight CD).

**1. Wi-Fi, touch only** (run all four games)

| # | Check | Pass when |
|---|---|---|
| 1.1 | Open the game, press Play | Loading steps show, then the game runs; start time noted |
| 1.2 | Sound | Plays after the first tap, no crackle |
| 1.3 | On-screen pad | Shows over the game, D-pad + buttons work, no page scroll or zoom while pressing |
| 1.4 | Button names | On-screen buttons use the console's names (Mega Drive A/B/C, PS1 shapes) |
| 1.5 | Rotate the phone | Picture and pad re-lay out in portrait and landscape |
| 1.6 | Menu bar | Tap the game to show it; Settings, Disks and Fullscreen open and close |
| 1.7 | Fullscreen | Goes fullscreen, back button leaves it without closing the game |
| 1.8 | Streaming badge | Shows on CD/DOS games; Stream info shows MB read and link speed |
| 1.9 | DOS keyboard | Discworld: on-screen keyboard or tap-to-click gets you into the game |

**2. Bluetooth pad** (PS1 + Mega Drive)

| # | Check | Pass when |
|---|---|---|
| 2.1 | Connect | Press a button: pad is picked up, on-screen pad hides |
| 2.2 | Pad picture | Pause menu picture matches the pad type (Xbox / PlayStation / Nintendo) |
| 2.3 | Layout | Mega Drive A/B/C = left/bottom/right face buttons; Start works |
| 2.4 | Menu nav | Select+Start opens the menu; D-pad moves, A/✕ selects, B/○ backs out |
| 2.5 | Turn the pad off | On-screen pad comes back, game keeps running |

**3. Saves** (PS1 or Mega Drive)

| # | Check | Pass when |
|---|---|---|
| 3.1 | Save state, then load it | Game returns to the saved point |
| 3.2 | Close the tab, reopen the game | RomM offers the newest state, it loads |

**4. 4G with Tailscale** (Wi-Fi off; PS1 + DOS)

| # | Check | Pass when |
|---|---|---|
| 4.1 | Start time | Game starts; time noted next to the Wi-Fi time |
| 4.2 | PS1 intro FMV | Plays; note how many pauses and how long |
| 4.3 | Slow-link notice | If it appears, the text makes sense; game still runs |
| 4.4 | Data used | Stream info MB is far below the game's full size |

**5. Nothing kept** (after all of the above)

| # | Check | Pass when |
|---|---|---|
| 5.1 | Chrome → Site settings → the RomM site → storage | Size is cores + saves only (tens of MB), not the size of the games played |
| 5.2 | Phone stayed cool / no reload | Chrome didn't reload the tab for memory during any game |

Results (fill in: ✅ / ❌ + note, start times in seconds):

| Phone + Chrome version | Network | 1 | 2 | 3 | 4 | 5 | Notes |
|---|---|---|---|---|---|---|---|
| Android, Chrome | Wi-Fi | ✅ | ✅ | ✅ | – | ✅ | PS1 on RomM ran first time. Fixed after the first run: badge wording ("waited" vs "slow"), PS1 touch pad shapes + D-pad, touch pads for every system |
| Android, Chrome | 5G + Tailscale | – | – | – | ✅ | ✅ | CD32 (threads) needed the reload-for-isolation fix when Play is pressed inside RomM; passed after it |

Overall: the tester reported the phone checklist as passing on Android on 2026-12-27.

## Known limits

- Safari and iOS are untested (no Apple device). Android Chrome passed the phone checklist (§F).
- Firefox in the rig is Playwright's Firefox build (162), not the stock release.
- Firefox starts games about 1.5× slower than Edge and Chrome; Nintendo 64 is the slowest core in every browser (15-19 s).
- YabaSanshiro: RetroAchievements finds the game, but none of its memory addresses are valid, so its achievements
  can't unlock (yabause works).
- Streaming below about 3 Mbit stalls FMV on 2x CD systems, and large zip archives take 40-50 s to start at 2 Mbit.
- The slow-connection check doesn't run for DOS games streamed from a zip, so no slow-link notice is shown for them.
- No RetroAchievements hash for X68000, CD32, CD-i and Mega CD in this run; the Atari ST, Amiga and DOS test games
  aren't in the RetroAchievements database.
