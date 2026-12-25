# Compression Libraries

Each file runs as a web worker: it gets the archive in one message and answers with
`{t:4}` progress, `{t:2, file, size, data}` per file and `{t:1}` when done.

## extract7z.js

7z extraction (core `.data` files and 7z games). Built from source with the LZMA SDK 7z decoder
(public domain): see `tools/emulatorstream/compression/`. Supports LZMA, LZMA2, PPMd, BCJ/BCJ2/ARM filters,
Delta and Copy. Not supported: Deflate/BZip2 inside 7z, encrypted archives.

## extractzip.js

Zip extraction, our own code. Stored + Deflate entries (via the browser's `DecompressionStream`), zip64,
UTF-8/CP437 names. Not supported: other methods (BZip2, Deflate64, LZMA), encrypted entries.

## RAR

Not supported. The unRAR licence isn't GPL-compatible, so RAR files are detected and the player shows
"RAR archives are not supported, use zip or 7z".
