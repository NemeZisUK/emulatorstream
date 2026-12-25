// RetroAchievements glue for the RetroArch cheevos patch (patches/RetroArch/0003-emulatorjs-cheevos.patch).
// The core calls Module.esCheevosRequest for every RA request; it goes to the host's proxy (EJS_raProxy),
// which adds CORS and the client User-Agent (tools/emulatorstream/ra-proxy.mjs, docs/retroachievements.md).

export const CLIENT_NAME = "EmulatorStream.js";
export const CLIENT_VERSION = "0.1";
// Hardcore needs RetroAchievements to approve this client; until then only EJS_raHardcoreTest turns it on
export const HARDCORE_APPROVED = false;
// localStorage key for the player's own sign-in (user + token, never the password); localStorage is per site
export const ACCOUNT_KEY = "EmulatorStream-ra-account";
// What hardcore mode turns off, with the text shown to the player
export const HARDCORE_BLOCKS = {
    loadState: "Loading states",
    rewind: "Rewind",
    slowMotion: "Slow motion",
    cheats: "Cheats"
};
const HASH_RE = /^[0-9a-f]{32}$/i;

const cfgString = (v) => '"' + String(v).replace(/["\\\r\n]/g, "") + '"';
const cleanText = (v) => typeof v === "string" ? v.trim() : "";

export function readStoredAccount(storage) {
    try {
        const j = JSON.parse(storage.getItem(ACCOUNT_KEY));
        if (j && cleanText(j.user) && cleanText(j.token)) return { user: cleanText(j.user), token: cleanText(j.token) };
    } catch (e) { /* missing or not JSON */ }
    return null;
}

export function storeAccount(storage, { user, token }) {
    storage.setItem(ACCOUNT_KEY, JSON.stringify({ user: cleanText(user), token: cleanText(token) }));
}

export function forgetAccount(storage) {
    try { storage.removeItem(ACCOUNT_KEY); } catch (e) { /* storage blocked */ }
}

/**
 * Which RA account a game uses: the host's (EJS_raUser + EJS_raToken, or EJS_raAccount later) wins and locks the
 * menu, then the player's own stored sign-in. EJS_raLogin=false hides the player sign-in.
 * @returns {{user: string, token: string, source: "host"|"player"|"none", canSignIn: boolean}}
 */
export function pickAccount(config = {}, storage = null) {
    const hostUser = cleanText(config.raUser), hostToken = cleanText(config.raToken);
    const hostGetter = typeof config.raAccount === "function";
    if ((hostUser && hostToken) || hostGetter) {
        return { user: hostUser, token: hostToken, source: "host", canSignIn: false };
    }
    const canSignIn = config.raLogin !== false && !!storage;
    const stored = canSignIn ? readStoredAccount(storage) : null;
    if (stored) return { ...stored, source: "player", canSignIn };
    return { user: "", token: "", source: "none", canSignIn };
}

/**
 * Manifest discs[] entry for a path the core opened (an m3u line, usually "/<dir>/<disc path>").
 * Exact relative path first, then the file name, then the file name ignoring case.
 */
export function discForPath(discs, path) {
    const p = String(path).replace(/\\/g, "/");
    const base = p.slice(p.lastIndexOf("/") + 1);
    const baseOf = (d) => d.path.slice(d.path.lastIndexOf("/") + 1);
    return discs.find((d) => p === d.path || p.endsWith("/" + d.path))
        || discs.find((d) => baseOf(d) === base)
        || discs.find((d) => baseOf(d).toLowerCase() === base.toLowerCase())
        || null;
}

export function hardcoreWanted(config = {}) {
    return config.raHardcore === true && (HARDCORE_APPROVED || config.raHardcoreTest === true);
}

export class EJS_CheevosError extends Error {
    constructor(message, code) {
        super(message);
        this.name = "EJS_CheevosError";
        this.code = code;
    }
}

export class EJS_Cheevos {
    /**
     * @param {object} opts
     * @param {string} opts.proxy   proxy URL (EJS_raProxy)
     * @param {string} [opts.user]  RA user name (EJS_raUser)
     * @param {string} [opts.token] RA login token (EJS_raToken), never a password
     * @param {string|function} [opts.hash] RA game hash for images the core can't hash (EJS_raHash);
     *        a function gets the disc path being inserted, or "" for the game load
     * @param {function} [opts.manifest] returns the streaming manifest (raHash, discs[].raHash), or null
     * @param {function} [opts.onEvent] called with {type, id, title, description, value}
     * @param {function} [opts.fetch]
     * @param {string} [opts.source]  "host" | "player" | "none" (see pickAccount)
     * @param {boolean} [opts.canSignIn] the player may sign in/out from the menu
     * @param {function} [opts.getAccount] host getter → {user, token} (or a promise), read once before start
     * @param {boolean} [opts.hardcore]
     * @param {boolean} [opts.badges] fetch achievement badges (default true)
     */
    constructor(opts = {}) {
        this.proxy = typeof opts.proxy === "string" ? opts.proxy : "";
        this.user = cleanText(opts.user);
        this.token = cleanText(opts.token);
        this.hash = opts.hash;
        this.manifest = typeof opts.manifest === "function" ? opts.manifest : () => null;
        this.onEvent = typeof opts.onEvent === "function" ? opts.onEvent : null;
        this.fetch = opts.fetch || ((...a) => globalThis.fetch(...a));
        this.source = opts.source || (this.user && this.token ? "host" : "none");
        this.canSignIn = opts.canSignIn === true;
        this.getAccount = typeof opts.getAccount === "function" ? opts.getAccount : null;
        this.hardcore = opts.hardcore === true;
        this.badges = opts.badges !== false;
        this.accountError = null;
        this.events = [];
        this.requests = 0;
    }

    get configured() {
        return this.proxy !== "" && this.user !== "" && this.token !== "";
    }

    // Hardcore rules apply only when the game really runs with achievements
    get hardcoreActive() {
        return this.hardcore && this.configured;
    }

    // Reads the host getter (EJS_raAccount) once; a failure leaves achievements off for this game
    async resolveAccount() {
        if (!this.getAccount) return this.configured;
        try {
            const a = await this.getAccount();
            this.user = cleanText(a && a.user);
            this.token = cleanText(a && a.token);
        } catch (e) {
            this.user = this.token = "";
            this.accountError = e && e.message ? e.message : String(e);
        }
        this.getAccount = null;
        return this.configured;
    }

    // retroarch.cfg lines
    cfgLines() {
        if (!this.configured) return "cheevos_enable = false\n";
        return "cheevos_enable = true\n" +
            "cheevos_username = " + cfgString(this.user) + "\n" +
            "cheevos_token = " + cfgString(this.token) + "\n" +
            "cheevos_hardcore_mode_enable = " + (this.hardcore ? "true" : "false") + "\n" +
            "cheevos_verbose_enable = true\n" +
            "cheevos_badges_enable = " + (this.badges ? "true" : "false") + "\n" +
            "cheevos_visibility_account = true\n";
    }

    /**
     * Hash the core should use instead of hashing the file itself: host first, then the manifest.
     * path = disc being inserted (RetroArch disk control), "" for the game load. null = let the core hash it.
     */
    gameHash(path = "") {
        const ok = (h) => (typeof h === "string" && HASH_RE.test(h) ? h.toLowerCase() : null);
        let m = null;
        try { m = this.manifest(); } catch (e) { m = null; }
        const own = ok(typeof this.hash === "function" ? this.hash(path || "") : path ? null : this.hash);
        if (own) return own;
        const discs = m && Array.isArray(m.discs) ? m.discs.filter((d) => d && typeof d.path === "string") : [];
        if (path && discs.length) {
            const d = discForPath(discs, path);
            return d ? ok(d.raHash) : null;
        }
        // Single-image game: every insert is the same image
        if (path && typeof this.hash === "string") return ok(this.hash);
        return ok(m && m.raHash) || (discs.length ? ok(discs[0].raHash) : null);
    }

    async request(url, post, userAgent) {
        this.requests++;
        const headers = { "X-RA-Target": url, "X-RA-User-Agent": userAgent || `${CLIENT_NAME}/${CLIENT_VERSION} (Web)` };
        const init = { method: post === null || post === undefined ? "GET" : "POST", headers, cache: "no-store", credentials: "omit" };
        if (init.method === "POST") {
            headers["Content-Type"] = "application/x-www-form-urlencoded";
            init.body = post;
        }
        const r = await this.fetch(this.proxy, init);
        return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
    }

    event(e) {
        this.events.push(e);
        if (this.events.length > 200) this.events.shift();
        if (this.onEvent) {
            try { this.onEvent(e); } catch (err) { console.warn(err); }
        }
    }

    // Properties the core reads from its Module object
    moduleHooks() {
        return {
            esCheevosRequest: (url, post, ua) => this.request(url, post, ua),
            esCheevosEvent: (e) => this.event(e),
            esCheevosHash: (path) => this.gameHash(path)
        };
    }

    /**
     * Exchanges a password for a token through the proxy. The password is sent once and never kept.
     * @returns {Promise<{user: string, token: string, displayName: string}>}
     */
    static async login({ proxy, user, password, fetch: f }) {
        const doFetch = f || ((...a) => globalThis.fetch(...a));
        const body = new URLSearchParams({ r: "login2", u: user, p: password }).toString();
        const r = await doFetch(proxy, {
            method: "POST", cache: "no-store", credentials: "omit", body,
            headers: { "X-RA-Target": "https://retroachievements.org/dorequest.php", "X-RA-User-Agent": `${CLIENT_NAME}/${CLIENT_VERSION} (Web)`, "Content-Type": "application/x-www-form-urlencoded" }
        });
        let j = null;
        try { j = await r.json(); } catch (e) { /* not JSON */ }
        if (!j || !j.Success || !j.Token) throw new EJS_CheevosError((j && j.Error) || `RetroAchievements login failed (HTTP ${r.status})`, (j && j.Code) || "login_failed");
        return { user: j.User || user, token: j.Token, displayName: j.User || user };
    }
}
