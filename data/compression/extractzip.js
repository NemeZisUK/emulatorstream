// EmulatorStream.js zip extractor (worker). SPDX-License-Identifier: GPL-3.0-or-later
// In: one message with the zip (ArrayBuffer or typed array). Out: {t:4} progress, {t:2} file, {t:1} done.
// Supports stored + deflate entries and zip64; inflating uses the browser's DecompressionStream.
"use strict";

const CP437_HIGH =
    "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
    "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
const utf8 = new TextDecoder("utf-8");
const utf8Strict = new TextDecoder("utf-8", { fatal: true });

function decodeName(bytes, isUtf8) {
    if (isUtf8) return utf8.decode(bytes);
    if (bytes.every(b => b < 0x80)) return String.fromCharCode(...bytes);
    // Many tools write UTF-8 without setting the flag; fall back to CP437 (the zip default)
    try {
        return utf8Strict.decode(bytes);
    } catch (e) {
        let s = "";
        for (const b of bytes) s += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
        return s;
    }
}

function findEocd(view) {
    const min = Math.max(0, view.byteLength - 22 - 0xFFFF);
    for (let i = view.byteLength - 22; i >= min; i--) {
        if (view.getUint32(i, true) === 0x06054b50) return i;
    }
    throw new Error("not a zip file (no end of central directory)");
}

function readCentralDirectory(u8) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const eocd = findEocd(view);
    let count = view.getUint16(eocd + 10, true);
    let cdSize = view.getUint32(eocd + 12, true);
    let cdOffset = view.getUint32(eocd + 16, true);
    let base = 0;
    const loc = eocd - 20;
    if (loc >= 0 && view.getUint32(loc, true) === 0x07064b50) {
        const z64 = Number(view.getBigUint64(loc + 8, true));
        if (view.getUint32(z64, true) !== 0x06064b50) throw new Error("zip64 end of central directory missing");
        count = Number(view.getBigUint64(z64 + 32, true));
        cdSize = Number(view.getBigUint64(z64 + 40, true));
        cdOffset = Number(view.getBigUint64(z64 + 48, true));
    } else if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
        throw new Error("zip64 locator missing");
    } else {
        // Data in front of the zip (e.g. a self-extractor stub) shifts every offset
        base = Math.max(0, eocd - cdSize - cdOffset);
    }

    const entries = [];
    let p = base + cdOffset;
    for (let n = 0; n < count; n++) {
        if (view.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory entry " + n);
        const flags = view.getUint16(p + 8, true);
        const method = view.getUint16(p + 10, true);
        let csize = view.getUint32(p + 20, true);
        let usize = view.getUint32(p + 24, true);
        const nameLen = view.getUint16(p + 28, true);
        const extraLen = view.getUint16(p + 30, true);
        const commentLen = view.getUint16(p + 32, true);
        let local = view.getUint32(p + 42, true);
        const nameBytes = u8.subarray(p + 46, p + 46 + nameLen);
        let name = null;

        let e = p + 46 + nameLen;
        const extraEnd = e + extraLen;
        while (e + 4 <= extraEnd) {
            const id = view.getUint16(e, true);
            const size = view.getUint16(e + 2, true);
            let q = e + 4;
            if (id === 0x0001) {
                if (usize === 0xFFFFFFFF) { usize = Number(view.getBigUint64(q, true)); q += 8; }
                if (csize === 0xFFFFFFFF) { csize = Number(view.getBigUint64(q, true)); q += 8; }
                if (local === 0xFFFFFFFF) { local = Number(view.getBigUint64(q, true)); }
            } else if (id === 0x7075 && size > 5) {
                // Info-ZIP Unicode Path: version(1) + CRC of the original name(4) + UTF-8 name
                name = utf8.decode(u8.subarray(e + 9, e + 4 + size));
            }
            e += 4 + size;
        }
        if (name === null) name = decodeName(nameBytes, (flags & 0x800) !== 0);
        entries.push({ name: name.replace(/\\/g, "/"), flags, method, csize, usize, local: base + local });
        p = extraEnd + commentLen;
    }
    return { view, entries };
}

async function inflateInto(src, out, onChunk) {
    const reader = new Blob([src]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    let pos = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (pos + value.length > out.length) throw new Error("inflated data larger than expected");
        out.set(value, pos);
        pos += value.length;
        onChunk(value.length);
    }
    if (pos !== out.length) throw new Error("inflated data smaller than expected");
}

async function extract(d) {
    const u8 = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    const { view, entries } = readCentralDirectory(u8);
    const files = entries.filter(f => !f.name.endsWith("/"));
    const total = files.reduce((s, f) => s + f.usize, 0);
    let done = 0;
    let lastReport = 0;
    const progress = (n, name) => {
        done += n;
        if (done - lastReport >= total / 100 || done === total) {
            lastReport = done;
            postMessage({ t: 4, current: done, total, name });
        }
    };

    for (const f of entries) {
        if (f.name.endsWith("/")) {
            postMessage({ t: 2, file: f.name, size: 0, data: new Uint8Array(0) });
            continue;
        }
        if (f.flags & 1) {
            console.error("extractzip: skipping encrypted file " + f.name);
            continue;
        }
        if (view.getUint32(f.local, true) !== 0x04034b50) throw new Error("bad local header for " + f.name);
        const start = f.local + 30 + view.getUint16(f.local + 26, true) + view.getUint16(f.local + 28, true);
        const src = u8.subarray(start, start + f.csize);
        let out;
        if (f.method === 0) {
            out = src.slice();
            progress(out.length, f.name);
        } else if (f.method === 8) {
            out = new Uint8Array(f.usize);
            await inflateInto(src, out, n => progress(n, f.name));
        } else {
            console.error("extractzip: unsupported compression method " + f.method + " for " + f.name);
            continue;
        }
        postMessage({ t: 2, file: f.name, size: out.length, data: out }, [out.buffer]);
    }
}

self.onmessage = async function(e) {
    try {
        await extract(e.data);
    } catch (err) {
        console.error("extractzip:", err);
    }
    postMessage({ t: 1 });
    close();
};
