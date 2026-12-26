// File answers with HTTP Range, strong ETag and If-Range (RFC 9110) for the EmulatorStream.js servers.
import fs from "node:fs";
import path from "node:path";

// Strong validator from size + mtime, so If-Range can use it
export const etagOf = (st) => `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

// RFC 9110 13.1.5: strong ETag compare, or exact HTTP-date match with Last-Modified
export function ifRangeMatches(value, etag, lastModified) {
    const v = String(value).trim();
    if (v.startsWith('"') || v.startsWith("W/")) return v === etag;
    return v === lastModified;
}

/** "bytes=a-b" → { start, end }; "invalid" for a range that can't be served; null = no usable Range header */
export function parseRange(header, size) {
    if (!header) return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
    if (!m || (m[1] === "" && m[2] === "")) return "invalid";
    let start, end = size - 1;
    if (m[1] === "") start = Math.max(0, size - Number(m[2]));
    else { start = Number(m[1]); if (m[2] !== "") end = Math.min(Number(m[2]), size - 1); }
    if (start > end || start >= size) return "invalid";
    return { start, end };
}

export const TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".wasm": "application/wasm",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
    ".map": "application/json", ".webmanifest": "application/manifest+json"
};
export const contentType = (file) => TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";

/** Path inside `base` for the URL part `rel`, or null if it leaves `base` or names a dot file/folder */
export function resolveSafe(base, rel, { allowDot = false } = {}) {
    const norm = path.posix.normalize("/" + rel);
    if (!allowDot && norm.split("/").some((p) => p.startsWith("."))) return null;
    if (norm.includes("\0")) return null;
    const p = path.resolve(base, "." + norm);
    return p === base || p.startsWith(base + path.sep) ? p : null;
}

/**
 * Answer GET/HEAD with `file` (already stat'ed as `st`), honouring Range and If-Range.
 * `headers` are sent with every answer; done(status, bytes, range) is called once.
 */
export function sendFile(req, res, file, st, headers, done = () => {}) {
    const h = { ...headers, "Content-Type": headers["Content-Type"] || contentType(file), "Last-Modified": st.mtime.toUTCString(), "ETag": etagOf(st) };
    const rangeOn = h["Accept-Ranges"] === "bytes";
    let header = rangeOn ? req.headers.range : undefined;
    // If-Range that doesn't match means the file changed: send the whole current file
    if (header && req.headers["if-range"] && !ifRangeMatches(req.headers["if-range"], h.ETag, h["Last-Modified"])) header = undefined;
    const r = parseRange(header, st.size);
    if (r === "invalid") {
        res.writeHead(416, { ...h, "Content-Range": `bytes */${st.size}` }).end();
        done(416, 0, header);
        return;
    }
    let start = 0, end = st.size - 1, status = 200;
    if (r) { ({ start, end } = r); status = 206; h["Content-Range"] = `bytes ${start}-${end}/${st.size}`; }
    h["Content-Length"] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, h);
    if (req.method === "HEAD" || st.size === 0) { res.end(); done(status, 0, header); return; }
    fs.createReadStream(file, { start, end })
        .on("end", () => done(status, end - start + 1, header))
        .on("error", () => res.destroy())
        .pipe(res);
}
