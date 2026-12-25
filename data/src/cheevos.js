// RetroAchievements glue for the RetroArch cheevos patch (patches/RetroArch/0003-emulatorjs-cheevos.patch).
// The core calls Module.esCheevosRequest for every RA request; it goes to the host's proxy (EJS_raProxy),
// which adds CORS and the client User-Agent (tools/emulatorstream/ra-proxy.mjs, docs/retroachievements.md).

export const CLIENT_NAME = "EmulatorStream.js";
export const CLIENT_VERSION = "0.1";
const HASH_RE = /^[0-9a-f]{32}$/i;

const cfgString = (v) => '"' + String(v).replace(/["\\\r\n]/g, "") + '"';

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
     * @param {string|function} [opts.hash] RA game hash for images the core can't hash (EJS_raHash)
     * @param {function} [opts.onEvent] called with {type, id, title, description, value}
     * @param {function} [opts.fetch]
     */
    constructor(opts = {}) {
        this.proxy = typeof opts.proxy === "string" ? opts.proxy : "";
        this.user = typeof opts.user === "string" ? opts.user.trim() : "";
        this.token = typeof opts.token === "string" ? opts.token.trim() : "";
        this.hash = opts.hash;
        this.onEvent = typeof opts.onEvent === "function" ? opts.onEvent : null;
        this.fetch = opts.fetch || ((...a) => globalThis.fetch(...a));
        this.events = [];
        this.requests = 0;
    }

    get configured() {
        return this.proxy !== "" && this.user !== "" && this.token !== "";
    }

    // retroarch.cfg lines; softcore only until RetroAchievements approves the client
    cfgLines() {
        if (!this.configured) return "cheevos_enable = false\n";
        return "cheevos_enable = true\n" +
            "cheevos_username = " + cfgString(this.user) + "\n" +
            "cheevos_token = " + cfgString(this.token) + "\n" +
            "cheevos_hardcore_mode_enable = false\n" +
            "cheevos_verbose_enable = true\n" +
            "cheevos_badges_enable = true\n" +
            "cheevos_visibility_account = true\n";
    }

    gameHash() {
        let h = typeof this.hash === "function" ? this.hash() : this.hash;
        return typeof h === "string" && HASH_RE.test(h) ? h.toLowerCase() : null;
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
            esCheevosHash: () => this.gameHash()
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
