# Cross-origin isolation (threads)

Some cores run threads (Web Workers sharing memory through `SharedArrayBuffer`). Browsers only allow that on a
**cross-origin isolated** page: served over HTTPS (or `http://localhost`) with these two headers on the HTML page:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`require-corp` is the recommended value: every current browser supports it, Safari/iOS included.
`credentialless` also works in Chrome/Edge/Firefox (not Safari) and is easier if the page embeds third-party images
or scripts that don't send CORP/CORS headers.

## Which games need threads

| Core | When |
|---|---|
| `ppsspp` (PSP), `dosbox_pure` (DOS), `azahar` (3DS), `yabasanshiro` (Saturn) | always (no single-thread build) |
| `puae` (Amiga) | CD32 and CDTV discs: a `.chd/.cue/.ccd/.iso/.nrg/.mds` boot file, "CD32"/"CDTV" in the path, or `puae_model_cd`/`puae_model` set to CD32/CDTV |

Everything else runs without threads, so it works on any page.

## `EJS_threads`

| Value | Behaviour |
|---|---|
| not set (default) | **auto**: threads only for the games above; on an isolated page the player can still turn threads on in Settings |
| `true` | use the threaded core when the page is isolated; on a page that isn't, fall back to the single-thread core (console warning) |
| `false` | never use threads; games that need them show an error |

When a game needs threads and the page isn't isolated (or `EJS_threads = false`), the player sees *"This game needs
threads, which this page can't use"* and the console says which headers are missing.

## No control over headers: `EJS_coiServiceWorker`

If the host can't add those headers (static hosting, shared hosting), EmulatorStream.js can add them itself with a
small service worker, `data/coi-sw.js`. It is opt-in:

```js
EJS_coiServiceWorker = "coi-sw.js";            // URL of coi-sw.js, relative to the page; true means the same
EJS_coiServiceWorker = "coi-sw.js?coep=credentialless";  // COEP value (default require-corp)
EJS_coiServiceWorker = false;                  // remove a previously installed one
```

- **First visit reloads the page once** to come back isolated; later visits are isolated straight away.
- HTTPS (or `localhost`) only, like all service workers.
- **Scope:** a service worker can only control pages in its own folder or below. Copy `coi-sw.js` next to the page
  (or higher up), or serve it with `Service-Worker-Allowed: /` if it stays in `data/`.
- It only changes page navigations. Game data, cores and scripts never pass through it, so streaming isn't slowed.
- If it fails (wrong scope, private window, browser setting), the page loads once without threads and the console
  says why. It never reloads more than once.
- Leaving out `EJS_coiServiceWorker` does not remove an installed worker; set it to `false` to remove it.
- `Cross-Origin-Opener-Policy: same-origin` cuts the link to popups/openers (e.g. OAuth popups) on that page. That
  applies to the header and service worker alike.

## Game files on another origin

The client loads game files with CORS `fetch`, so under `require-corp` a game server on another origin needs only
the CORS headers from [streaming-protocol.md](streaming-protocol.md) §1.5; it doesn't need
`Cross-Origin-Resource-Policy`. Images or scripts the host page loads without CORS do need
`Cross-Origin-Resource-Policy: cross-origin` (or `same-site`) from their server.

## Testing

```
node tools/emulatorstream/dev-server.mjs --isolate                      # require-corp
node tools/emulatorstream/dev-server.mjs --isolate --coep credentialless
```

`tools/emulatorstream/test.html`: `&threads=1` / `&threads=0` force threads on/off, no parameter = auto.
Service worker: `node tools/emulatorstream/dev-server.mjs --sw-allowed` (no `--isolate`) and
`test.html?...&coi=/data/coi-sw.js` (`&coi=off` removes it).
In the console, `crossOriginIsolated` must be `true`.
