// True when the module at `metaUrl` is the script node was started with, also through an npm bin symlink.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export function isMain(metaUrl) {
    if (!process.argv[1]) return false;
    const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
    return real(process.argv[1]) === real(fileURLToPath(metaUrl));
}
