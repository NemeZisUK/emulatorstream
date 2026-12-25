# RetroAchievements

EmulatorStream.js can track [RetroAchievements](https://retroachievements.org) for the player's own RA account.
It's off unless the host sets a proxy URL.

## Status

- **Softcore only.** RetroAchievements only accepts hardcore unlocks from emulators it has approved. EmulatorStream.js
  identifies itself honestly (`EmulatorStream.js/<version> (Web) rcheevos <core>/<version>`), so hardcore is turned off
  until the client is approved.
- Only cores rebuilt with `patches/RetroArch/0003-emulatorjs-cheevos.patch` have achievements. Older core builds simply
  ignore the settings.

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
| `EJS_raHash` | RA game hash (32 hex characters, or a function returning one). Use it for images the core can't hash itself, such as CHD discs. |
| `EJS_raBadges` | `false` skips downloading the achievement badge images (one request per achievement, plus locked versions, at game start). |
| `EJS_raHardcore` | `true` asks for hardcore mode. It has no effect until RetroAchievements approves the client (see Status). |
| `EJS_achievements` | `false` turns achievements off even when a proxy is set. |

To get a token from a host's own code, exchange the password once: `EJS_Cheevos.login({ proxy, user, password })` in
`data/src/cheevos.js` returns `{ user, token }`. Keep the token and throw the password away.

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
