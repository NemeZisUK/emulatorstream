# RetroAchievements

EmulatorStream.js can track [RetroAchievements](https://retroachievements.org) for the player's own RA account.
It's off unless the host sets a proxy URL.

## Status

- **Softcore only.** RetroAchievements only accepts hardcore unlocks from emulators it has approved. EmulatorStream.js
  identifies itself honestly (`EmulatorStream.js/<version> (Web) rcheevos <core>/<version>`), so hardcore is turned off
  until the client is approved.
- Only cores rebuilt with `patches/RetroArch/0003-emulatorjs-cheevos.patch` have achievements. Older core builds simply
  ignore the settings. Every core in `data/cores` is built with it (see [Tested cores](#tested-cores)).

## Why a proxy is needed

The RA API (`https://retroachievements.org/dorequest.php`) sends no CORS headers, so a web page can't call it. Browsers
also can't set the `User-Agent` header, which RA uses to recognise the client. The page sends every RA request to a
small proxy on the host instead:

```
POST|GET <proxy url>
X-RA-Target: <full RA URL>          (only retroachievements.org/dorequest.php and media/i.retroachievements.org *.png)
X-RA-User-Agent: <client UA>        (anything that doesn't start with "EmulatorStream.js/<version>" is replaced)
Content-Type: application/x-www-form-urlencoded   (POST only)
```

The reference proxy is `tools/emulatorstream/ra-proxy.mjs` (`createRaProxyHandler`, mounted by `dev-server.mjs
--ra-proxy` at `/ra`). It never logs request bodies, because those carry the player's token (or password at login). Any
proxy that keeps those rules will work. Cross-origin pages need `Access-Control-Allow-Headers: X-RA-Target,
X-RA-User-Agent, Content-Type`.

## Host settings

| Setting | Meaning |
|---|---|
| `EJS_raProxy` | Proxy URL (relative URLs are resolved against the page). Without it, achievements are off. |
| `EJS_raUser` + `EJS_raToken` | The player's RA user name and login token, from the host's own account system. Never pass a password. When both are set, the player can't sign in or out in the menu. |
| `EJS_raAccount` | Function returning `{ user, token }` (or a promise of it), called once before the game starts. Use it when the token is looked up on demand, e.g. the RA account linked to the site's logged-in user. Returning nothing or throwing leaves achievements off for that game (console warning). Locks the menu like `EJS_raUser`. |
| `EJS_raLogin` | `false` hides the player's own sign-in (only host accounts are used). |
| `EJS_raHash` | RA game hash (32 hex characters). Wins over the manifest `raHash`. A function is called with the disc path being inserted (`""` for the game load) and returns a hash, or nothing to fall back to the manifest/core. |
| `EJS_raBadges` | `false` skips downloading the achievement badge images (one request per achievement, plus locked versions, at game start). |
| `EJS_raHardcore` | `true` asks for hardcore mode. It has no effect until RetroAchievements approves the client (see Status). |
| `EJS_achievements` | `false` turns achievements off even when a proxy is set. |

To get a token from a host's own code, exchange the password once: `EJS_Cheevos.login({ proxy, user, password })` in
`data/src/cheevos.js` returns `{ user, token }`. Keep the token and throw the password away.

## Game hashes (CHD and other discs)

RA finds the game by a hash of the image. Cores hash carts, bin/cue and iso themselves, reading only a few sectors
through the stream layer. **They can't hash CHD**: the CD cores are built without RetroArch's CHD reader (`noCHD`), so
a CHD game without a supplied hash is simply not identified (the game runs, no achievements).

The hash then comes from the manifest: `manifest.mjs generate … --system psx --ra-hash` adds `raHash` (the game) and
`discs[].raHash` (each disc of a set). The tool runs `tools/emulatorstream/rahash/rahash.cjs`: rcheevos' own hashing
plus a CHD reader, built to wasm, so it runs wherever Node does. It reads only the few sectors the hash needs (about
1 s for a 2-disc PS1 set from a network drive). A CHD and its bin/cue give the same hash.

Order used by the client: `EJS_raHash` → manifest `raHash` (first disc when missing) → the core hashes the file. On a
disc swap: the host function, then the matching `discs[].raHash` (by path, then file name), else the core hashes the new
disc. rcheevos has no hash for CD-i or Amiga CDTV/CD32 discs, so those have no achievements.
Tested consoles: PS1, PC Engine CD, PC-FX, 3DO, Neo Geo CD, PSP (DVD CHD), Saturn, Mega CD.

## Player sign-in

With a proxy set and no host account, the settings menu has a **RetroAchievements** section:

- **Not signed in → Sign in…** opens a form (user name + password). The password is sent once, through the proxy, for
  a token. Only `{ user, token }` is kept, in `localStorage` key `EmulatorStream-ra-account` (per site). The password
  is never stored.
- **Signed in as … → Sign out** forgets the token.
- The core reads the account when the game starts, so after signing in or out the player gets a **Reload now / Later**
  choice. Reload stores in-game saves (and the auto state, if on) first.
- With a host account the section only shows "Signed in by this site as …".
- The section also shows the mode (Softcore / Hardcore).

`emulator.on("cheevosAccount", e => …)` fires with `{ signedIn, user }` after a menu sign-in or sign-out.

## Hardcore rules

When hardcore is active (approved client, `EJS_raHardcore: true`, and an account), these are blocked, with an on-screen
"not allowed in hardcore mode" notice:

| Blocked | Where |
|---|---|
| Loading states | state slots, quick load, the auto state on start, `EJS_loadStateURL`, state file upload |
| Rewind | not enabled in retroarch.cfg; the rewind hotkey does nothing |
| Slow motion | menu setting and hotkey |
| Cheats | turning a cheat on |

Saving states is still allowed (RetroAchievements allows it; they just can't be loaded in hardcore).
`EJS_raHardcoreTest: true` turns the rules on before approval, for testing only. RetroAchievements still records the
unlocks as softcore then.

## Events

`emulator.on("achievement", e => …)` receives:

| `type` | Fields |
|---|---|
| `login` | `title` = display name (or the error text), `value` = 0 on success, else an rcheevos error code |
| `game` | `id` = RA game id, `title`, `description` = hash, `value` = number of achievements; `id` 0 = not identified or failed |
| `unlock` | `id` = achievement id, `title`, `description`, `value` = points |

`emulator.cheevosInfo()` returns `{ configured, user, source ("host" / "player" / "none"), canSignIn, hardcore,
accountError, requests, events }`.

RetroArch's own pop-ups (game placard, unlocks, leaderboards) are drawn on the game screen as well.

## Tested cores

Headless Edge, softcore, one game per core (2026-12-25). "Identified" = RA game id from the hash; disc systems used a
manifest `raHash`, cartridges were hashed by the core.

| Core | System | Test game | Result |
|---|---|---|---|
| `pcsx_rearmed`, `mednafen_psx_hw` | PlayStation | 007: The World Is Not Enough (CHD) | identified (15616) |
| `mednafen_pce` | PC Engine CD | 1552 Tenka Tairan (CHD) | identified (29309) |
| `mednafen_pcfx` | PC-FX | Akazukin ChaCha (CHD) | identified (16417) |
| `opera` | 3DO | Alone in the Dark (CHD) | identified (8368) |
| `neocd` | Neo Geo CD | Art of Fighting 3 (CHD) | identified (23897) |
| `ppsspp` | PSP | Alien Syndrome (CHD) | identified (30752) |
| `yabause`, `yabasanshiro` | Saturn | Astal (CHD) | identified (14511); YabaSanshiro needs a real BIOS |
| `genesis_plus_gx`, `picodrive` | Mega Drive | Sonic the Hedgehog 2 | identified (10) |
| `mgba` | GBA | Mirumo de Pon! 8 Nin no Toki no Yousei | identified (36483) |
| `virtualjaguar` | Jaguar | Rayman (7z) | identified (12684) |
| `mupen64plus_next` | N64 | Resident Evil 2 | identified (10077) |
| `bluemsx` | MSX | 1942 (C-BIOS) | identified (33969) |
| `genesis_plus_gx` | Mega CD | Final Fight CD (Europe, CHD, no `raHash`) | runs, not identified (CHD without a manifest hash) |
| `px68k` | X68000 | Bonanza Bros (m3u) | runs, not identified (no hash for m3u disk sets) |
| `hatari` | Atari ST | Monkey Island (zipped .st) | runs, unknown game |
| `puae` | Amiga / CD32 | Mortal Kombat II (ADF), Akira (CD32 zip) | runs, unknown game / no hash |
| `dosbox_pure` | DOS | Commander Keen 4 | runs, unknown game |
| `same_cdi` | CD-i | Pac-Panic (CHD) | runs, no hash (rcheevos has none for CD-i) |
| `vecx` | Vectrex | Armor Attack | identified (4465) |
| `o2em` | Odyssey² | Atlantis | identified (16959) |
| `freechaf` | Channel F | Dodge It | identified (10303) |
| `pokemini` | Pokémon Mini | Pokémon Party Mini | identified (11781) |
| `potator` | Watara Supervision | Alien | identified (17601) |
| `sameduck` | Mega Duck | Arctic Zone | identified (10786) |
| `uzem` | Uzebox | Arkanoid | identified (24716) |
| `mednafen_pce` | SuperGrafx | 1941: Counter Attack, Daimakaimura | identified (6205, 9212) |
| `sameboy` | Game Boy / Game Boy Color | Super Mario Land, Donkey Kong Country | identified (504, 5021) |
| `mesen` | NES | Mega Man | identified (1448) |
| `ep128emu` | Enterprise 64/128 | Catacomb | runs, unknown game (no RA system) |
| `theodore` | Thomson MO/TO | Pulsar II | runs, no hash (no RA system) |
| `simcp` | SAM Coupé | 13 Out | runs, unknown game (no RA system) |

The step 20 and step 21 rows were tested 2026-12-28 in Edge, Chrome and Firefox.

"Runs" means the core starts and signs in with achievements on; the game just isn't matched to an RA set.
