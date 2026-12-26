// EmulatorStream.js static site: shared helpers for index.html and play.html (no game data here)
export async function loadLibrary() {
    const res = await fetch("library.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`library.json: HTTP ${res.status}`);
    const lib = await res.json();
    if (lib.emulatorstream !== 1 || !Array.isArray(lib.games)) throw new Error("library.json: unknown format");
    return lib;
}

export function formatSize(n) {
    if (!(n > 0)) return "";
    if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + " KB";
    if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB";
    return (n / 1073741824).toFixed(1) + " GB";
}

// "Game (Europe) (En,Fr)" → { name: "Game", tags: "(Europe) (En,Fr)" }
export function splitTitle(title) {
    const i = title.search(/\s[([]/);
    return i < 0 ? { name: title, tags: "" } : { name: title.slice(0, i), tags: title.slice(i + 1) };
}

export function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") e.className = v; else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children) if (c !== null && c !== undefined && c !== "") e.append(c);
    return e;
}
