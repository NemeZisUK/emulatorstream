// Reference save store for EJS_storageUrl (docs/storage-api.md), used by dev-server.mjs --save-dir.
// Files live in <dir>/<account>/<kind>/<game>/<path>; the account comes from the bearer token ("guest" without one).
import fs from "node:fs";
import path from "node:path";

const KINDS = new Set(["save", "state", "disk"]);
const MAX_BODY = 64 * 1024 * 1024;
const safePart = (s) => typeof s === "string" && s !== "" && s !== "." && s !== ".." && !/[\\/\0]/.test(s);

export function createSaveStoreHandler({ dir, prefix = "/saves/", tokens = null }) {
    const root = path.resolve(dir);
    fs.mkdirSync(root, { recursive: true });
    // tokens: Map token → account; null = any token is its own account
    const accountOf = (req) => {
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        if (tokens) return m && tokens.has(m[1]) ? tokens.get(m[1]) : null;
        return m ? m[1] : "guest";
    };
    const walk = (base, rel, out) => {
        let names = [];
        try { names = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return out; }
        for (const d of names) {
            const r = rel ? rel + "/" + d.name : d.name;
            if (d.isDirectory()) walk(base, r, out);
            else if (d.isFile() && !d.name.endsWith(".tmp")) {
                const st = fs.statSync(path.join(base, r));
                out.push({ path: r, size: st.size, mtime: Math.floor(st.mtimeMs) });
            }
        }
        return out;
    };

    return function handle(req, res, urlPath, headers) {
        if (!urlPath.startsWith(prefix)) return false;
        const h = { ...headers, "Cache-Control": "no-store" };
        const send = (status, body, type) => {
            if (body !== undefined) h["Content-Type"] = type || "application/json; charset=utf-8";
            res.writeHead(status, h).end(body);
            return true;
        };
        if (req.method === "OPTIONS") {
            h["Access-Control-Allow-Methods"] = "GET, HEAD, PUT, DELETE";
            h["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-EJS-Mtime";
            h["Access-Control-Max-Age"] = "86400";
            return send(204, undefined);
        }
        const account = accountOf(req);
        if (!account || !safePart(account)) return send(401, JSON.stringify({ error: "not signed in" }));
        const parts = urlPath.slice(prefix.length).split("/");
        const [kind, game, ...rest] = parts;
        if (!KINDS.has(kind) || !safePart(game)) return send(400, JSON.stringify({ error: "bad path" }));
        const gameDir = path.join(root, account, kind, game);
        const listing = rest.length === 0 || (rest.length === 1 && rest[0] === "");
        if (listing) {
            if (req.method !== "GET") return send(405, undefined);
            return send(200, JSON.stringify({ files: walk(gameDir, "", []) }));
        }
        if (!rest.every(safePart)) return send(400, JSON.stringify({ error: "bad path" }));
        const file = path.join(gameDir, ...rest);
        if (req.method === "GET" || req.method === "HEAD") {
            if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, JSON.stringify({ error: "not found" }));
            const data = fs.readFileSync(file);
            h["Content-Length"] = data.length;
            return send(200, req.method === "HEAD" ? undefined : data, "application/octet-stream");
        }
        if (req.method === "DELETE") {
            if (!fs.existsSync(file)) return send(404, undefined);
            fs.unlinkSync(file);
            return send(204, undefined);
        }
        if (req.method === "PUT") {
            const chunks = [];
            let size = 0;
            req.on("data", (c) => {
                size += c.length;
                if (size > MAX_BODY) { req.destroy(); return; }
                chunks.push(c);
            });
            req.on("end", () => {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                const tmp = file + "." + process.pid + ".tmp";
                fs.writeFileSync(tmp, Buffer.concat(chunks));
                const mtime = Number(req.headers["x-ejs-mtime"]);
                if (mtime > 0) fs.utimesSync(tmp, new Date(mtime), new Date(mtime));
                fs.renameSync(tmp, file);
                send(204, undefined);
            });
            return true;
        }
        return send(405, undefined);
    };
}
