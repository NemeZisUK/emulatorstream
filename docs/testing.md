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

| System | Core | Edge | Chrome | Firefox |
|---|---|---|---|---|
| NES | fceumm | | | ✅ 1.6 s |
| PC Engine CD | mednafen_pce | | | ✅ 3.4 s |
| DOS | dosbox_pure | | | ✅ 1.8 s |

Times are page load to "started". A full run of all 24 cases per browser is still to do.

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
