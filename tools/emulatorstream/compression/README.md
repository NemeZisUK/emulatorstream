# Archive extractors (data/compression/)

`extract7z.js` and `extractlibarchive.js` are built from source here; `extractzip.js` is plain JS and lives directly
in `data/compression/`.

| File | What |
|---|---|
| `extract7z.c` | Worker core: reads the archive from JS on demand, posts each file back. Uses the LZMA SDK 7z decoder. Hands the archive back if a folder uses a method it lacks. |
| `extract7z-pre.js` | Worker glue (message in, run, close). |
| `build-extract7z.sh` | Builds on the core build host (emsdk 3.1.74, see `../cores/ct-setup.sh`). Fetches LZMA SDK tag `26.06` and checks the commit. Output is one file with the wasm embedded (`SINGLE_FILE`). |
| `extractlibarchive.c` | Worker core for RAR / RAR5 and the 7z methods above (libarchive reading the archive from JS in 1 MiB chunks). Refuses multi-part RAR with a clear message. |
| `extractlibarchive-pre.js` | Its worker glue. |
| `build-extractlibarchive.sh` | Fetches libarchive `v3.8.12` + xz `v5.8.5` (commits checked), builds liblzma and a libarchive with only the RAR, RAR5 and 7z readers in use, zlib + bzip2 from the Emscripten ports. |
| `build-remote.ps1` | One command from Windows: build on the host, fetch, check sha256, install into `data/compression/` (`-Workers` picks one). |
| `test-extractors.mjs` | Runs the workers in Node (7z handback included) and prints files/sizes/hashes; `--ref DIR` compares with other workers, `--ref-7zip EXE` with what 7-Zip extracts, `--expect-error` for archives that must fail. |

```
.\tools\emulatorstream\compression\build-remote.ps1 -Ssh pve -Pct 128 [-Workers extract7z,extractlibarchive]
node tools/emulatorstream/compression/test-extractors.mjs [--ref DIR] [--ref-7zip 7z.exe] [--expect-error] archive.7z game.rar ...
```

Test archives used: our own 7z (LZMA2, Deflate, BZip2, PPMd, Copy, AES) and RAR5 (normal, solid, 32 MB dictionary,
password, encrypted headers, multi-part) made with 7-Zip / WinRAR, plus the RAR/RAR5 samples from libarchive's
test suite (`libarchive/test/test_read_format_rar*.uu`): good ones match 7-Zip, damaged/fuzzed ones all fail with an
error message.
