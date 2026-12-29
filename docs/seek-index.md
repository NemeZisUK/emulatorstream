# Seek index (`.esidx`) for zipped disc images

A Deflate stream can only be decoded from its start. A DOS game zip with a 640 MB CD image inside is one Deflate
member, so a read near the end of the image means inflating everything before it, and over the network it means
downloading it. The seek index stores **restart points**: places where decoding can begin without anything before them.
With restart points every 256 KiB, a jump costs one ~32 KiB window plus on average ~75-125 KiB of compressed data.

The zip is never changed. The index is a separate file, built once per zip, served by any plain HTTP server.

## Building one

```
node tools/emulatorstream/seekindex.mjs build "Full Throttle (1995).zip" --out-dir idx/
node tools/emulatorstream/seekindex.mjs verify "Full Throttle (1995).zip" --index "idx/Full Throttle (1995).zip.esidx"
```

| Option | Default | |
|---|---|---|
| `--out-dir DIR` | next to the zip | where `<zip name>.esidx` goes |
| `--step KIB` | 256 | output distance between restart points (smaller = faster seeks, bigger index) |
| `--min-size MIB` | 8 | only Deflate members at least this big get restart points |
| `--add-to FILE` | | add the index to a manifest (sets `boot` to the zip if missing) |
| `--url URL` | | with `--add-to`: where the index is served |

`build` inflates each big member once and checks its size and CRC against the zip, so a broken zip fails here.
`verify` restarts decoding at every point and checks 4 KiB against a CRC stored at build time.

A whole library in one go (same relative paths under the output folder; up-to-date indexes are skipped, zips with
nothing to index are remembered in a small `<zip>.esidx.none` file, `--force` rebuilds everything):

```
node tools/emulatorstream/seekindex.mjs build-all /srv/roms/dos --out-dir /srv/esidx/dos
```

`build-all` also indexes 7z, RAR5 and split archives (by their first part) with the v2 format
([seek-index-v2.md](seek-index-v2.md)); `--step` sets the zip spacing (256 KiB), `--archive-step` the 7z/RAR one
(1 MiB).

Or let the server build them when a game is first played: `dev-server.mjs --index-dir DIR --auto-index`
(streaming-protocol.md §2.5.2). The player sees "Preparing game for first play NN%" once per game.

Measured on eXoDOS zips (Deflate CD images; build time is mostly reading the zip, here from a ~3.5 MB/s share):

| Game | Zip | Step | Index | % of zip | Build |
|---|---|---|---|---|---|
| Ultima VIII | 70 MB | 512 KiB | 3.6 MB | 5.4 % | 10 s |
| Full Throttle | 405 MB | 512 KiB | 24.4 MB | 6.3 % | 60 s |
| Discworld | 226 MB | 256 KiB | 26.8 MB | 12.4 % | 66 s |

Points sit on Deflate block boundaries, so very compressible data can have fewer points than size / step. That is fine:
the compressed distance between them is what costs time, and that stays small.

## How a core uses it

The client mounts the index at the zip's path + `.esidx` (see streaming-protocol.md §2.5.1). DOSBox Pure
(`patches/dosbox_pure/0001-zip-seek-index.patch`) opens it when it mounts the zip. When a read inside a Deflate member
needs data more than 128 KiB beyond where its decoder can currently start (its own cursors or the current position), it
loads the nearest restart point at or before the read and continues from there. Without an index, or with an index
for a different zip, it behaves exactly as upstream.

## File format (version 1, little-endian)

```
Header (24 bytes)
  0  8  magic "ESIDX\0\1\0" (byte 6 = format version)
  8  8  zip file size in bytes (the index is ignored if it doesn't match)
  16 4  member count
  20 4  step in bytes (informational)
Member table (32 bytes per member)
  0  8  offset of the member's compressed data in the zip (after the local header)
  8  4  compressed size
  12 4  uncompressed size
  16 4  CRC-32 of the uncompressed data
  20 4  restart point count
  24 8  offset of this member's restart point array in the index file
Restart point (32 bytes, sorted by output offset)
  0  4  output offset (bytes of uncompressed data before this point)
  4  4  window length: 0 = 32768 bytes stored raw, else length of the raw-Deflate-compressed window
  8  8  input bit offset of the next Deflate block header, relative to the member's compressed data
  16 8  offset of the window blob in the index file
  24 4  CRC-32 of the first 4096 uncompressed bytes from this point (or fewer at the member's end)
  28 4  number of bytes that CRC covers
Window blobs
  The last 32 KiB of output before the point, laid out as a ring: the byte at output offset p is at p & 32767.
```

To restart at a point: fill the 32 KiB window, set the bit reader to `input bit offset` (load the byte holding it and
drop `bit & 7` low bits), and start decoding at a block header. Every Deflate decoder state is empty at a block
boundary except the bit reader and the window, which is why the format can be this small and core-independent.
