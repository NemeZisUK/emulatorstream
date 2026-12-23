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

## Server examples

Send the two headers on the HTML page that runs the emulator. Same-origin cores, scripts and game files need nothing
extra. The examples put them on one folder (`/play/`); use `/` for the whole site.

**nginx**

```nginx
location /play/ {
    add_header Cross-Origin-Opener-Policy "same-origin" always;
    add_header Cross-Origin-Embedder-Policy "require-corp" always;
}
```

`add_header` inside a `location` replaces every `add_header` inherited from `server`/`http`, so repeat any others
there. Static files get `Range` support out of the box. Older `mime.types` files lack
`application/wasm  wasm;`, so add it if `.wasm` comes back as `application/octet-stream`.

**Caddy**

```caddy
example.com {
    root * /srv/site
    file_server
    @play path /play/*
    header @play Cross-Origin-Opener-Policy "same-origin"
    header @play Cross-Origin-Embedder-Policy "require-corp"
}
```

**Apache** (needs `mod_headers`)

```apache
<Location "/play/">
    Header always set Cross-Origin-Opener-Policy "same-origin"
    Header always set Cross-Origin-Embedder-Policy "require-corp"
</Location>
```

In a `.htaccess` file in the page's folder, use the two `Header always set` lines on their own.

**Single-page apps behind a reverse proxy.** When the app opens the player with client-side routing, the browser
never loads a new document for the player, so the headers have to be on **every** page of the app, not just the
player route. If the app shows images from other sites that send no CORS/CORP headers, use `credentialless`
instead of `require-corp` (not supported in Safari), or those images stop loading.

```caddy
app.example.com {
    reverse_proxy 127.0.0.1:8080
    header Cross-Origin-Opener-Policy "same-origin"
    header Cross-Origin-Embedder-Policy "credentialless"
}
```

## Secure context

`SharedArrayBuffer` only exists in a secure context: `https://…`, or `http://localhost` / `http://127.0.0.1`.
**A plain `http://192.168.x.x` (LAN IP) page is never isolated, even with both headers**, and service workers
can't register there either. Single-thread games still play on such a page; thread-only games show the message
above. To test from other devices, serve over HTTPS (your own certificate, a reverse proxy such as Caddy, or a
tunnel/VPN that provides HTTPS such as `tailscale serve`).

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
Other devices: `--host <LAN IP>` listens on the LAN (plain HTTP, so no threads, see above); for HTTPS put a proxy in
front, e.g. `tailscale serve --bg --https=8443 http://127.0.0.1:8080`.
