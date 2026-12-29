// Split archives read as one file: 7z volumes (name.7z.001, .002, …) are plain byte splits; RAR volumes
// (name.part1.rar, …) are whole RAR archives back to back, which archiverar.js walks one after another.
import fs from "node:fs";
import path from "node:path";

const SPLIT_7Z = /^(.*\.7z)\.(0*1)$/i;
const SPLIT_RAR = /^(.*\.part)(0*1)(\.rar)$/i;

// Paths of every part of a split archive, from its first part; null when the name isn't a first part
export function volumeParts(file) {
    const dir = path.dirname(file), base = path.basename(file);
    let name = null;
    let m = SPLIT_7Z.exec(base);
    if (m) name = (n) => m[1] + "." + String(n).padStart(m[2].length, "0");
    else if ((m = SPLIT_RAR.exec(base))) name = (n) => m[1] + String(n).padStart(m[2].length, "0") + m[3];
    if (!name) return null;
    const parts = [];
    for (let n = 1; ; n++) {
        const p = path.join(dir, name(n));
        if (!fs.existsSync(p)) break;
        parts.push(p);
    }
    return parts.length ? parts : null;
}

// Archive type by name, split names included: "7z", "rar" or null
export function archiveKind(file) {
    const base = path.basename(file);
    if (/\.7z$/i.test(base) || SPLIT_7Z.test(base)) return "7z";
    if (/\.rar$/i.test(base)) return "rar";
    return null;
}

// Archives that get a seek index: zip, 7z, RAR, and the first part of a split 7z/RAR (later parts belong to it)
const LATER_RAR_PART = /\.part0*([2-9]|[1-9]\d+)\.rar$/i;
export function isIndexedArchive(name) {
    return /\.(zip|7z|rar|7z\.0*1)$/i.test(name || "") && !LATER_RAR_PART.test(name);
}

// An archive, or all parts of a split one, as one read-only file
export class ArchiveFile {
    constructor(file) {
        this.parts = volumeParts(file) || [file];
        this.fds = [];
        this.starts = [];
        this.sizes = [];
        let at = 0;
        try {
            for (const p of this.parts) {
                const fd = fs.openSync(p, "r");
                this.fds.push(fd);
                const size = fs.fstatSync(fd).size;
                this.starts.push(at);
                this.sizes.push(size);
                at += size;
            }
        } catch (e) {
            this.close();
            throw e;
        }
        this.size = at;
    }

    // Like fs.readSync(fd, buf, off, len, pos) over the joined parts; returns the bytes read
    read(buf, off, len, pos) {
        let done = 0;
        for (let k = 0; k < this.fds.length && done < len; k++) {
            const s = this.starts[k], e = s + this.sizes[k];
            const a = Math.max(pos + done, s), b = Math.min(pos + len, e);
            if (b <= a) continue;
            const n = fs.readSync(this.fds[k], buf, off + (a - pos), b - a, a - s);
            done += n;
            if (n < b - a) break;
        }
        return done;
    }

    bytes(pos, len) {
        const b = Buffer.alloc(len);
        this.read(b, 0, len, pos);
        return new Uint8Array(b.buffer, b.byteOffset, len);
    }

    close() {
        for (const fd of this.fds) fs.closeSync(fd);
        this.fds = [];
    }
}
