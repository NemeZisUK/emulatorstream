# Seek index v2 for 7z and RAR (design, not built yet)

Status: design for step 27. Zip indexes (format v1, [seek-index.md](seek-index.md)) are unchanged. When v2 is
built, this file is merged into seek-index.md.

## Why v1 doesn't carry over

A v1 restart point is a 32 KiB window plus a bit offset, because Deflate never looks back more than 32 KiB and its
decoder state is empty at every block boundary. LZMA, LZMA2, RAR5 and PPMd break both assumptions:

- they look back up to the dictionary size (7-Zip's default is 16-64 MiB, RAR5's is 32 MiB or more);
- their decoder state never empties (LZMA probability tables, range coder, repeat distances; RAR5 Huffman tables and
  pending filters; the whole PPMd model);
- LZMA2 dictionary resets (7-Zip multithreaded output: one every 128 MiB) and RAR5 non-solid files are the only free
  restart points, and they are much too far apart.

## Design: checkpoints + a shared history pool

A **checkpoint** is the decoder's full state at an output offset, minus its dictionary. The dictionary would be up to
32 MiB per point, but the next stretch of output only copies from a small part of it. The builder decodes the stream
once and records which earlier bytes each stretch actually reads (match sources that fall before the checkpoint).
Those bytes are stored once, in a **pool** shared by every checkpoint. A checkpoint lists its intervals in the pool.
Every other dictionary byte stays zero when decoding restarts, and the decoder never reads those bytes before the next
checkpoint.

Measured on CT 128 (step 27 prototype, 2026-12-29, decoders checked against 7z CRCs and the original disc images). The
pool is xz-compressed in 64 KiB blocks. **Fetch** = data a jump downloads on average (pool blocks + compressed input).

| Archive | Packed | Index at 256 KiB / **1 MiB** / 4 MiB | Fetch per jump |
|---|---|---|---|
| Full Throttle, 7z LZMA2 | 290 MiB | 38 / **28** / 20 % | 3.6-3.7 MB |
| Full Throttle, 7z LZMA | 289 MiB | 42 / **30** / 21 % | 4.0 MB |
| Tomb Raider Gold, 7z LZMA2 | 356 MiB | 33 / **27** / 22 % | 4.1-4.5 MB |
| Wing Commander III, 7z LZMA2 | 1973 MiB | 16 / **11** / 8 % | 3.1-4.0 MB |
| Red Alert, 7z LZMA2 | 1940 MiB | 18 / **13** / 10 % | 2.7-3.5 MB |
| Full Throttle, RAR5 | 317 MiB | 27 / **22** / 16 % | 3.7-3.9 MB |
| Tomb Raider Gold, RAR5 | 326 MiB | 16 / **13** / 10 % | 2.4-2.9 MB |

Storing a separate window per checkpoint instead of the pool came out about twice as big at every spacing.

## Which streams get checkpoints

Only big ones, like zip: `--min-size MIB` (default 8, same option as zip). The test is per compressed stream (7z
folder, RAR solid group or non-solid file), not per file: in a solid archive a small file near the end of a big block
still needs checkpoints, because reaching it means decoding the whole block before it. Streams under the limit are
downloaded and unpacked in one go. An archive with no stream over the limit gets a `.esidx.none` marker and no index.
Stored members never need one.

## Spacing

- Default **1 MiB** of output between checkpoints (the fastest choice that keeps the index reasonable).
- Can be changed: `seekindex.mjs build --step KIB` (same option as zip, where the default stays 256), the esindex
  config/CLI, and the browser's auto-index setting. The step is stored in the index, so indexes built with different
  steps work side by side.
- 4 MiB makes the index about 25-30 % smaller and adds up to 4 MiB of decoding per jump (tens of milliseconds).
- PPMd checkpoints hold the whole model (up to the archive's PPMd memory size, often 16-192 MiB uncompressed). They get
  their own default step (`--ppmd-step`, value to be set from measurements) because each one costs far more than an
  LZMA checkpoint. They still get an index.

## What each checkpoint stores

| Method | State in a checkpoint |
|---|---|
| LZMA | output offset, input byte offset, range coder (range, code), state, rep0-3, probability tables (zlib/xz-packed; ~10 KB per point measured), lc/lp/pb |
| LZMA2 | as LZMA + chunk position: offset of the current chunk header, packed/unpacked bytes left in the chunk, whether the next chunk may reset state/props |
| BCJ x86 / ARM / … (7z filter chains) | filter state (x86: prevMask + position), and the unfiltered bytes held back between coders |
| RAR5 | input bit offset, block header position and bytes left, current Huffman tables (or the offset of the block header that defines them), last distances + last length, filters queued but not yet applied, solid stream position |
| PPMd (7z PPMd7 / RAR PPMd) | the model memory and context pointers (compressed), range coder, escape/order state |
| Stored (7z Copy, RAR `-m0`) | no checkpoints: members are read by Range directly |

Checkpoints sit where the state is small and well defined: LZMA/LZMA2 between two symbols, RAR5 at a block start (a
block header carries the table flag, so no Huffman tables are stored when the block defines new ones), and never in
the middle of a RAR5 filter's range. Like v1, every checkpoint has a CRC-32 of the first 4 KiB it produces, so `verify`
can test each one.

## File format (version 2, little-endian, draft)

```
Header
  0  8  magic "ESIDX\0\2\0"
  8  8  archive size in bytes
  16 4  archive kind: 1 = zip (v1 points), 2 = 7z, 3 = RAR5, 4 = RAR4
  20 4  CRC-32 of the archive's own header block (7z end header / RAR main header): wrong archive → index ignored
  24 4  step in bytes (informational)
  28 4  stream count
  32 8  pool offset in the index file
  40 4  pool block size (65536)
  44 4  pool block count
  48 8  pool block table offset (per block: offset + packed size + unpacked size)
Stream table (one per 7z folder / RAR solid group / RAR non-solid file)
  packed offset + size in the archive, unpacked size, coder chain (method IDs + props), checkpoint count + offset
Checkpoint
  output offset, input offset (bytes or bits), state blob offset + length + kind, pool interval list
  offset + count, CRC-32 + length of the first output bytes
Pool interval list
  delta-coded varints: (output offset of the history bytes, length, pool offset), sorted by output offset
Pool
  history bytes in output order, compressed per 64 KiB block with raw LZMA (the player already has that decoder)
```

Member → stream mapping is NOT duplicated: the player reads the 7z end header / RAR5 file headers by Range
(`data/src/archive7z.js`, `data/src/archiverar.js`, built), like `readZipIndex` does for zips. Each 7z entry carries
its folder and offset in the folder's output; each RAR5 entry its data offset, solid flag and dictionary size.
Stored members already stream without an index (streaming-protocol.md §2.5.4).

Measured on the step 27 test set (CT 128): every 7z took 2 requests (256 KiB); RAR5 took 3-5 requests for 8-16
members, and 11-13 for 45-102 members because `rar` leaves very small files out of the quick open record.

## Restarting at a checkpoint (player)

1. Find the last checkpoint at or before the read in its stream.
2. Range-fetch its state blob and the pool blocks its intervals touch, unpack them, and write each interval into the
   dictionary ring at `offset % dictSize`. Everything else stays zero.
3. Restore the decoder state, Range-fetch compressed input from the checkpoint's input offset, decode to the read
   position, and keep decoding forward while reads stay sequential.

Decoders: our own restartable LZMA/LZMA2, RAR5 and PPMd in the player (JS/wasm, like `inflate.js` for zip). libarchive
and the 7-Zip SDK can't restore a saved state. The step 25 extract workers stay as the whole-archive path for
archives without an index.

## Building

- Server: `seekindex.mjs build` / `build-all` / esindex `--auto-index` learn 7z and RAR, same files and folders as zip
  (`<archive>.esidx`, `.esidx.none`), never written into the ROM library.
- Browser: first play without a server index decodes the archive once and builds the index ("Preparing game for first
  play"), as it does for zip.
- Split archives (`.7z.001…`, `.partN.rar`): the volumes are one logical file for the index; Range reads are mapped to
  the right volume (cp4).

## Not covered / open

- Encrypted archives: no index (they can't be read without the password anyway).
- 7z BCJ2 (4 input streams): checkpoints store 4 input positions; to confirm with a test archive.
- RAR4 (RAR 2.9 format: LZ + PPMd + VM filters): same design, after RAR5. R: has only a few small RAR4 files.
- PPMd checkpoint size and its default step: measured when the PPMd decoder exists.
