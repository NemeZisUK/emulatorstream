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
| `EJS_raUser` | The player's RA user name. |
| `EJS_raToken` | The player's RA login token. Never pass a password. |
| `EJS_raHash` | RA game hash (32 hex characters, or a function returning one). Use it for images the core can't hash itself, such as CHD discs. |
| `EJS_achievements` | `false` turns achievements off even when a proxy is set. |

To get a token, exchange the password once: `EJS_Cheevos.login({ proxy, user, password })` in `data/src/cheevos.js`
returns `{ user, token }`. Keep the token and throw the password away.

## Events

`emulator.on("achievement", e => …)` receives:

| `type` | Fields |
|---|---|
| `login` | `title` = display name (or the error text), `value` = 0 on success, else an rcheevos error code |
| `game` | `id` = RA game id, `title`, `description` = hash, `value` = number of achievements; `id` 0 = not identified or failed |
| `unlock` | `id` = achievement id, `title`, `description`, `value` = points |

`emulator.cheevosInfo()` returns `{ configured, user, requests, events }`.

RetroArch's own pop-ups (game placard, unlocks, leaderboards) are drawn on the game screen as well.
