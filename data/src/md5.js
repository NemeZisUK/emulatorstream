// MD5 of a byte array (RFC 1321), used to identify BIOS dumps. Returns 32 lowercase hex digits.
const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = new Int32Array(64);
for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;

export function md5(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const len = bytes.length;
    const full = len - (len % 64);
    let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    const M = new Int32Array(16);
    const block = (src, off) => {
        for (let i = 0; i < 16; i++) {
            const o = off + i * 4;
            M[i] = src[o] | (src[o + 1] << 8) | (src[o + 2] << 16) | (src[o + 3] << 24);
        }
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
            let F, g;
            if (i < 16) {
                F = (B & C) | (~B & D);
                g = i;
            } else if (i < 32) {
                F = (D & B) | (~D & C);
                g = (5 * i + 1) & 15;
            } else if (i < 48) {
                F = B ^ C ^ D;
                g = (3 * i + 5) & 15;
            } else {
                F = C ^ (B | ~D);
                g = (7 * i) & 15;
            }
            F = (F + A + K[i] + M[g]) | 0;
            A = D;
            D = C;
            C = B;
            B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) | 0;
        }
        a0 = (a0 + A) | 0;
        b0 = (b0 + B) | 0;
        c0 = (c0 + C) | 0;
        d0 = (d0 + D) | 0;
    };
    for (let off = 0; off < full; off += 64) block(bytes, off);
    // Tail + padding + bit length (little-endian 64-bit)
    const rest = len - full;
    const tail = new Uint8Array(rest < 56 ? 64 : 128);
    tail.set(bytes.subarray(full));
    tail[rest] = 0x80;
    const bits = len * 8;
    const p = tail.length - 8;
    tail[p] = bits & 0xff;
    tail[p + 1] = (bits >>> 8) & 0xff;
    tail[p + 2] = (bits >>> 16) & 0xff;
    tail[p + 3] = (bits >>> 24) & 0xff;
    const hi = Math.floor(len / 0x20000000);
    tail[p + 4] = hi & 0xff;
    tail[p + 5] = (hi >>> 8) & 0xff;
    tail[p + 6] = (hi >>> 16) & 0xff;
    tail[p + 7] = (hi >>> 24) & 0xff;
    for (let off = 0; off < tail.length; off += 64) block(tail, off);
    let hex = "";
    for (const w of [a0, b0, c0, d0]) {
        for (let i = 0; i < 4; i++) hex += ((w >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return hex;
}
