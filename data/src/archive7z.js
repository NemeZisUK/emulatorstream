// 7z member index read by Range: signature header, then the (usually LZMA-packed) end header.
import { decodeLzma, decodeLzma2 } from "./lzma.js";
import { bcjX86Decode } from "./bcj.js";

const SIGNATURE = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
const MAX_HEADER = 64 * 1024 * 1024;
const TAIL_READ = 256 * 1024;

const ID = { END: 0, HEADER: 1, ARCHIVE_PROPS: 2, ADDITIONAL: 3, MAIN: 4, FILES: 5, PACK: 6, UNPACK: 7, SUBSTREAMS: 8, SIZE: 9, CRC: 10, FOLDER: 11, UNPACK_SIZE: 12, NUM_UNPACK: 13, EMPTY_STREAM: 14, EMPTY_FILE: 15, ANTI: 16, NAME: 17, ATTRIBUTES: 21, ENCODED_HEADER: 23, DUMMY: 25 };

// Coder IDs (hex) → short names used in entries and the seek index
const CODERS = {
    "00": "copy", "21": "lzma2", "030101": "lzma", "030401": "ppmd", "040108": "deflate", "040109": "deflate64", "040202": "bzip2",
    "03030103": "bcj", "03030205": "ppc", "03030401": "ia64", "03030501": "arm", "03030701": "armt", "03030805": "sparc",
    "0303011b": "bcj2", "03": "delta", "0a": "arm64", "06f10701": "aes"
};

class Bad7z extends Error {}

class Reader {
    constructor(bytes) {
        this.b = bytes;
        this.p = 0;
    }
    byte() {
        if (this.p >= this.b.length) throw new Bad7z("7z header ended early");
        return this.b[this.p++];
    }
    bytes(n) {
        if (this.p + n > this.b.length) throw new Bad7z("7z header ended early");
        const out = this.b.subarray(this.p, this.p + n);
        this.p += n;
        return out;
    }
    u32() {
        const v = this.bytes(4);
        return (v[0] | (v[1] << 8) | (v[2] << 16) | (v[3] << 24)) >>> 0;
    }
    // 7z NUMBER: leading 1 bits of the first byte = count of extra little-endian bytes
    num() {
        const first = this.byte();
        let mask = 0x80, value = 0;
        for (let i = 0; i < 8; i++) {
            if ((first & mask) === 0) return value + (first & (mask - 1)) * 2 ** (8 * i);
            value += this.byte() * 2 ** (8 * i);
            mask >>>= 1;
        }
        return value;
    }
    int(max = Number.MAX_SAFE_INTEGER) {
        const v = this.num();
        if (v > max) throw new Bad7z("7z number out of range");
        return v;
    }
    bits(n) {
        const out = new Array(n);
        let b = 0, mask = 0;
        for (let i = 0; i < n; i++) {
            if (mask === 0) { b = this.byte(); mask = 0x80; }
            out[i] = (b & mask) !== 0;
            mask >>>= 1;
        }
        return out;
    }
    // "all defined" byte, else a bit vector
    defined(n) {
        return this.byte() ? new Array(n).fill(true) : this.bits(n);
    }
    digests(n) {
        const def = this.defined(n);
        return def.map((d) => (d ? this.u32() : null));
    }
}

const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
const crcHex = (v) => (v === null || v === undefined ? null : (v >>> 0).toString(16).padStart(8, "0"));

function readPackInfo(r) {
    const info = { packPos: r.int(), sizes: [], crcs: [] };
    const n = r.int(1 << 20);
    for (;;) {
        const id = r.int();
        if (id === ID.END) break;
        if (id === ID.SIZE) for (let i = 0; i < n; i++) info.sizes.push(r.int());
        else if (id === ID.CRC) info.crcs = r.digests(n);
        else throw new Bad7z("unexpected 7z pack info field " + id);
    }
    if (info.sizes.length !== n) throw new Bad7z("7z pack sizes missing");
    return info;
}

function readFolder(r) {
    const coders = [];
    let totalIn = 0, totalOut = 0;
    const numCoders = r.int(64);
    for (let i = 0; i < numCoders; i++) {
        const flag = r.byte();
        if (flag & 0xC0) throw new Bad7z("unsupported 7z coder flags");
        const id = hex(r.bytes(flag & 0x0F));
        let numIn = 1, numOut = 1;
        if (flag & 0x10) { numIn = r.int(64); numOut = r.int(64); }
        const props = flag & 0x20 ? r.bytes(r.int(1 << 16)).slice() : new Uint8Array(0);
        coders.push({ id, method: CODERS[id] || "0x" + id, numIn, numOut, props, inBase: totalIn, outBase: totalOut });
        totalIn += numIn;
        totalOut += numOut;
    }
    const bindPairs = [];
    for (let i = 0; i < totalOut - 1; i++) bindPairs.push({ inIndex: r.int(totalIn), outIndex: r.int(totalOut) });
    const numPacked = totalIn - bindPairs.length;
    if (numPacked < 1) throw new Bad7z("bad 7z folder");
    const packed = [];
    if (numPacked === 1) {
        for (let i = 0; i < totalIn; i++) if (!bindPairs.some((b) => b.inIndex === i)) { packed.push(i); break; }
    } else {
        for (let i = 0; i < numPacked; i++) packed.push(r.int(totalIn));
    }
    let mainOut = -1;
    for (let i = 0; i < totalOut; i++) if (!bindPairs.some((b) => b.outIndex === i)) { mainOut = i; break; }
    return { coders, bindPairs, packed, totalOut, mainOut, unpackSizes: [], crc: null };
}

function readUnpackInfo(r) {
    if (r.int() !== ID.FOLDER) throw new Bad7z("7z folder list missing");
    const n = r.int(1 << 20);
    if (r.byte() !== 0) throw new Bad7z("external 7z folders not supported");
    const folders = [];
    for (let i = 0; i < n; i++) folders.push(readFolder(r));
    if (r.int() !== ID.UNPACK_SIZE) throw new Bad7z("7z unpack sizes missing");
    for (const f of folders) for (let i = 0; i < f.totalOut; i++) f.unpackSizes.push(r.int());
    for (;;) {
        const id = r.int();
        if (id === ID.END) break;
        if (id === ID.CRC) r.digests(n).forEach((c, i) => { folders[i].crc = c; });
        else throw new Bad7z("unexpected 7z unpack info field " + id);
    }
    return folders;
}

function readSubStreams(r, folders) {
    const counts = folders.map(() => 1);
    let id = r.int();
    if (id === ID.NUM_UNPACK) {
        for (let i = 0; i < folders.length; i++) counts[i] = r.int(1 << 24);
        id = r.int();
    }
    const sizes = folders.map(() => []);
    const hasSizes = id === ID.SIZE;
    folders.forEach((f, i) => {
        const total = f.unpackSizes[f.mainOut];
        let used = 0;
        for (let k = 0; k < counts[i] - 1 && hasSizes; k++) {
            const s = r.int();
            sizes[i].push(s);
            used += s;
        }
        if (counts[i] > 0) {
            if (used > total) throw new Bad7z("7z substream sizes too big");
            sizes[i].push(total - used);
        }
    });
    if (hasSizes) id = r.int();
    const crcs = folders.map((f, i) => (counts[i] === 1 && f.crc !== null ? [f.crc] : null));
    for (;;) {
        if (id === ID.END) break;
        if (id === ID.CRC) {
            let missing = 0;
            folders.forEach((f, i) => { if (!crcs[i]) missing += counts[i]; });
            const list = r.digests(missing);
            let k = 0;
            folders.forEach((f, i) => { if (!crcs[i]) crcs[i] = list.slice(k, (k += counts[i])); });
        } else {
            throw new Bad7z("unexpected 7z substream field " + id);
        }
        id = r.int();
    }
    return { counts, sizes, crcs };
}

function readStreamsInfo(r) {
    const si = { pack: null, folders: [], sub: null };
    for (;;) {
        const id = r.int();
        if (id === ID.END) break;
        if (id === ID.PACK) si.pack = readPackInfo(r);
        else if (id === ID.UNPACK) si.folders = readUnpackInfo(r);
        else if (id === ID.SUBSTREAMS) si.sub = readSubStreams(r, si.folders);
        else throw new Bad7z("unexpected 7z streams field " + id);
    }
    if (!si.sub) si.sub = { counts: si.folders.map(() => 1), sizes: si.folders.map((f) => [f.unpackSizes[f.mainOut]]), crcs: si.folders.map((f) => [f.crc]) };
    // Absolute offset of each folder's first packed stream
    if (si.pack) {
        let pos = 32 + si.pack.packPos, k = 0;
        const starts = si.pack.sizes.map((s) => { const o = pos; pos += s; return o; });
        for (const f of si.folders) {
            f.packIndex = k;
            f.packOffset = starts[k];
            f.packSizes = si.pack.sizes.slice(k, k + f.packed.length);
            k += f.packed.length;
        }
        if (k > si.pack.sizes.length) throw new Bad7z("7z folders use more packed streams than listed");
    }
    return si;
}

function readFiles(r) {
    const n = r.int(1 << 24);
    const files = Array.from({ length: n }, () => ({ name: "", emptyStream: false, emptyFile: false, anti: false, attrib: null }));
    let empties = [];
    for (;;) {
        const type = r.int();
        if (type === ID.END) break;
        const size = r.int(MAX_HEADER);
        const end = r.p + size;
        if (type === ID.EMPTY_STREAM) {
            r.bits(n).forEach((b, i) => { files[i].emptyStream = b; });
            empties = files.filter((f) => f.emptyStream);
        } else if (type === ID.EMPTY_FILE || type === ID.ANTI) {
            r.bits(empties.length).forEach((b, i) => { empties[i][type === ID.ANTI ? "anti" : "emptyFile"] = b; });
        } else if (type === ID.NAME) {
            if (r.byte() !== 0) throw new Bad7z("external 7z names not supported");
            const raw = r.bytes(end - r.p);
            let start = 0, k = 0;
            for (let i = 0; i + 1 < raw.length && k < n; i += 2) {
                if (raw[i] === 0 && raw[i + 1] === 0) {
                    files[k++].name = new TextDecoder("utf-16le").decode(raw.subarray(start, i));
                    start = i + 2;
                }
            }
        } else if (type === ID.ATTRIBUTES) {
            const def = r.defined(n);
            if (r.byte() !== 0) throw new Bad7z("external 7z attributes not supported");
            def.forEach((d, i) => { if (d) files[i].attrib = r.u32(); });
        }
        r.p = end;
    }
    return files;
}

function decodeFolder(folder, packed) {
    if (folder.coders.length !== 1 || folder.packed.length !== 1) throw new Bad7z("7z header uses a coder chain");
    const c = folder.coders[0];
    const size = folder.unpackSizes[folder.mainOut];
    if (c.method === "lzma") return decodeLzma(c.props, packed, size);
    if (c.method === "lzma2") return decodeLzma2(packed, size);
    if (c.method === "copy") return packed.slice(0, size);
    throw new Bad7z("7z header packed with " + c.method);
}

// Coder chains decodeFolderWhole handles (7-Zip display order)
const WHOLE_CHAINS = new Set(["lzma", "lzma2", "bcj+lzma", "bcj+lzma2"]);

function canDecodeWhole(folder) {
    return folder.packSizes.length === 1 && WHOLE_CHAINS.has(folder.coders.map((c) => c.method).reverse().join("+"));
}

/**
 * Decodes a whole folder (as listed in read7zIndex's `folders`) from its packed bytes: LZMA or LZMA2, optionally
 * followed by BCJ x86.
 */
function decodeFolderWhole(folder, packed) {
    if (!canDecodeWhole(folder)) throw new Bad7z("7z folder coders not supported here");
    let outIndex = 0, coder = null;
    for (const c of folder.coders) {
        if (c.method === "lzma" || c.method === "lzma2") { coder = c; break; }
        outIndex += c.numOut;
    }
    const size = folder.unpackSizes[outIndex];
    const props = Uint8Array.from(coder.props.match(/../g) || [], (x) => parseInt(x, 16));
    const out = coder.method === "lzma" ? decodeLzma(props, packed, size) : decodeLzma2(packed, size);
    if (folder.coders.length === 2) bcjX86Decode(out);
    return out;
}

/**
 * Member index of a 7z archive. read(start, length) → Uint8Array. Returns
 * { kind: "7z", entries, folders, solid, requests } or null when it isn't a 7z that can be indexed (encrypted header,
 * damaged, unsupported layout). Entries: { name, method, dataOffset, csize, size, crc32, folder, folderOffset }; a
 * member alone in a Copy folder is method 0 (read by Range), alone in a Deflate folder method 8, else the folder's
 * coder chain ("lzma2", "bcj+lzma2", …).
 */
async function read7zIndex(read, size) {
    let requests = 0;
    const get = (start, length) => { requests++; return read(start, length); };
    if (size < 32) return null;
    // One read covers the signature header; a second the end header and, usually, its packed form just before it
    const sig = await get(0, 32);
    for (let i = 0; i < 6; i++) if (sig[i] !== SIGNATURE[i]) return null;
    const sv = new DataView(sig.buffer, sig.byteOffset, 32);
    const nextOffset = Number(sv.getBigUint64(12, true)), nextSize = Number(sv.getBigUint64(20, true));
    const headerCrc = sv.getUint32(28, true);
    if (nextSize === 0) return { kind: "7z", entries: [], folders: [], solid: false, requests, headerCrc };
    const headerAt = 32 + nextOffset;
    if (nextSize > MAX_HEADER || headerAt + nextSize > size) return null;
    const tailStart = Math.max(32, headerAt - TAIL_READ);
    const tail = await get(tailStart, headerAt + nextSize - tailStart);
    const slice = async (start, length) => (start >= tailStart && start + length <= headerAt + nextSize ? tail.subarray(start - tailStart, start - tailStart + length) : get(start, length));
    try {
        let header = tail.subarray(headerAt - tailStart);
        let r = new Reader(header);
        let id = r.int();
        if (id === ID.ENCODED_HEADER) {
            const si = readStreamsInfo(r);
            if (!si.pack || si.folders.length !== 1) throw new Bad7z("bad 7z encoded header");
            const f = si.folders[0];
            if (f.coders.some((c) => c.method === "aes")) return null;
            const packed = await slice(f.packOffset, f.packSizes[0]);
            header = decodeFolder(f, packed);
            r = new Reader(header);
            id = r.int();
        }
        if (id !== ID.HEADER) throw new Bad7z("7z header missing");
        let si = { folders: [], sub: { counts: [], sizes: [], crcs: [] } };
        let files = [];
        for (;;) {
            id = r.int();
            if (id === ID.END) break;
            if (id === ID.ARCHIVE_PROPS) {
                for (let t = r.int(); t !== ID.END; t = r.int()) r.bytes(r.int(MAX_HEADER));
            } else if (id === ID.ADDITIONAL) {
                readStreamsInfo(r);
            } else if (id === ID.MAIN) {
                si = readStreamsInfo(r);
            } else if (id === ID.FILES) {
                files = readFiles(r);
            } else {
                throw new Bad7z("unexpected 7z header field " + id);
            }
        }
        return { kind: "7z", ...buildEntries(si, files, size), requests, headerCrc };
    } catch (e) {
        if (e instanceof Bad7z || e.name === "LzmaError") return null;
        throw e;
    }
}

function buildEntries(si, files, size) {
    const folders = si.folders.map((f) => ({
        packOffset: f.packOffset,
        packSizes: f.packSizes,
        unpackSize: f.unpackSizes[f.mainOut],
        coders: f.coders.map((c) => ({ method: c.method, id: c.id, props: hex(c.props), numIn: c.numIn, numOut: c.numOut })),
        bindPairs: f.bindPairs,
        packed: f.packed,
        unpackSizes: f.unpackSizes,
        streams: si.sub.counts[si.folders.indexOf(f)]
    }));
    for (const f of folders) {
        if (f.packOffset === undefined || f.packOffset + f.packSizes.reduce((a, b) => a + b, 0) > size) throw new Bad7z("7z packed data outside the archive");
    }
    // Named in 7-Zip's display order ("bcj+lzma2"), the reverse of the stored coder order
    const chainName = (f) => f.coders.map((c) => c.method).reverse().join("+");
    const entries = [];
    let fi = 0, k = 0, offset = 0;
    for (const file of files) {
        if (file.anti) continue;
        if (file.emptyStream && !file.emptyFile) continue;
        if (file.emptyStream) {
            entries.push({ name: file.name, method: 0, dataOffset: 0, csize: 0, size: 0, crc32: null, folder: -1, folderOffset: 0 });
            continue;
        }
        while (fi < folders.length && k >= si.sub.counts[fi]) { fi++; k = 0; offset = 0; }
        if (fi >= folders.length) throw new Bad7z("7z has more files than streams");
        const f = folders[fi];
        const fileSize = si.sub.sizes[fi][k];
        const crc = si.sub.crcs[fi] ? si.sub.crcs[fi][k] : null;
        const e = { name: file.name, method: chainName(f), dataOffset: null, csize: null, size: fileSize, crc32: crcHex(crc), folder: fi, folderOffset: offset };
        const alone = f.coders.length === 1 && f.packed.length === 1;
        if (alone && f.coders[0].method === "copy") {
            e.method = 0;
            e.dataOffset = f.packOffset + offset;
            e.csize = fileSize;
        } else if (alone && f.coders[0].method === "deflate" && f.streams === 1) {
            e.method = 8;
            e.dataOffset = f.packOffset;
            e.csize = f.packSizes[0];
        }
        entries.push(e);
        offset += fileSize;
        k++;
    }
    const solid = folders.some((f) => f.streams > 1);
    return { entries, folders, solid };
}

export { read7zIndex, decodeFolderWhole, canDecodeWhole, CODERS };
