#!/usr/bin/env python3
# montage.py out.png cols cell_w a.ppm b.ppm ... -> one PNG grid (stdlib only, nearest-neighbour scaling)
import struct, sys, zlib

def load(path):
    data = open(path, 'rb').read()
    parts = data.split(b'\n', 3)
    w, h = map(int, parts[1].split())
    return w, h, parts[3]

out, cols, cw = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
files = sys.argv[4:]
ch = cw * 9 // 16 if cw else 0
ch = max(ch, cw * 3 // 4)
rows = (len(files) + cols - 1) // cols
W, H = cols * (cw + 4), rows * (ch + 4)
img = bytearray(b'\x40' * (W * H * 3))
for i, f in enumerate(files):
    w, h, px = load(f)
    s = min(cw / w, ch / h)
    tw, th = int(w * s), int(h * s)
    ox, oy = (i % cols) * (cw + 4) + (cw - tw) // 2, (i // cols) * (ch + 4) + (ch - th) // 2
    for y in range(th):
        sy = int(y / s)
        row = (oy + y) * W
        for x in range(tw):
            sx = int(x / s)
            p = (sy * w + sx) * 3
            q = (row + ox + x) * 3
            img[q:q + 3] = px[p:p + 3]
raw = b''.join(b'\x00' + bytes(img[y * W * 3:(y + 1) * W * 3]) for y in range(H))
def chunk(t, d):
    c = struct.pack('>I', len(d)) + t + d
    return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
open(out, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0))
                      + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))
print(out, W, H)
