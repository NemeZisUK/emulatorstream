# Compression Libraries

Each file runs as a web worker: it gets the archive in one message and answers with
`{t:4}` progress, `{t:2, file, size, data}` per file and `{t:1}` when done. `{t:1, error}` means the archive
couldn't be unpacked (the player shows the message).

## extract7z.js

7z extraction (core `.data` files and 7z games). Built from source with the LZMA SDK 7z decoder
(public domain): see `tools/emulatorstream/compression/`. Supports LZMA, LZMA2, PPMd, BCJ/BCJ2/ARM filters,
Delta and Copy. If an archive uses any other method (Deflate, BZip2, encryption, ...) it answers
`{t:1, unsupported: true, data}` before sending any file, and the archive is unpacked with extractlibarchive.js.

## extractlibarchive.js

RAR (1.5-4.x and RAR5, solid or not) and the 7z archives extract7z.js hands back (Deflate, BZip2).
Built from source with libarchive (BSD-2-Clause), zlib, bzip2 and liblzma: see `tools/emulatorstream/compression/`.
Only downloaded when such an archive is opened.
Not supported: password protected archives, multi-part RAR (`.part1.rar`, ...), Deflate64 in 7z; hardlinks inside
a RAR come out empty.

## extractzip.js

Zip extraction, our own code. Stored + Deflate entries (via the browser's `DecompressionStream`), zip64,
UTF-8/CP437 names. Not supported: other methods (BZip2, Deflate64, LZMA), encrypted entries.
