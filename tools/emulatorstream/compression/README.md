# Archive extractors (data/compression/)

`extract7z.js` is built from source here; `extractzip.js` is plain JS and lives directly in `data/compression/`.

| File | What |
|---|---|
| `extract7z.c` | Worker core: reads the archive from JS on demand, posts each file back. Uses the LZMA SDK 7z decoder. |
| `extract7z-pre.js` | Worker glue (message in, run, close). |
| `build-extract7z.sh` | Builds on the core build host (emsdk 3.1.74, see `../cores/ct-setup.sh`). Fetches LZMA SDK tag `26.06` and checks the commit. Output is one file with the wasm embedded (`SINGLE_FILE`). |
| `build-remote.ps1` | One command from Windows: build on the host, fetch, check sha256, install into `data/compression/`. |
| `test-extractors.mjs` | Runs the workers in Node and prints files/sizes/hashes, optionally against reference workers (`--ref DIR`). |

```
.\tools\emulatorstream\compression\build-remote.ps1 -Ssh pve -Pct 128
node tools/emulatorstream/compression/test-extractors.mjs [--ref DIR] archive.7z game.zip ...
```
