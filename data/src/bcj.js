// BCJ x86 filter decoder (7z coder 03030103): turns the absolute CALL/JMP targets back into relative ones, in place

const ALLOWED = [true, true, true, false, true, false, false, false];
const BIT_NUMBER = [0, 1, 2, 2, 3, 3, 3, 3];
const msByte = (b) => b === 0 || b === 0xFF;

/**
 * Decodes a whole BCJ x86 stream in place (the last 4 bytes are never converted, as in the encoder).
 */
function bcjX86Decode(buf) {
    const size = buf.length;
    if (size < 5) return buf;
    let prevMask = 0, prevPos = -5;
    const limit = size - 5;
    let i = 0;
    while (i <= limit) {
        let b = buf[i];
        if (b !== 0xE8 && b !== 0xE9) { i++; continue; }
        const offset = i - prevPos;
        prevPos = i;
        if (offset > 5) {
            prevMask = 0;
        } else {
            for (let k = 0; k < offset; k++) prevMask = (prevMask & 0x77) << 1;
        }
        b = buf[i + 4];
        if (msByte(b) && ALLOWED[(prevMask >>> 1) & 7] && (prevMask >>> 1) < 0x10) {
            let src = ((b << 24) | (buf[i + 3] << 16) | (buf[i + 2] << 8) | buf[i + 1]) >>> 0;
            let dest;
            for (;;) {
                dest = (src - (i + 5)) >>> 0;
                if (prevMask === 0) break;
                const idx = BIT_NUMBER[prevMask >>> 1];
                b = (dest >>> (24 - idx * 8)) & 0xFF;
                if (!msByte(b)) break;
                src = (dest ^ (2 ** (32 - idx * 8) - 1)) >>> 0;
            }
            buf[i + 4] = ((dest >>> 24) & 1) ? 0xFF : 0;
            buf[i + 3] = (dest >>> 16) & 0xFF;
            buf[i + 2] = (dest >>> 8) & 0xFF;
            buf[i + 1] = dest & 0xFF;
            i += 5;
            prevMask = 0;
        } else {
            i++;
            prevMask |= 1;
            if (msByte(b)) prevMask |= 0x10;
        }
    }
    return buf;
}

export { bcjX86Decode };
