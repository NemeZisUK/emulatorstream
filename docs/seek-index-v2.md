# Seek index v2 for 7z and RAR

Status (step 27): **7z LZMA / LZMA2 built** (builder `tools/emulatorstream/seekindex7z.mjs`, decoder
`data/src/lzmastream.js`, layout `data/src/seekindex2.js`, player `EJS_SeekIndex2` + `EJS_LzmaFolder` in
`data/src/streamfs.js`). **RAR5 built** (builder `tools/emulatorstream/seekindexrar.mjs`, decoder
`data/src/rar5stream.js`, player `EJS_RarGroup`). PPMd and BCJ filter checkpoints are still to come. Zip indexes (format v1,
[seek-index.md](seek-index.md)) are unchanged. When v2 is complete, this file is merged into seek-index.md.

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

**Built (cp3), Full Throttle 7z LZMA2 at 1 MiB:** 579 checkpoints, 176 MiB of history, index 139 MB (48 % of the
archive), built in 72 s on CT 128 (decoding is the limit, about 9-18 MB/s in Node). The prototype's 28 % counted
only the pool and states, packed with xz; the built index also carries the pools' run directories and packs the pool
with deflate (the player already has an inflater). A small LZMA encoder for the pool blocks is the next size win
(the player already decodes raw LZMA).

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
| RAR5 (built) | input byte offset + bit, end of the current block (byte + bits in its last byte, last-block flag), file number in the solid group, the 430 Huffman code lengths, last 4 distances + last length, filters declared but not finished |
| PPMd (7z PPMd7 / RAR PPMd) | the model memory and context pointers (compressed), range coder, escape/order state |
| Stored (7z Copy, RAR `-m0`) | no checkpoints: members are read by Range directly |

Checkpoints sit where the state is small and well defined: LZMA/LZMA2 between two symbols (an LZMA2 checkpoint
inside a chunk also stores the chunk's remaining output and input sizes; one between chunks needs no probability
tables when the next chunk resets the state), RAR5 between two symbols and never inside a filter block (the builder
decodes on to the first symbol boundary outside every declared filter, so each stretch can be filtered on its own;
filter blocks are at most 4 MiB). Like v1, every checkpoint has a CRC-32 of the first 4 KiB it produces, so `verify`
can test each one.

RAR5 streams: one stream per non-solid file or per solid run of files. The members' data areas are joined into one
packed input and their outputs into one output; the decoder starts each file at its own data area (fresh bit input,
block header, filters) and keeps the dictionary, tables and distances across a solid run. Filters (delta, E8, E8E9,
ARM) are applied to the output; the dictionary keeps the unfiltered bytes, which is what matches read.

### History pool (built)

- The builder records every dictionary read of a stretch (match sources, the literal's match byte and previous byte)
  that falls before the stretch's checkpoint, and pools those bytes in **4-byte granules**. A ring-sized table
  remembers which granules of the last dictionary are pooled, so each byte goes into the pool once.
- Pool bytes are appended in the order they are first needed, so a checkpoint mostly needs blocks written for the
  checkpoints just before it (a few requests per jump).
- Each **pool block** carries its own run directory (output offset + length of each run of bytes in it). A
  checkpoint lists only the **pool blocks** it needs. On a restart the player writes every pooled byte of those blocks
  that falls in the ring window before the checkpoint: extra bytes are real output, so they do no harm, and the
  decoder never reads a byte that isn't there.
- Each stream's history starts in a new pool block.
- Reading on after a restart: the ring only holds the history the first stretch needed, so for one dictionary's
  worth of output after a restart the player also writes the next checkpoint's pool blocks into the ring (they are
  usually cached already).

## File format (version 2, little-endian)

```
Header (64 bytes)
  0  8  magic "ESIDX\0\2\0"
  8  8  archive size in bytes
  16 4  archive kind: 1 = zip (v1 points), 2 = 7z, 3 = RAR5, 4 = RAR4
  20 4  CRC-32 of the archive's own header block (7z: the end header CRC from the signature header; RAR5: CRC-32 of
        the member list: name, sizes, data offset, CRC and solid flag of every member, `rarListCrc`)
  24 4  step in bytes (informational)
  28 4  stream count
  32 8  pool block table offset (per block, 16 bytes: offset u64, packed size u32, unpacked size u32)
  40 4  pool block size (65536 bytes of pool per block)
  44 4  pool block count
  48 8  stream table offset (64)
  56 8  reserved
Stream (64 bytes, one per 7z folder / RAR solid group / RAR non-solid file)
  0 packed offset u64 (in the archive; RAR5: the first member's data), 8 packed size u64, 16 unpacked size u64,
  24 folder number u32 (RAR5: number of the group's first member), 28 kind u32 (1 = LZMA, 2 = LZMA2, 3 = RAR5),
  32 dictionary size u32, 36 props byte u32 (LZMA lc/lp/pb, LZMA2 dictionary byte, RAR5 format version: 0 = RAR5,
  1 = RAR7), 40 checkpoint count u32, 44 extra blob length u32 (the blob follows the checkpoint table; RAR5:
  deflate-raw JSON `{"files": [[packed size, size], …]}`), 48 checkpoint table offset u64, 56 longest stretch between
  checkpoints u64 (the player's ring is dictionary + this)
Checkpoint (56 bytes)
  0 output offset u64, 8 input offset u64 (in the stream's packed data), 16 state offset u64, 24 state packed
  length u32, 28 block list length u32, 32 block list offset u64, 40 check CRC-32 u32, 44 check length u32,
  48 state unpacked length u32, 52 reserved
State blob (deflate-raw)
  56-byte header: version, kind, flags (probabilities / needs props / needs dictionary reset / range coder live),
  lc, lp, pb, LZMA state, LZMA2 chunk type; rep0-3; range, code; dictionary start (f64); chunk input end (f64);
  chunk bytes left (u32); then the probability tables as u16 (left out when the next LZMA2 chunk resets them)
  RAR5: 64-byte header (version, kind 3, flags, bit, block bits, format version; file number, last length, block end
  f64, 4 distances f64, pending filter count), the Huffman code lengths when tables were read, then 22 bytes per
  pending filter (start f64, length u32, type, channels, offset in its file f64)
Block list (varints)
  count, first block, then gaps to the next block
Pool block (deflate-raw, or stored when packed size = unpacked size)
  run count, per run: output offset (first as is, then a zigzag gap from the previous run's end) and length,
  varints; then the runs' bytes in the same order
```

Member → stream mapping is NOT duplicated: the player reads the 7z end header / RAR5 file headers by Range
(`data/src/archive7z.js`, `data/src/archiverar.js`, built), like `readZipIndex` does for zips. Each 7z entry carries
its folder and offset in the folder's output; each RAR5 entry its data offset, solid flag and dictionary size.
Stored members already stream without an index (streaming-protocol.md §2.5.4).

Measured on the step 27 test set (CT 128): every 7z took 2 requests (256 KiB); RAR5 took 3-5 requests for 8-16
members, and 11-13 for 45-102 members because `rar` leaves very small files out of the quick open record.

## Restarting at a checkpoint (player)

1. Find the last checkpoint at or before the read in its stream.
2. Range-fetch its state blob and the pool blocks it lists (neighbouring blocks share one request), unpack them, and
   write their runs into the dictionary ring at `offset % ringSize`. Everything else stays zero.
3. Restore the decoder state, Range-fetch compressed input from the checkpoint's input offset to the next
   checkpoint's, decode that stretch (kept in the block cache), and keep decoding forward while reads stay
   sequential.

Decoders: our own restartable LZMA/LZMA2 and RAR5 (built), PPMd next, in the player (JS, like `inflate.js` for zip).
RAR5 restarts read packed input up to 2 KiB past the next checkpoint (block header and table look-ahead).
libarchive and the 7-Zip SDK can't restore a saved state. The step 25 extract workers stay as the whole-archive path
for archives without an index.

Player rules (built): a 7z URL whose folders are all Copy, LZMA, LZMA2 or (when small) BCJ + LZMA/LZMA2 opens in
members mode. Folders under 8 MiB are unpacked before the start (`decodeFolderWhole`, with our BCJ x86 decoder).
Bigger folders need the seek index: the player looks it up at once and loads the archive whole (step 25 worker)
when there is none. Other coders (PPMd, BZip2, Deflate64, AES, BCJ2…) load whole. RAR5 works the same way per
group (non-solid file or solid run): small groups are unpacked before the start (`decodeRar5`), big ones need the
index.

## Building

- Server: `seekindex.mjs build` / `verify` / `info` take 7z and RAR5 files (built: `--step KIB`, default 1024,
  `--min-size MIB`, default 8, tested per 7z folder / RAR5 group). `build-all` (`--archive-step KIB` sets the
  7z/RAR spacing next to the zip `--step`), the auto-indexer (`indexer.mjs`: `dev-server.mjs --auto-index`,
  `index-server.mjs`, `server.mjs` `indexes`) and `static-site.mjs --build-index` take 7z, RAR and split archives by
  their first part, with the same files and folders as zip: `<archive>.esidx`, `.esidx.none`, never written into the
  ROM library. A changed part of a split archive makes its index stale (size and newest mtime of all parts).
- `verify` decodes each stream straight through once, then restarts from every Nth checkpoint and decodes to the next
  one: the output must match and end exactly at the next checkpoint's input offset.
- RAR5 built, 1 MiB step (CT 128, Node 20, every checkpoint verified, 0 failures): Full Throttle 615 MB → index
  118 MB (37 % of the archive, also solid and 100 MB volumes), Tomb Raider Gold 59 MB (18 %; solid 71 MB, 23 %),
  Wing Commander III 197 MB (9.7 %), Red Alert 220 MB (11 %); 24-98 s per archive, 0.7-1.7 GB peak memory. Edge:
  ~85 ms per random jump on a PCE CD bin/cue (7z LZMA2: 173 ms). The decoder runs at ~45-50 MB/s.
- Browser: players never build indexes (an index holds game data). On a first play the server starts building and the
  archive loads whole, or, with the Wait for Server Index setting (`EJS_streamIndexWait`), the player shows
  "Preparing game for first play NN%" until the index is ready and then streams.
- Manifests: `manifest.mjs` lists a split archive as one file with `parts` and adds `<first part>.esidx` as the
  archive's index entry; with a manifest the player reads 7z/RAR member lists by Range itself (no `zip` field needed).
- Split archives (built): give the first part (`name.7z.001`, `name.part1.rar`); all parts are one logical file for
  the index (archive size = their total, offsets across the joined parts, `tools/emulatorstream/volumes.mjs`) and the
  index is `<first part>.esidx`. RAR5 members split across volumes carry `segments` ([offset, length] per piece);
  the member-list fingerprint then includes them. In the player, Range reads are mapped to the right part.

## Not covered / open

- Encrypted archives: no index (they can't be read without the password anyway).
- 7z BCJ2 (4 input streams): checkpoints store 4 input positions; to confirm with a test archive.
- RAR4 (RAR 2.9 format: LZ + PPMd + VM filters): same design, after RAR5. R: has only a few small RAR4 files.
- PPMd checkpoint size and its default step: measured when the PPMd decoder exists.
