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
In the console, `crossOriginIsolated` must be `true`.
