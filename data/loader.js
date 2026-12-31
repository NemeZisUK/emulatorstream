const folderPath = (path) => {
    const filename = path.split("/").pop();
    return path.substring(0, path.length - filename.length);
};

let scriptPath = (typeof window.EJS_pathtodata === "string") ? window.EJS_pathtodata : folderPath((new URL(document.currentScript.src)).pathname);
if (!scriptPath.endsWith("/")) {
    scriptPath += "/";
}

const debug = window.EJS_DEBUG_XX === true;

if (debug) {
    console.log("Script Path:", scriptPath);
}

function resolvePath(path) {
    let resolved;
    if ("undefined" != typeof EJS_paths && typeof EJS_paths[path] === "string") {
        resolved = EJS_paths[path];
    } else if (path.endsWith("emulator.min.js") || path.endsWith("css")) {
        resolved = scriptPath + path;
    } else {
        resolved = scriptPath + "src/" + path;
    }
    return new URL(resolved, document.baseURI).href;
}

async function loadScript(file) {
    try {
        const script = resolvePath(file);
        const module = await import(script);
        return module.default;
    } catch(e) {
        if (debug) console.error(e);
        const module = await filesMissing(file);
        return module;
    }
}

function loadStyle(file) {
    return new Promise(function(resolve) {
        let css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = resolvePath(file);
        css.onload = resolve;
        css.onerror = () => {
            filesMissing(file).then(e => resolve());
        }
        document.head.appendChild(css);
    })
}
async function filesMissing(file) {
    console.error("Failed to load " + file);
    let minifiedFailed = file.includes("min");
    const errorMessage = `Failed to load ${file} because it's likely that the minified files are missing.
To fix this you have 3 options:
  1. You can download the zip from the latest release here: https://github.com/EmulatorJS/EmulatorJS/releases/latest - Recommended
  2. You can download the zip from here: https://cdn.emulatorjs.org/stable/data/emulator.min.zip and extract it to the data/ folder
  3. You can build the files by running "npm i && npm run build" in the data/minify folder.`;
    console[minifiedFailed ? "warn" : "error"](errorMessage);
    if (minifiedFailed) {
        console.log("Attempting to load non-minified files");
        if (file === "emulator.min.js") {
            return await loadScript("emulator.js");
        } else {
            await loadStyle("emulator.css");
        }
    }
}

function getLanguagePath(language) {
    if ("undefined" != typeof EJS_paths && typeof EJS_paths[language] === "string") {
        return { path: EJS_paths[language], fallback: null };
    }

    const base = scriptPath + "localization/" + language + ".json";
    let fallback = null;

    if (language.includes("-") || language.includes("_")) {
        fallback = scriptPath + "localization/" + language.split(/[-_]/)[0] + ".json";
    }

    return { path: base, fallback };
}

async function fetchJson(path) {
    try {
        const response = await fetch(path);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } catch (e) {
        console.warn("Failed to fetch language file:", path, e.message);
        return null;
    }
}

function mergeLanguages(baseJson, overrideJson) {
    if (!baseJson || !overrideJson) return baseJson || overrideJson || {};
    return { ...baseJson, ...overrideJson };
}

async function loadLanguage(config) {
    const defaultLangs = ["en", "en-US"];

    if (!config.language || defaultLangs.includes(config.language)) return config;

    console.log("Language:", config.language);

    let langData = {};
    const paths = getLanguagePath(config.language);

    try {
        const specificJson = await fetchJson(paths.path);
        
        if (paths.fallback) {
            const fallbackJson = await fetchJson(paths.fallback);
            langData = mergeLanguages(fallbackJson, specificJson || {});
        } else {
            langData = specificJson || {};
        }

        config.langJson = langData;
        
    } catch (e) {
        if (paths.fallback) {
            const fallbackLang = config.language.split(/[-_]/)[0];
            console.warn(`Language '${config.language}' not found, trying '${fallbackLang}'`);
            
            const fallbackJson = await fetchJson(paths.fallback);
            if (fallbackJson) {
                langData = fallbackJson;
                config.langJson = langData;
                config.language = fallbackLang;
            }
        } else {
            console.warn(`No language file found for '${config.language}'`);
            delete config.language;
            delete config.langJson;
        }
    }

    return config;
}

let config;

// Read the EJS_* globals only once the emulator script has loaded: some hosts set them while the loader is loading
function readConfig() { return {
    debug: debug,
    gameUrl: window.EJS_gameUrl,
    gameManifest: window.EJS_gameManifest,
    streamAuth: window.EJS_streamAuth,
    streamCacheSize: window.EJS_streamCacheSize,
    streamMemoryBudget: window.EJS_streamMemoryBudget,
    autoDiscSwap: window.EJS_autoDiscSwap,
    lazyDiscs: window.EJS_lazyDiscs,
    zipMembers: window.EJS_zipMembers,
    streamGameUrl: window.EJS_streamGameUrl,
    streamMode: window.EJS_streamMode,
    streamLock: window.EJS_streamLock,
    streamPreload: window.EJS_streamPreload,
    streamIndexWait: window.EJS_streamIndexWait,
    streamBadge: window.EJS_streamBadge,
    streamPauseNotice: window.EJS_streamPauseNotice,
    seekIndexBase: window.EJS_seekIndexBase,
    dosLaunch: window.EJS_dosLaunch,
    dosLaunchBase: window.EJS_dosLaunchBase,
    libraryBase: window.EJS_libraryBase,
    dataPath: scriptPath,
    system: window.EJS_core,
    biosUrl: window.EJS_biosUrl,
    biosCheck: window.EJS_biosCheck,
    freeBios: window.EJS_freeBios,
    doomIwads: window.EJS_doomIwads,
    doomMusicPacks: window.EJS_doomMusicPacks,
    doomIwad: window.EJS_doomIwad,
    exitUrl: window.EJS_exitUrl,
    gameName: window.EJS_gameName,
    color: window.EJS_color,
    theme: window.EJS_theme,
    themeLock: window.EJS_themeLock,
    uiScale: window.EJS_uiScale,
    reducedMotion: window.EJS_reducedMotion,
    highContrast: window.EJS_highContrast,
    menuKey: window.EJS_menuKey,
    padMenu: window.EJS_padMenu,
    adUrl: window.EJS_AdUrl,
    adMode: window.EJS_AdMode,
    adTimer: window.EJS_AdTimer,
    adSize: window.EJS_AdSize,
    alignStartButton: window.EJS_alignStartButton,
    VirtualGamepadSettings: window.EJS_VirtualGamepadSettings,
    buttonOpts: window.EJS_Buttons,
    volume: window.EJS_volume,
    defaultControllers: window.EJS_defaultControls,
    controlLayouts: window.EJS_controlLayouts,
    padType: window.EJS_padType,
    biosHelpUrl: window.EJS_biosHelpUrl,
    stateBrowser: window.EJS_stateBrowser,
    mouseControl: window.EJS_mouseControl,
    settingsSearch: window.EJS_settingsSearch,
    onRestart: window.EJS_onRestart,
    gameRegion: window.EJS_gameRegion,
    startOnLoad: window.EJS_startOnLoaded,
    fullscreenOnLoad: window.EJS_fullscreenOnLoaded,
    filePaths: window.EJS_paths,
    loadState: window.EJS_loadStateURL,
    cacheLimit: window.EJS_CacheLimit,
    cacheConfig: window.EJS_cacheConfig,
    cdnFallback: window.EJS_cdnFallback,
    upstreamUpdateCheck: window.EJS_upstreamUpdateCheck,
    cheats: window.EJS_cheats,
    cheatPath: window.EJS_cheatPath,
    defaultOptions: window.EJS_defaultOptions,
    gamePatchUrl: window.EJS_gamePatchUrl,
    patches: window.EJS_patches,
    patchLock: window.EJS_patchLock,
    gameHash: window.EJS_gameHash,
    gameParentUrl: window.EJS_gameParentUrl,
    netplayUrl: window.EJS_netplayServer,
    netplayICEServers: window.EJS_netplayICEServers,
    gameId: window.EJS_gameID,
    host: window.EJS_host,
    saveKey: window.EJS_saveKey,
    saveAccount: window.EJS_saveAccount,
    saveStorage: window.EJS_saveStorage,
    saveNotice: window.EJS_saveNotice,
    autoSaveState: window.EJS_autoSaveState,
    saveDisks: window.EJS_saveDisks,
    storage: window.EJS_storage,
    storageUrl: window.EJS_storageUrl,
    storageToken: window.EJS_storageToken,
    storageGetToken: window.EJS_storageGetToken,
    storageCredentials: window.EJS_storageCredentials,
    achievements: window.EJS_achievements,
    raProxy: window.EJS_raProxy,
    raUser: window.EJS_raUser,
    raToken: window.EJS_raToken,
    raHash: window.EJS_raHash,
    raAccount: window.EJS_raAccount,
    raLogin: window.EJS_raLogin,
    raBadges: window.EJS_raBadges,
    raHardcore: window.EJS_raHardcore,
    raHardcoreTest: window.EJS_raHardcoreTest,
    backgroundImg: window.EJS_backgroundImage,
    backgroundBlur: window.EJS_backgroundBlur,
    backgroundColor: window.EJS_backgroundColor,
    controlScheme: window.EJS_controlScheme,
    threads: window.EJS_threads,
    disableCue: window.EJS_disableCue,
    startBtnName: window.EJS_startButtonName,
    softLoad: window.EJS_softLoad,
    capture: window.EJS_screenCapture,
    externalFiles: window.EJS_externalFiles,
    dontExtractRom: window.EJS_dontExtractRom,
    dontExtractBIOS: window.EJS_dontExtractBIOS,
    disableLocalStorage: window.EJS_disableLocalStorage,
    forceLegacyCores: window.EJS_forceLegacyCores,
    noAutoFocus: window.EJS_noAutoFocus,
    videoRotation: window.EJS_videoRotation,
    hideSettings: window.EJS_hideSettings,
    browserMode: window.EJS_browserMode,
    additionalShaders: window.EJS_shaders,
    fixedSaveInterval: window.EJS_fixedSaveInterval,
    disableAutoUnload: window.EJS_disableAutoUnload,
    disableBatchBootup: window.EJS_disableBatchBootup,
    askBeforeExit: window.EJS_askBeforeExit,
    retroarchOpts: window.EJS_retroarchOpts,
    coreOpts: window.EJS_coreOpts
}; }

async function prepareLanguage() {
    try {
        const systemLang = Intl.DateTimeFormat().resolvedOptions().locale;
        config.language = window.EJS_language || systemLang;
        
        if (config.language && window.EJS_disableAutoLang !== false) {
            return await loadLanguage(config);
        }
    } catch (e) {
        console.warn("Language detection failed:", e.message);
        delete config.language;
        delete config.langJson;
    }
}

// EJS_coiServiceWorker: URL of coi-sw.js (or true = "coi-sw.js" next to the page) to isolate the page without
// server headers; false removes a previously installed one. Returns true when the page is about to reload.
async function setupCoiServiceWorker() {
    const opt = window.EJS_coiServiceWorker;
    const flagKey = "EmulatorStream-coi-reload";
    if (opt === undefined || opt === null || !("serviceWorker" in navigator)) return false;
    if (opt === false) {
        try {
            for (const reg of await navigator.serviceWorker.getRegistrations()) {
                const sw = reg.active || reg.waiting || reg.installing;
                if (sw && /\/coi-sw\.js(\?|$)/.test(sw.scriptURL)) await reg.unregister();
            }
        } catch(e) {}
        return false;
    }
    if (window.crossOriginIsolated) {
        sessionStorage.removeItem(flagKey);
        return false;
    }
    if (!window.isSecureContext) {
        console.warn("[EmulatorStream] EJS_coiServiceWorker needs HTTPS (or localhost); threads stay off.");
        return false;
    }
    if (sessionStorage.getItem(flagKey)) {
        // Already reloaded once and still not isolated: carry on without threads
        sessionStorage.removeItem(flagKey);
        console.warn("[EmulatorStream] The COI service worker did not isolate this page (check its scope); threads stay off.");
        return false;
    }
    try {
        const url = new URL(opt === true ? "coi-sw.js" : String(opt), document.baseURI);
        const reg = await navigator.serviceWorker.register(url.href, { scope: new URL("./", location.href).pathname });
        const sw = reg.active || reg.waiting || reg.installing;
        if (sw && sw.state !== "activated") {
            await new Promise((resolve) => sw.addEventListener("statechange", () => { if (sw.state === "activated" || sw.state === "redundant") resolve(); }));
        }
        sessionStorage.setItem(flagKey, "1");
        if (debug) console.log("[EmulatorStream] COI service worker active, reloading once");
        location.reload();
        return true;
    } catch(e) {
        console.warn("[EmulatorStream] COI service worker failed to register (put coi-sw.js in the page's folder or above, " +
            "or serve it with 'Service-Worker-Allowed'); threads stay off.", e);
        return false;
    }
}

(async function() {
    if (await setupCoiServiceWorker()) return;
    let EmulatorJS;
    if (debug) {
        EmulatorJS = await loadScript("emulator.js");
        await loadStyle("emulator.css");
    } else {
        EmulatorJS = await loadScript("emulator.min.js");
        await loadStyle("emulator.min.css");
    }

    if (!EmulatorJS) {
        console.error("EmulatorJS failed to load. Check for missing files.");
        return;
    }

    // Hosts that set the globals from a component mounting alongside the loader may not be done yet
    for (let waited = 0; typeof window.EJS_player === "undefined" && waited < 10000; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (typeof window.EJS_player === "undefined") {
        console.error("EJS_player is not set: give the selector of the element the player goes in.");
        return;
    }
    config = readConfig();
    await prepareLanguage();

    if (debug) {
        console.log("Language:", config.language);
        console.log("Language JSON loaded:", !!config.langJson);
    }

    window.EJS_emulator = new EmulatorJS(EJS_player, config);
    window.EJS_adBlocked = (url, del) => window.EJS_emulator.frontend.adBlocked(url, del);

    const handlers = [
        ["ready", window.EJS_ready],
        ["start", window.EJS_onGameStart],
        ["loadState", window.EJS_onLoadState],
        ["saveState", window.EJS_onSaveState],
        ["loadSave", window.EJS_onLoadSave],
        ["saveSave", window.EJS_onSaveSave],
        ["exit", window.EJS_onExit]
    ];

    handlers.forEach(([event, callback]) => {
        if (typeof callback === "function") {
            window.EJS_emulator.on(event, callback);
        }
    });

    if (typeof window.EJS_onSaveUpdate === "function") {
        window.EJS_emulator.on("saveUpdate", window.EJS_onSaveUpdate);
        window.EJS_emulator.enableSaveUpdateEvent();
    }
})();
