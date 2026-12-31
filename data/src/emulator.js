import { EJS_Cache, EJS_CacheItem, EJS_FileItem, EJS_Download, NO_STORE_TYPES } from "./cache.js";
import { EJS_COMPRESSION, EJS_ArchiveError } from "./compression.js";
import { EJS_GameManager } from "./GameManager.js";
import { GamepadHandler } from "./gamepad.js";
import { EJS_STORAGE, EJS_DUMMYSTORAGE } from "./storage.js";
import { cyrb53 } from "./utils.js";
import { EJS_SETUP } from "./setup.js";
import { Netplay } from "./netplay.js";
import { EJS_Frontend } from "./frontend.js";
import { EJS_Stream, EJS_StreamError } from "./stream.js";
import { EJS_BlockCache, EJS_StreamFile, EJS_ConcatFile, EJS_LazyFile, EJS_SeekIndex, EJS_SeekIndex2, EJS_InflateFile, EJS_LzmaFolder, EJS_RarGroup, EJS_FolderMemberFile, EJS_SliceFile, mountStreamFile } from "./streamfs.js";
import { decodeFolderWhole } from "./archive7z.js";
import { rarListCrc, rarSegments } from "./archiverar.js";
import { decodeRar5 } from "./rar5stream.js";
import { ARCHIVE_RAR5 } from "./seekindex2.js";
import { parseAutoSwap, EJS_DiscSwapper, EJS_DiskPromptDetector } from "./discswap.js";
import { DRIVE_CORES, EJS_DriveTracker, discLabels, discFileState, parsePlaylist, PLAYLIST_RE, stepIndex, discWord, CONTROL_COUNT } from "./discmenu.js";
import * as POLICY from "./streampolicy.js";
import { EJS_StreamStatus, loadingSuffix, streamInfoLines } from "./streamstatus.js";
import { saveIdentity, stateKey, SAVE_ROOT, legacySaveNames, isSharedSaveFolder } from "./savekey.js";
import { createSaveStore, EJS_SaveSync, EJS_MemorySaveStore, readLegacySaves } from "./savestore.js";
import { EJS_StateSlots, slotId } from "./statestore.js";
import { browserAvailable, importProblem, stateFileName } from "./statebrowser.js";
import { EJS_Cheevos, HARDCORE_BLOCKS, pickAccount, hardcoreWanted, storeAccount, forgetAccount } from "./cheevos.js";
import { EJS_DiskOverlays } from "./diskoverlay.js";
import * as BIOS from "./bios.js";
import * as WADINFO from "./wadinfo.js";
import * as DOOMBOOT from "./doomboot.js";
import * as DOOMMUSIC from "./doommusic.js";
import { hleSwitch, forceBuiltin, gameRegions, regionCheck, biosSummary } from "./biospanel.js";
import { buildPatchList, pickPatch, patchSupport, matchState, patchPath, patchSourceCrc, crc32, formatOf, pickerRows, patchSummary, NONE_ID as PATCH_NONE, REASON_TEXT as PATCH_REASON } from "./patches.js";
import * as CONSTS from "./consts.js";
import { applyHostProfile, romHints, wrapPureSave, reloadForIsolation, clearIsolationReload, prepareLegacyPage } from "./hostprofile.js";
import { forwardLegacyMembers } from "./legacyapi.js";
import { parseDosLaunch, buildDosc, launchNames, describeHint } from "./doslaunch.js";
import { seekIndexSidecar, dosLaunchSidecar, fetchSidecarJson } from "./sidecar.js";
import { layoutFor, buildDefaults, migrateControls, UPSTREAM_DEFAULT, layoutVersion } from "./controllayouts.js";
import { detectPad } from "./padinfo.js";
import { UI_PREF_IDS } from "./theme.js";
import { mouseSupport } from "./mousemode.js";
import { EJS_MouseControl } from "./mouseui.js";

import "./vendor/socket.io.min.js";

// Link speed check after start: bytes a streamed file must have fetched before its speed counts, poll interval, polls
const LINK_SAMPLE_BYTES = 2 * 1024 * 1024;
const LINK_CHECK_MS = 2000;
const LINK_TRIES = 60;
// Save state thumbnails: max size, auto state: min gap between tab-hidden saves, thumbnail refresh while playing
const STATE_THUMB_W = 320;
const STATE_THUMB_H = 240;
const AUTO_STATE_MIN_MS = 20000;
const AUTO_THUMB_MS = 30000;

// Per-origin "already copied" flags (localStorage); reads false when storage is blocked
function adoptedMark(name, set) {
    try {
        if (set) localStorage.setItem(name, "1");
        return localStorage.getItem(name) === "1";
    } catch (e) {
        return false;
    }
}

class EmulatorJS {
    getCores() {
        let rv = CONSTS.cores;
        if (this.isSafari && this.isMobile) {
            rv.n64 = rv.n64.reverse();
        }
        return rv;
    }
    requiresThreads(core) {
        return CONSTS.requiresThreads.includes(core);
    }
    requiresWebGL2(core) {
        return CONSTS.requiresWebGL2.includes(core);
    }
    // True when threaded cores can run: SharedArrayBuffer present and the page is cross-origin isolated
    isCrossOriginIsolated() {
        if (typeof window.SharedArrayBuffer !== "function") return false;
        return window.crossOriginIsolated !== false;
    }
    // Threads needed by the core, or by this game on a core that only needs them for some content
    needsThreads(core) {
        if (this.requiresThreads(core)) return true;
        if (core === "puae") {
            const model = String(this.preGetSetting("puae_model_cd") || "") + " " + String(this.preGetSetting("puae_model") || "") + " " + String((this.hostRom && this.hostRom.model) || "");
            if (/CD32|CDTV/i.test(model)) return true;
            const cdImage = /\.(chd|cue|ccd|iso|nrg|mds)$/i;
            const name = String((this.stream && this.stream.boot) || this.config.gameUrl || "").split(/[?#]/)[0];
            if (/cd32|cdtv/i.test(name) || cdImage.test(name)) return true;
            // Manifest: the boot file's URL (e.g. an "amigacd32" folder) or a CD image inside the boot zip
            const boot = this.stream && this.stream.files.find((f) => f.path === this.stream.boot);
            if (!boot) return false;
            if (/cd32|cdtv/i.test(decodeURIComponent(new URL(boot.url).pathname))) return true;
            return !!(boot.zip && Array.isArray(boot.zip.entries) && boot.zip.entries.some((e) => typeof e.name === "string" && cdImage.test(e.name)));
        }
        return false;
    }
    // EJS_threads: true/false from the host, anything else = auto (threads only when the game needs them)
    chooseThreads(core) {
        const host = this.config.threads;
        if (this.needsThreads(core)) {
            // Hosts with a blanket EJS_threads=false still get threads for games that can't run without them
            if (host === false && this.hostProfile && this.hostProfile.threadsWhenNeeded && this.isCrossOriginIsolated()) return true;
            return host !== false;
        }
        if (!this.isCrossOriginIsolated()) return false;
        const opt = this.preGetSetting("ejs_threads");
        if (opt) return opt === "enabled";
        return host === true;
    }
    threadsError(core, hostOff) {
        if (hostOff) {
            console.warn(`[EmulatorStream] ${core} needs threads for this game, but the host set EJS_threads = false.`);
        } else {
            console.warn(`[EmulatorStream] ${core} needs threads for this game (SharedArrayBuffer), but this page is not cross-origin isolated. ` +
                "Serve the page over HTTPS (or localhost) with the headers 'Cross-Origin-Opener-Policy: same-origin' and " +
                "'Cross-Origin-Embedder-Policy: require-corp', or set EJS_coiServiceWorker. See docs/cross-origin-isolation.md.");
        }
        this.startGameError(["This game needs threads, which this page can't use", "Site owner: see console"]);
    }
    getCore(generic) {
        const cores = this.getCores();
        const core = this.config.system;
        if (generic) {
            for (const k in cores) {
                if (cores[k].includes(core)) {
                    return k;
                }
            }
            return core;
        }
        const gen = this.getCore(true);
        if (cores[gen] && cores[gen].includes(this.preGetSetting("retroarch_core"))) {
            return this.preGetSetting("retroarch_core");
        }
        if (cores[core]) {
            return cores[core][0];
        }
        return core;
    }
    createElement(type) {
        return document.createElement(type);
    }
    addEventListener(element, listener, callback) {
        const listeners = listener.split(" ");
        let rv = [];
        for (let i = 0; i < listeners.length; i++) {
            element.addEventListener(listeners[i], callback);
            const data = { cb: callback, elem: element, listener: listeners[i] };
            rv.push(data);
        }
        return rv;
    }
    removeEventListener(data) {
        for (let i = 0; i < data.length; i++) {
            data[i].elem.removeEventListener(data[i].listener, data[i].cb);
        }
    }
    /**
     * Downloads a file from the specified path.
     * Helper method that delegates to EJS_Download system for all URL-based downloads.
     * Handles direct data objects (ArrayBuffer, Uint8Array, Blob) and constructs proper paths.
     * @param {*} path The path to the file to download.
     * @param {*} type The expected type of the file.
     * @param {*} progress A callback function for progress updates.
     * @param {*} notWithPath Whether to exclude the base path.
     * @param {*} opts Additional options for the download.
     * @param {boolean} forceExtract Whether to force extraction of compressed files regardless of extension (default is false).
     * @param {boolean} dontCache If true, the downloaded file will not be cached (default is false).
     * @param {boolean} dontExtract If true, the downloaded file will not be extracted, but will still be cached (default is false, overridden by forceExtract).
     * @returns A promise that resolves with the downloaded file data.
     */
    downloadFile(path, type, progress, notWithPath, opts, forceExtract = false, dontCache = false, dontExtract = false) {
        if (this.debug) console.log("[EJS " + type + "] Downloading " + path);
        return new Promise(async (resolve) => {
            // Handle direct data objects (ArrayBuffer, Uint8Array, Blob)
            const data = this.toData(path);
            if (data) {
                data.then((game) => {
                    if (opts.method === "HEAD") {
                        resolve({ headers: {} });
                    } else {
                        resolve({ headers: {}, data: game });
                    }
                });
                return;
            }

            // Construct the full path/URL
            const basePath = notWithPath ? "" : this.config.dataPath;
            let fullPath = basePath + path;
            if (!notWithPath && this.config.filePaths && typeof this.config.filePaths[path.split("/").pop()] === "string") {
                fullPath = this.config.filePaths[path.split("/").pop()];
            }

            const attempt = async (targetUrl) => {
                try {
                    const onProgress = progress instanceof Function ? (status, percentage, loaded, total) => {
                        if (status === "downloading" || status === "decompressing") {
                            let progressText = "";
                            if (total || percentage) {
                                progressText = " " + Math.floor(percentage).toString() + "%";
                            } else if (loaded) {
                                progressText = " " + (loaded / 1048576).toFixed(2) + "MB";
                            }
                            progress(progressText, status);
                        }
                    } : null;

                    const onComplete = (success, result) => {
                        if (!success) {
                            console.error("Download failed in onComplete:", result);
                        }
                    };

                    const responseType = opts.responseType || "arraybuffer";
                    const method = opts.method || "GET";
                    const headers = {};
                    const timeout = 30000;

                    const cacheItem = await this.downloader.downloadFile(
                        targetUrl,
                        type,
                        method,
                        headers,
                        null,
                        onProgress,
                        onComplete,
                        timeout,
                        responseType,
                        forceExtract,
                        dontCache,
                        dontExtract
                    );

                    if (!cacheItem) {
                        return { headers: {} };
                    }

                    if (cacheItem.files && cacheItem.files.length > 0) {
                        return {
                            data: cacheItem,
                            headers: {
                                "content-length": cacheItem.files.reduce((sum, f) => sum + (f.bytes.byteLength || 0), 0)
                            }
                        };
                    }

                    console.error("Invalid cache item returned:", cacheItem);
                    return -1;
                } catch(error) {
                    console.error("Download error:", error);
                    if (error && error.name === "EJS_ArchiveError") this.archiveError = error.message;
                    return -1;
                }
            };

            let result = await attempt(fullPath);

            const typeConfig = Object.values(this.downloadType).find((t) => t.name === type);
            if (result === -1 && !notWithPath && typeConfig && typeConfig.cdnFallback && this.cdnFallback) {
                console.log("[EJS " + type + "] " + path + " not found locally, attempting to fetch from the emulatorjs cdn.");
                console.error("**THIS METHOD IS A FAILSAFE, AND NOT OFFICIALLY SUPPORTED. USE AT YOUR OWN RISK**");
                const version = this.ejs_version.endsWith("-beta") ? "nightly" : this.ejs_version;
                result = await attempt(`https://cdn.emulatorjs.org/${version}/data/${path}`);
                if (result !== -1) {
                    console.warn("File was not found locally, but was found on the emulatorjs cdn.\nIt is recommended to download the stable release from here: https://cdn.emulatorjs.org/releases/");
                }
            }

            resolve(result);
        });
    }
    toData(data, rv) {
        if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array) && !(data instanceof Blob)) return null;
        if (rv) return true;
        return new Promise(async (resolve) => {
            if (data instanceof ArrayBuffer) {
                resolve(new Uint8Array(data));
            } else if (data instanceof Uint8Array) {
                resolve(data);
            } else if (data instanceof Blob) {
                resolve(new Uint8Array(await data.arrayBuffer()));
            }
            resolve();
        })
    }
    checkForUpdates() {
        if (this.ejs_version.endsWith("-beta")) {
            console.warn("Using EmulatorJS beta. Not checking for updates. This instance may be out of date. Using stable is highly recommended unless you build and ship your own cores.");
            return;
        }
        fetch("https://cdn.emulatorjs.org/stable/data/version.json").then(response => {
            if (response.ok) {
                response.text().then(body => {
                    let version = JSON.parse(body);
                    if (this.versionAsInt(this.ejs_version) < this.versionAsInt(version.version)) {
                        console.log(`Using EmulatorJS version ${this.ejs_version} but the newest version is ${version.current_version}\nopen https://github.com/EmulatorJS/EmulatorJS to update`);
                    }
                })
            }
        })
    }
    versionAsInt(ver) {
        if (ver.endsWith("-beta")) {
            return 99999999;
        }
        if (ver.endsWith("-pre")) {
            ver = ver.substring(0, ver.length - 4);
        }
        let rv = ver.split(".");
        if (rv[rv.length - 1].length === 1) {
            rv[rv.length - 1] = "0" + rv[rv.length - 1];
        }
        return parseInt(rv.join(""));
    }
    constructor(element, config) {
        this.ejs_version = CONSTS.version;
        this.es_name = CONSTS.streamName;
        this.es_version = CONSTS.streamVersion;
        this.es_home = CONSTS.streamHome;
        this.extensions = [];
        this.allSettings = {};
        this.initControlVars();
        this.debug = config.debug;
        // EmulatorStream.js: no calls to the upstream CDN unless the host opts in (privacy + version pinning).
        this.cdnFallback = config.cdnFallback === true;
        if (config.upstreamUpdateCheck === true && (this.debug || (window.location && ["localhost", "127.0.0.1"].includes(location.hostname)))) {
            this.checkForUpdates();
        }
        this.netplayEnabled = true;
        this.config = config;
        this.hostProfile = applyHostProfile(this.config);
        if (this.debug && this.hostProfile) console.log("[EmulatorStream] host profile:", this.hostProfile.name);
        // Placeholder until the manifest names the boot file
        if (this.config.gameManifest && !this.config.gameUrl) this.config.gameUrl = "game";

        this.setup = new EJS_SETUP(this);
        this.setup.checkDeprecatedSettings();
        this.setup.cacheDefaults();
        this.setup.browserMode();
        this.setup.shaders();
        
        this.config.buttonOpts = this.buildButtonOptions(this.config.buttonOpts);
        this.config.settingsLanguage = window.EJS_settingsLanguage || false;

        this.isFastForward = false;
        this.isSlowMotion = false;
        this.failedToStart = false;
        this.rewindEnabled = this.preGetSetting("rewindEnabled") === "enabled";
        this.touch = false;
        this.cheats = [];
        this.started = false;
        this.volume = (typeof this.config.volume === "number") ? this.config.volume : 0.5;
        this.applyControlLayout();
        this.defaultAutoFireInterval = 100;
        this.autofireIntervals = {};
        this.muted = false;
        this.paused = true;
        this.frontend = new EJS_Frontend(this, element);
        forwardLegacyMembers(this, () => this.frontend);
        if (this.hostProfile && this.hostProfile.legacyPage) prepareLegacyPage(this);
        this.frontend.applyTheme();
        this.config.alignStartButton = (typeof this.config.alignStartButton === "string") ? this.config.alignStartButton : "bottom";
        this.config.backgroundColor = (typeof this.config.backgroundColor === "string") ? this.config.backgroundColor : "rgb(51, 51, 51)";
        if (this.config.adUrl) {
            this.config.adSize = (Array.isArray(this.config.adSize)) ? this.config.adSize : ["300px", "250px"];
            this.frontend.setupAds(this.config.adUrl, this.config.adSize[0], this.config.adSize[1]);
        }
        this.isMobile = (() => {
            // browserMode can be either a 1 (force mobile), 2 (force desktop) or undefined (auto detect)
            switch (this.config.browserMode) {
                case 1:
                    return true;
                case 2:
                    return false;
            }

            let check = false;
            (function (a) { if (/(android|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|iris|kindle|lge |maemo|midp|mmp|mobile.+firefox|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows ce|xda|xiino|android|ipad|playbook|silk/i.test(a) || /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s\-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|\-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw\-(n|u)|c55\/|capi|ccwa|cdm\-|cell|chtm|cldc|cmd\-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc\-s|devi|dica|dmob|do(c|p)o|ds(12|\-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(\-|_)|g1 u|g560|gene|gf\-5|g\-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd\-(m|p|t)|hei\-|hi(pt|ta)|hp( i|ip)|hs\-c|ht(c(\-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i\-(20|go|ma)|i230|iac( |\-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc\-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|\-[a-w])|libw|lynx|m1\-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m\-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(\-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)\-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|\-([1-8]|c))|phil|pire|pl(ay|uc)|pn\-2|po(ck|rt|se)|prox|psio|pt\-g|qa\-a|qc(07|12|21|32|60|\-[2-7]|i\-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h\-|oo|p\-)|sdk\/|se(c(\-|0|1)|47|mc|nd|ri)|sgh\-|shar|sie(\-|m)|sk\-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h\-|v\-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl\-|tdg\-|tel(i|m)|tim\-|t\-mo|to(pl|sh)|ts(70|m\-|m3|m5)|tx\-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|\-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(\-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas\-|your|zeto|zte\-/i.test(a.substr(0, 4))) check = true; })(navigator.userAgent || navigator.vendor || window.opera);
            return check;
        })();
        this.hasTouchScreen = (function() {
            if (window.PointerEvent && ("maxTouchPoints" in navigator)) {
                if (navigator.maxTouchPoints > 0) {
                    return true;
                }
            } else {
                if (window.matchMedia && window.matchMedia("(any-pointer:coarse)").matches) {
                    return true;
                } else if (window.TouchEvent || ("ontouchstart" in window)) {
                    return true;
                }
            }
            return false;
        })();
        this.videoRotation = ([0, 1, 2, 3].includes(this.config.videoRotation)) ? this.config.videoRotation : this.preGetSetting("videoRotation") || 0;
        this.videoRotationChanged = false;
        this.capture = this.capture || {};
        this.capture.photo = this.capture.photo || {};
        this.capture.photo.source = ["canvas", "retroarch"].includes(this.capture.photo.source) ? this.capture.photo.source : "canvas";
        this.capture.photo.format = (typeof this.capture.photo.format === "string") ? this.capture.photo.format : "png";
        this.capture.photo.upscale = (typeof this.capture.photo.upscale === "number") ? this.capture.photo.upscale : 1;
        this.capture.video = this.capture.video || {};
        this.capture.video.format = (typeof this.capture.video.format === "string") ? this.capture.video.format : "detect";
        this.capture.video.upscale = (typeof this.capture.video.upscale === "number") ? this.capture.video.upscale : 1;
        this.capture.video.fps = (typeof this.capture.video.fps === "number") ? this.capture.video.fps : 30;
        this.capture.video.videoBitrate = (typeof this.capture.video.videoBitrate === "number") ? this.capture.video.videoBitrate : 2.5 * 1024 * 1024;
        this.capture.video.audioBitrate = (typeof this.capture.video.audioBitrate === "number") ? this.capture.video.audioBitrate : 192 * 1024;
        this.bindListeners();
        if (this.netplayEnabled) {
            this.netplay = new Netplay(this);
        }

        if (this.isMobile || this.hasTouchScreen) {
            this.frontend.setTouchActive();
        }

        this.fullscreen = false;
        this.enableMouseLock = false;
        this.supportsWebgl2 = !!document.createElement("canvas").getContext("webgl2") && (this.config.forceLegacyCores !== true);
        this.webgl2Enabled = (() => {
            let setting = this.preGetSetting("webgl2Enabled");
            if (setting === "disabled" || !this.supportsWebgl2) {
                return false;
            } else if (setting === "enabled") {
                return true;
            }
            return null;
        })();
        this.isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

        this.storage = {}
    
        if (this.config.disableDatabases === true) {
            this.config.cacheConfig.enabled = false;
        }
        
        // Populate downloadTypes
        this.downloadType = {
            "rom": { "name": "ROM", "dontCache": true, "dontExtractIfCore": ["arcade", "fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2", "same_cdi", "mame", "mame2003_plus", "mame2003", "dosbox_pure"] },
            "core": { "name": "Core", "dontCache": false, "cdnFallback": true },
            "bios": { "name": "BIOS", "dontCache": true, "dontExtractIfCore": ["arcade", "fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2", "same_cdi", "mame", "mame2003_plus", "mame2003"] },
            "parent": { "name": "Parent", "dontCache": true },
            "patch": { "name": "Patch", "dontCache": true },
            "reports": { "name": "Reports", "dontCache": true },
            "states": { "name": "States", "dontCache": true },
            "support": { "name": "Support", "dontCache": true },
            "unknown": { "name": "Unknown", "dontCache": true }
        }

        // Initialize storage cache
        this.storageCache = new EJS_Cache(
            this.config.cacheConfig.enabled,
            "EmulatorJS-Cache",
            this.config.cacheConfig.cacheMaxSizeMB,
            this.config.cacheConfig.cacheMaxAgeMins || 7200,
            this.debug
        );

        // Initialize downloader with cache
        this.downloader = new EJS_Download(this.storageCache, this);
        
        // This is not cache. This is save data
        this.storage.states = new EJS_STORAGE("EmulatorJS-states", "states");

        this.frontend.setBackground();

        if (Array.isArray(this.config.cheats)) {
            for (let i = 0; i < this.config.cheats.length; i++) {
                const cheat = this.config.cheats[i];
                if (Array.isArray(cheat) && cheat[0] && cheat[1]) {
                    this.cheats.push({
                        desc: cheat[0],
                        checked: false,
                        code: cheat[1],
                        is_permanent: true
                    })
                }
            }
        }

        this.frontend.createStartButton();
        this.frontend.handleResize();

        if (this.config.fixedSaveInterval) {
            this.startSaveInterval(this.config.fixedSaveInterval);
        }
    }

    togglePlaying(dontUpdate) {
        this.paused = !this.paused;
        if (!dontUpdate) {
            this.frontend.updatePlayPauseButtons(this.paused);
        }
        this.gameManager.toggleMainLoop(this.paused ? 0 : 1);

        //I now realize its not easy to pause it while the cursor is locked, just in case I guess
        if (this.enableMouseLock) {
            this.frontend.exitPointerLock();
        }
    }
    play(dontUpdate) {
        if (this.paused) this.togglePlaying(dontUpdate);
    }
    pause(dontUpdate) {
        if (!this.paused) this.togglePlaying(dontUpdate);
    }
    setVolume(volume) {
        this.saveSettings();
        this.muted = (volume === 0);
        this.frontend.updateVolumeSliderState(volume);

        const skipLocalAudio = this.isNetplay && this.netplay && this.netplay.setVolume(volume);

        if (!skipLocalAudio && this.Module.AL && this.Module.AL.currentCtx && this.Module.AL.currentCtx.sources) {
            this.Module.AL.currentCtx.sources.forEach(e => {
                e.gain.gain.value = volume;
            })
        }
    }
    toggleFullscreen(fullscreen) {
        if (fullscreen) {
            this.frontend.requestFullscreen();
            if (this.isMobile) {
                try {
                    screen.orientation.lock(this.getCore(true) === "nds" ? "portrait" : "landscape").catch(e => {});
                } catch(e) {}
            }
        } else {
            this.frontend.exitFullscreen();
            if (this.isMobile) {
                try {
                    screen.orientation.unlock();
                } catch(e) {}
            }
        }
    }
    startSaveInterval(period) {
        if (this.saveSaveInterval) {
            clearInterval(this.saveSaveInterval);
            this.saveSaveInterval = null;
        }
        // Disabled
        if (period === 0 || isNaN(period)) return;
        if (this.started) this.gameManager.saveSaveFiles();
        if (this.debug) console.log("Saving every", period, "miliseconds");
        this.saveSaveInterval = setInterval(() => {
            if (this.started) this.gameManager.saveSaveFiles();
        }, period);
    }

    on(event, func) {
        if (!this.functions) this.functions = {};
        if (!Array.isArray(this.functions[event])) this.functions[event] = [];
        this.functions[event].push(func);
    }
    callEvent(event, data) {
        if (!this.functions) this.functions = {};
        if (!Array.isArray(this.functions[event])) return 0;
        this.functions[event].forEach(e => e(data));
        return this.functions[event].length;
    }
    checkCoreCompatibility(version) {
        if (this.versionAsInt(version.minimumEJSVersion) > this.versionAsInt(this.ejs_version)) {
            this.startGameError("Outdated EmulatorJS version");
            throw new Error("Core requires minimum EmulatorJS version of " + version.minimumEJSVersion);
        }
    }
    startGameError(message, suffix) {
        console.log(message);
        this.frontend.showError(message, suffix);
        this.loadSettings();
        this.frontend.failedToStart();
        this.failedToStart = true;
    }
    /**
     * Manifest mode: load EJS_gameManifest before the core, since it can pick the system/core
     */
    async openStreamManifest() {
        this.frontend.setLoadingText("Download Game List");
        try {
            this.stream = await EJS_Stream.open(this.config.gameManifest, this.config.streamAuth, this.debug);
        } catch (e) {
            console.error("[EJS STREAM]", e);
            this.startGameError(e.name === "EJS_StreamError" ? e.message : "Network Error");
            return false;
        }
        const s = this.stream;
        await this.readManifestArchiveIndex();
        const cores = this.getCores();
        // A specific core set by the host wins; otherwise manifest core, then manifest system
        const hostCore = (typeof this.config.system === "string" && this.config.system && !cores[this.config.system]) ? this.config.system : null;
        if (!hostCore) {
            if (s.core) this.config.system = s.core;
            else if (s.system) this.config.system = s.system;
        }
        if (typeof this.config.gameName !== "string" && s.title) this.config.gameName = s.title;
        this.config.gameUrl = s.bootUrl();
        if (this.debug) console.log("[EJS STREAM] Manifest loaded:", s.files.length, "files, boot", s.boot, "system", this.config.system);
        return true;
    }
    // A manifest boot archive listed without a member index: read its directory by Range (zip, 7z, RAR5, split too)
    async readManifestArchiveIndex() {
        const s = this.stream;
        const f = s.files.find((x) => x.path === s.boot);
        if (!f || f.zip || !f.stream || !POLICY.isMemberArchive(f.path)) return;
        try {
            const zip = await s.readArchiveIndex(f);
            if (zip && (zip.kind === "zip" || POLICY.zipIndexUsable(zip))) f.zip = zip;
            if (this.debug) console.log("[EJS STREAM] " + f.path + (f.zip ? ": " + zip.kind + " directory read by Range, " + zip.entries.length + " members" : ": no usable member directory"));
        } catch (e) {
            if (this.debug) console.log("[EJS STREAM] Can't read the directory of " + f.path + ":", e);
        }
    }
    /**
     * No manifest: stream the game URL when the server answers Range and either the core mounts zips itself, the
     * URL is a zip of a disc game or a multi-file set (its directory read by Range, members mounted as in
     * zipMembersMode), or EJS_streamGameUrl is true. Otherwise the game is loaded whole as before.
     */
    async openUrlStream() {
        const url = this.config.gameUrl;
        const label = typeof url === "string" ? url : "(game)";
        let zipUrl = false, discUrl = false, archive = false;
        if (typeof url === "string" && !/^(blob|data):/i.test(url)) {
            try {
                const path = new URL(url, document.baseURI).pathname;
                zipUrl = POLICY.isMemberArchive(path);
                discUrl = POLICY.isDiscUrlPath(path);
                archive = POLICY.isArchive(path);
            } catch (e) {
                this.noteStream(label, "whole", "game URL can't be parsed");
                return true;
            }
        }
        const dontExtract = this.romDontExtract();
        const cfg = this.streamConfig();
        const plan = POLICY.urlPlan({ core: this.getCore(), dontExtract, url, zipUrl, discUrl, streamGameUrl: cfg.streamGameUrl, zipMembers: cfg.zipMembers, mode: cfg.streamMode });
        if (!plan.probe) {
            this.noteStream(label, "whole", plan.reason);
            return true;
        }
        this.frontend.setLoadingText("Connecting to server");
        const extract = archive && !dontExtract;
        // Loaded whole after all: stop before the download when it can't fit in memory
        const fits = (r, reason) => {
            const msg = POLICY.urlWholeCheck(r, extract, this.streamBudget(), cfg.streamMode);
            this.noteStream(label, msg ? "error" : "whole", msg ? "too big to load into memory (" + this.streamBudget().reason + ")" : reason);
            if (msg) this.startGameError(msg);
            return !msg;
        };
        try {
            const result = {};
            const s = await EJS_Stream.fromUrl(url, this.config.streamAuth, this.debug, { zipIndex: plan.zipIndex, result });
            if (plan.sizeOnly) return fits(s ? { status: 206, size: s.files[0].size } : result.probe, plan.reason);
            if (!s && result.archive) return fits(result.probe, result.archive.kind + " with compressed members (" + [...new Set(result.archive.entries.map((e) => e.method))].filter((m) => m !== 0).join(", ") + "), loaded whole");
            if (!s) return fits(result.probe, "server has no Range, the file is small (< " + (POLICY.WHOLE_FILE_LIMIT / 1048576) + " MiB) or its zip directory can't be read");
            if (plan.zipIndex && cfg.streamGameUrl !== true && !s.files[0].parts && !this.zipWorthMembers(s.files[0].zip)) {
                if (this.debug) console.log("[EJS STREAM] " + s.boot + " holds one cartridge image; loading it whole");
                return fits({ status: 206, size: s.files[0].size }, "zip holds one cartridge image");
            }
            // Big compressed 7z folders / RAR5 groups stream only through a seek index; without one the whole-archive unpacker is faster
            if (POLICY.archiveBigStreams(s.files[0].zip)) {
                const where = this.seekIndexLocation();
                let added = false;
                if (where !== null) {
                    try {
                        // Wait for Server Index: show the server's build progress instead of loading the archive whole
                        const wait = this.streamSettings().indexWait;
                        added = await s.addSeekIndex(s.boot, wait ? this.indexProgress() : null, { wait, url: where });
                    } catch (e) {
                        if (this.debug) console.log("[EJS STREAM] No seek index:", e);
                    }
                }
                // A split archive can't go to the whole-archive unpacker (one URL): its big members are unpacked in the page
                if (!added && !s.files[0].parts) return fits({ status: 206, size: s.files[0].size }, s.files[0].zip.kind + " with big compressed members and no seek index, loaded whole");
            }
            this.stream = s;
        } catch (e) {
            if (this.debug) console.log("[EJS STREAM] Not streaming the game URL:", e);
            this.noteStream(label, "whole", "probe failed: " + (e && e.message || e));
        }
        return true;
    }
    zipWorthMembers(zip) {
        return POLICY.zipWorthMembers(zip);
    }
    romDontExtract() {
        return POLICY.dontExtract(this.getCore(), this.downloadType.rom.dontExtractIfCore, this.config);
    }
    // One line per game file: how it is loaded and why (see streamDecisions())
    noteStream(path, mode, reason, extra) {
        if (!this.streamDecisionLog) this.streamDecisionLog = [];
        const prev = this.streamDecisionLog.find((d) => d.path === path);
        const d = Object.assign({ path, mode, reason }, extra || {});
        if (prev) Object.assign(prev, d);
        else this.streamDecisionLog.push(d);
        return d;
    }
    // Copy of every load decision so far: [{ path, mode, reason, fallback? }]
    streamDecisions() {
        return (this.streamDecisionLog || []).map((d) => Object.assign({}, d));
    }
    // Waits for the server's seek index of a streamed boot zip, showing "Preparing game for first play" while it's built
    async addSeekIndex() {
        const s = this.stream;
        if (!s || !/\.zip$/i.test(s.boot) || this.streamConfig().streamMode === "whole") return;
        const where = this.seekIndexLocation();
        if (where === null) {
            this.noteStream(s.boot + ".esidx", "skip", "host has no seek index for this game");
            return;
        }
        if (!POLICY.coreMountsZip(this.getCore())) {
            // Zip members mode: one lookup without waiting; a server that starts building has it ready next time
            const f = s.files.find((x) => x.path === s.boot);
            if (!f || !this.zipMembersMode(f, !this.romDontExtract()) || !POLICY.needsSeekIndex(f.zip)) return;
            try {
                const wait = this.streamSettings().indexWait;
                const added = await s.addSeekIndex(s.boot, wait ? this.indexProgress() : null, { wait, url: where });
                if (!added && this.debug) console.log("[EJS STREAM] No seek index yet for " + s.boot + "; big members load whole this time");
            } catch (e) {
                if (this.debug) console.log("[EJS STREAM] No seek index:", e);
            }
            return;
        }
        try {
            await s.addSeekIndex(s.boot, this.indexProgress(), { url: where });
        } catch (e) {
            if (this.debug) console.log("[EJS STREAM] No seek index:", e);
        }
    }
    // Loading text while the server builds a seek index: "Preparing game for first play NN% (about N min)"
    indexProgress() {
        return (p) => {
            let suffix = "";
            if (p.queued > 0) suffix = " (" + this.frontend.localization("waiting for") + " " + p.queued + ")";
            else if (p.total > 0) suffix = " " + Math.floor(p.done / p.total * 100) + "%" + (p.etaSeconds > 0 ? " (" + this.frontend.localization("about") + " " + this.formatSeconds(p.etaSeconds) + ")" : "");
            this.frontend.setLoadingText("Preparing game for first play", suffix);
        };
    }
    /**
     * Where to ask for the boot zip's seek index: undefined = <zip URL>.esidx (protocol §2.5.2), a URL from the host
     * profile or EJS_seekIndexBase, or null = don't ask. A host manifest keeps the standard lookup.
     */
    seekIndexLocation() {
        if (this.config.gameManifest) return undefined;
        const p = this.hostProfile;
        if (p && p.seekIndexUrl) return p.seekIndexUrl(this.config, this.hostRom) || null;
        return seekIndexSidecar(this.config);
    }
    formatSeconds(s) {
        return s < 90 ? Math.ceil(s) + " s" : Math.ceil(s / 60) + " min";
    }
    // Host rom record (host profile romInfo): machine hint, core option defaults, RetroAchievements hash
    loadHostRom() {
        this.hostRom = null;
        return this.hostProfile.romInfo(this.config).then((rom) => {
            const h = romHints(rom, this.config);
            this.hostRom = { ...(rom || {}), model: h.model };
            if (Object.keys(h.options).length) {
                const opts = this.config.defaultOptions || {};
                for (const [k, v] of Object.entries(h.options)) if (opts[k] === undefined) opts[k] = v;
                this.config.defaultOptions = opts;
            }
            if (h.raHash) this.config.raHash = h.raHash;
            if (this.debug) console.log("[EmulatorStream] host rom:", JSON.stringify(this.hostRom));
        }).catch((e) => {
            console.warn("[EmulatorStream] Could not read the host's rom record:", e.message);
        });
    }
    downloadGameCore() {
        if (this.hostProfile && this.hostProfile.romInfo && this.hostRom === undefined) {
            this.loadHostRom().then(() => this.downloadGameCore());
            return;
        }
        if (this.config.gameManifest && !this.stream) {
            this.openStreamManifest().then((ok) => { if (ok) this.addSeekIndex().then(() => this.downloadGameCore()); });
            return;
        }
        if (!this.config.gameManifest && !this.urlStreamChecked) {
            this.urlStreamChecked = true;
            this.openUrlStream().then((ok) => { if (ok) this.addSeekIndex().then(() => this.downloadGameCore()); });
            return;
        }
        // The manifest or host may have picked the system since the menus were built
        if (this.applyControlLayout()) this.frontend.rebuildControlMenu();
        this.frontend.setLoadingText("Download Game Core");
        const coreName = this.getCore();
        if (this.isCrossOriginIsolated()) {
            clearIsolationReload();
        } else if (this.needsThreads(coreName) && this.hostProfile && this.hostProfile.reloadForIsolation && reloadForIsolation()) {
            this.frontend.setLoadingText("Reloading for threads…");
            return;
        }
        let threads = this.chooseThreads(coreName);
        if (this.needsThreads(coreName) && !threads) {
            this.threadsError(coreName, true);
            return;
        }
        if (threads && !this.isCrossOriginIsolated()) {
            if (this.needsThreads(coreName)) {
                this.threadsError(coreName, false);
                return;
            }
            console.warn("[EmulatorStream] EJS_threads is true, but this page is not cross-origin isolated, so the single-thread core is used. See docs/cross-origin-isolation.md.");
            threads = false;
        }
        if (this.debug) console.log("[EmulatorStream] threads:", threads, "isolated:", this.isCrossOriginIsolated(), "needed:", this.needsThreads(coreName));
        this.threadsInUse = threads;
        if (!this.supportsWebgl2 && this.requiresWebGL2(coreName)) {
            this.startGameError("Outdated graphics driver");
            return;
        }
        const gotCore = (data) => {
            this.defaultCoreOpts = {};
            
            let decompressedData = {};
            
            // Check if data is already a cache item with extracted files
            if (data && data.files && Array.isArray(data.files)) {
                console.log("[EJS Core] Data is already decompressed cache item");
                // Convert cache item files array to object keyed by filename
                for (const file of data.files) {
                    decompressedData[file.filename] = file.bytes;
                }
                this.processCore(decompressedData);
            } else {
                // Data is still compressed, need to decompress
                console.log("[EJS Core] Data needs decompression");
                if (!this.compression) {
                    this.compression = new EJS_COMPRESSION(this);
                }
                
                this.frontend.setLoadingText("Decompress Game Core");
                
                this.compression.decompress(new Uint8Array(data), (m, appendMsg) => {
                    this.frontend.setLoadingText(appendMsg ? "Decompress Game Core" : null, m);
                }, null).then(async (decompressedData) => {
                    this.processCore(decompressedData);
                });
            }
        }
        
        this.processCore = (decompressedData) => {
            if (this.debug) console.log("[EJS Core] Decompressed files:", Object.keys(decompressedData));
            let js, thread, wasm;
            this.coreSystemFiles = [];
            for (let k in decompressedData) {
                // Files in folders (e.g. blueMSX Machines/ + Databases/) go into the system directory
                if (k.includes("/")) {
                    if (!k.endsWith("/") && decompressedData[k]) this.coreSystemFiles.push({ path: k.replace(/^\.?\//, ""), bytes: decompressedData[k] });
                    continue;
                }
                if (k.endsWith(".wasm")) {
                    wasm = decompressedData[k];
                } else if (k.endsWith(".worker.js")) {
                    thread = decompressedData[k];
                } else if (k.endsWith(".js")) {
                    js = decompressedData[k];
                } else if (k === "build.json") {
                    this.checkCoreCompatibility(JSON.parse(new TextDecoder().decode(decompressedData[k])));
                } else if (k === "core.json") {
                    let core = JSON.parse(new TextDecoder().decode(decompressedData[k]));
                    this.extensions = core.extensions;
                    this.coreName = core.name;
                    this.repository = core.repo;
                    this.defaultCoreOpts = core.options;
                    if (this.config.coreOpts && typeof this.config.coreOpts === "object" && this.defaultCoreOpts) {
                        this.defaultCoreOpts.settings = Object.assign({}, this.defaultCoreOpts.settings, this.config.coreOpts);
                    }
                    this.enableMouseLock = core.options.supportsMouse || !!mouseSupport(core.name);
                    const customRetroarchOpts = this.config.retroarchOpts || (typeof window !== "undefined" && window.EJS_retroarchOpts) || [];
                    let extraOpts = [];
                    if (Array.isArray(customRetroarchOpts)) {
                        extraOpts = customRetroarchOpts;
                    } else if (customRetroarchOpts && typeof customRetroarchOpts === "object") {
                        extraOpts = Object.keys(customRetroarchOpts).map((key) => ({
                            name: key,
                            value: customRetroarchOpts[key],
                            isString: typeof customRetroarchOpts[key] === "string"
                        }));
                    }
                    this.retroarchOpts = (core.retroarchOpts || []).concat(extraOpts);
                    this.saveFileExt = core.save;
                } else if (k === "license.txt") {
                    this.license = new TextDecoder().decode(decompressedData[k]);
                }
            }

            if (this.saveFileExt === false) {
                this.frontend.hideSaveFileButtons();
            }

            if (this.debug) console.log("[EJS Core] Core decompression complete");
            if (this.debug) console.log("[EJS Core] js size:", js?.byteLength, "wasm size:", wasm?.byteLength, "thread size:", thread?.byteLength);

            this.initGameCore(js, wasm, thread);
        }

        const report = "cores/reports/" + this.getCore() + ".json";
        // Add cache-busting parameter periodically to ensure we get updated build versions
        // This ensures that when cores are updated, we'll eventually get the new buildStart value
        const cacheBustInterval = 1000 * 60 * 60; // 1 hour
        const cacheBustParam = Math.floor(Date.now() / cacheBustInterval);
        const reportUrl = `${report}?v=${cacheBustParam}`;

        this.downloadFile(reportUrl, this.downloadType.reports.name, null, false, { responseType: "text", method: "GET" }, false, this.downloadType.reports.dontCache).then(async rep => {
            const decodeReport = (value) => {
                if (!value || value === -1) return {};
                if (typeof value === "string") value = { data: value };
                const payload = value.data;
                if (typeof payload === "string") {
                    try { return JSON.parse(payload); } catch (e) { return {}; }
                }
                const file = payload && Array.isArray(payload.files) ? payload.files[0] : null;
                if (file && file.bytes) {
                    try {
                        return JSON.parse(new TextDecoder().decode(file.bytes));
                    } catch (e) {
                        return {};
                    }
                }
                return payload && typeof payload === "object" ? payload : {};
            };
            rep = decodeReport(rep);
            if (!rep.buildStart) {
                console.warn("Could not fetch core report JSON at " + reportUrl + "! Core caching will be disabled!");
                rep.buildStart = Math.random() * 100;
            }
            if (this.webgl2Enabled === null) {
                this.webgl2Enabled = rep.options ? rep.options.defaultWebGL2 : false;
            }
            if (this.requiresWebGL2(this.getCore())) {
                this.webgl2Enabled = true;
            }
            let legacy = (this.supportsWebgl2 && this.webgl2Enabled ? "" : "-legacy");
            let filename = this.getCore() + (threads ? "-thread" : "") + legacy + "-wasm.data";

            // Download the core
            console.log("[EJS Core] Downloading core:", filename);
            const corePath = "cores/" + filename + "?v=" + encodeURIComponent(rep.buildStart);
            const res = await this.downloadFile(corePath, this.downloadType.core.name, (progress, status) => {
                this.frontend.setLoadingText(status === "decompressing" ? "Decompress Game Core" : "Download Game Core", progress);
            }, false, { responseType: "arraybuffer", method: "GET" }, true, this.downloadType.core.dontCache);
            if (res === -1) {
                if (!this.supportsWebgl2) {
                    this.startGameError("Outdated graphics driver");
                } else {
                    console.error("[EmulatorStream] " + this.config.dataPath + "cores/" + filename + " could not be loaded. If this data/ folder doesn't include the " + this.getCore() + " core, copy it in or set EJS_cdnFallback = true. check-install.mjs (in the release zip) lists the cores a site's pages need.");
                    this.startGameError("Error downloading core", " (" + filename + ")");
                }
                return;
            }

            // Core download and caching handled by EJS_Download
            gotCore(res.data);
        });
    }
    initGameCore(js, wasm, thread) {
        let script = this.createElement("script");
        script.src = URL.createObjectURL(new Blob([js], { type: "application/javascript" }));
        script.addEventListener("load", () => {
            this.initModule(wasm, thread);
        });
        document.body.appendChild(script);
    }
    getBaseFileName(force) {
        //Only once game and core is loaded
        if (!this.started && !force) return null;
        if (force && this.config.gameUrl !== "game" && !this.config.gameUrl.startsWith("blob:")) {
            return this.config.gameUrl.split("/").pop().split("#")[0].split("?")[0];
        }
        if (typeof this.config.gameName === "string") {
            const invalidCharacters = /[#<$+%>!`&*'|{}/\\?"=@:^\r\n]/ig;
            const name = this.config.gameName.replace(invalidCharacters, "").trim();
            if (name) return name;
        }
        if (!this.fileName) return "game";
        let parts = this.fileName.split(".");
        parts.splice(parts.length - 1, 1);
        return parts.join(".");
    }
    getFileNameTimestamp(date) {
        return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    }
    saveInBrowserSupported() {
        return !!window.indexedDB && (typeof this.config.gameName === "string" || !this.config.gameUrl.startsWith("blob:"));
    }
    downloadStartState() {
        return new Promise((resolve, reject) => {
            if (typeof this.config.loadState !== "string" && !this.toData(this.config.loadState, true)) {
                resolve();
                return;
            }
            this.frontend.setLoadingText("Download Game State");

            this.downloadFile(this.config.loadState, this.downloadType.states.name, (progress) => {
                this.frontend.setLoadingText("Download Game State", progress);
            }, true, { responseType: "arraybuffer", method: "GET" }, false, this.downloadType.states.dontCache).then((res) => {
                if (res === -1) {
                    this.startGameError("Error downloading game state");
                    return;
                }
                this.on("start", () => {
                    setTimeout(() => {
                        this.gameManager.loadState(new Uint8Array(res.data.files[0].bytes));
                    }, 10);
                })
                resolve();
            });
        })
    }

    /**
     * Download a file, with caching and File object support
     * @param {*} url The URL or File object to download
     * @param {*} type The download type (from this.downloadType)
     * @returns 
     */
    download(url, type) {
        if (url === undefined || url === null || url === "") {
            if (this.debug) console.log("[EJS " + type.name.toUpperCase() + "] No URL provided, skipping download.");
            return new Promise((resolve) => {
                resolve(url);
            });
        }

        if (!this.compression) {
            this.compression = new EJS_COMPRESSION(this);
        }

        let dontExtract = false;
        if (type.dontExtractIfCore?.includes(this.getCore())) {
            dontExtract = true;
            console.log(`[EJS ${type.name.toUpperCase()}] Core ${this.getCore()} requires special handling, will not attempt to extract if compressed.`);
        } else {
            console.log(`[EJS ${type.name.toUpperCase()}] Core ${this.getCore()} does not require special handling, will attempt to extract if compressed.`);
        }

        return new Promise(async (resolve, reject) => {
            let returnData;

            // check if url is a file object, and if so convert it to an EJS_CacheItem
            if (typeof url === "object" && url instanceof File) {
                if (this.debug) console.log("[EJS " + type.name.toUpperCase() + "] Requested download for File object " + url.name);

                // Convert File to Uint8Array
                const arrayBuffer = await url.arrayBuffer();
                const inData = new Uint8Array(arrayBuffer);

                // check cache
                const noStore = NO_STORE_TYPES.includes(type.name);
                let key = noStore ? "temp-" + Date.now() : this.storageCache.generateCacheKey(inData);
                let cachedItem = noStore ? null : await this.storageCache.get(key);
                if (cachedItem) {
                    if (this.debug) console.log("[EJS " + type.name.toUpperCase() + "] Using cached content for " + url.name);
                    returnData = cachedItem;
                } else {
                    // Not in cache - decompress
                    let files = [];
                    if (dontExtract === false) {
                        try {
                            await this.compression.decompress(inData, (m, appendMsg) => {
                                this.frontend.setLoadingText(appendMsg ? "Decompress Game Core" : null, m);
                            }, (fileName, fileData) => {
                                // Use file callback to collect files during decompression
                                let bytes;
                                if (fileData instanceof Uint8Array) {
                                    bytes = fileData;
                                } else if (fileData instanceof ArrayBuffer) {
                                    bytes = new Uint8Array(fileData);
                                } else if (fileData && typeof fileData === 'object') {
                                    // Handle case where it might be an object with numeric keys
                                    bytes = new Uint8Array(Object.values(fileData));
                                } else {
                                    console.error("Unknown file data type:", typeof fileData, fileData);
                                    return;
                                }

                                if (fileName === "!!notCompressedData") {
                                    files.push(new EJS_FileItem(url.name, bytes));
                                } else if (!fileName.endsWith("/")) {
                                    files.push(new EJS_FileItem(fileName, bytes));
                                }
                            });
                        } catch (e) {
                            this.startGameError(e && e.name === "EJS_ArchiveError" ? e.message : "Decompression failed");
                            return;
                        }
                    } else {
                        // If we shouldn't extract, just treat the whole file as a single item
                        files.push(new EJS_FileItem(url.name, inData));
                    }

                    // construct EJS_CacheItem
                    let data = new EJS_CacheItem(
                        key,
                        files,
                        Date.now(),
                        type.name,
                        "arraybuffer",
                        url.name,
                        url.name,
                        Date.now() + 5 * 24 * 60 * 60 * 1000 // 5 days expiration
                    );

                    if (!noStore) this.storageCache.put(data);

                    returnData = data;
                }
            } else {
                // download using a url
                if (this.debug) console.log("[EJS " + type.name.toUpperCase() + "] Requested download for " + url);
                // download the content
                const data = await this.downloadFile(
                    url,
                    type.name,
                    (progress, status) => {
                        this.frontend.setLoadingText(status === "decompressing" ? "Decompress Game Data" : "Download Game Data", progress);
                    },
                    true,
                    { responseType: "arraybuffer", method: "GET" },
                    false,
                    type.dontCache,
                    dontExtract
                );
                // check for error
                if (data === -1) {
                    // Some hosts name a BIOS file whether it exists or not
                    if (type === this.downloadType.bios && this.hostProfile && this.hostProfile.optionalBios && !this.archiveError) {
                        console.warn("[EJS BIOS] Skipped " + url + ": couldn't load it");
                        resolve(null);
                        return;
                    }
                    this.startGameError(this.archiveError || "Network Error");
                    return;
                }
                // check for content type
                if (this.config.gameUrl instanceof File) {
                    this.config.gameUrl = this.config.gameUrl.name;
                } else if (this.toData(this.config.gameUrl, true)) {
                    this.config.gameUrl = type.name.toLowerCase();
                }

                returnData = data.data;
            }

            if (this.debug) console.log("[EJS " + type.name.toUpperCase() + "] Downloaded content:", returnData);

            const writeFilesToFS = (fileName, fileData) => {
                if (fileName.includes("/")) {
                    const paths = fileName.split("/");
                    let cp = "";
                    for (let i = 0; i < paths.length - 1; i++) {
                        if (paths[i] === "") continue;
                        cp += `/${paths[i]}`;
                        if (!this.gameManager.FS.analyzePath(cp).exists) {
                            this.gameManager.FS.mkdir(cp);
                        }
                    }
                }
                if (fileName.endsWith("/")) {
                    if (!this.gameManager.FS.analyzePath(fileName).exists) {
                        this.gameManager.FS.mkdir(fileName);
                    }
                    return null;
                }
                this.gameManager.FS.writeFile(`/${fileName}`, fileData);
                if (type === this.downloadType.bios) this.noteBiosPath(`/${fileName}`);
                return fileName;
            };

            // extract to the file system
            if (returnData && returnData.files) {
                let subdir = (type === this.downloadType.bios) ? CONSTS.biosSubdir[this.getCore()] : null;
                // A BIOS zip that already holds the core's folder is extracted as-is
                if (subdir && returnData.files.every(f => f.filename.startsWith(`${subdir}/`))) subdir = null;
                for (let i = 0; i < returnData.files.length; i++) {
                    const name = returnData.files[i].filename;
                    writeFilesToFS(subdir ? `${subdir}/${name}` : name, returnData.files[i].bytes)
                    // The emulator filesystem now holds the only copy of game data
                    if (NO_STORE_TYPES.includes(type.name)) returnData.files[i].bytes = null;
                }
            }

            resolve(returnData);
        });
    }
    /**
     * Initialize GameManager and load external files and file systems
     */
    async initializeGameManager() {
        this.gameManager = new EJS_GameManager(this.Module, this);
        await this.gameManager.loadExternalFiles();
        await this.gameManager.mountFileSystems();
        this.writeCoreSystemFiles();
        this.callEvent("saveDatabaseLoaded", this.gameManager.FS);
        if (this.getCore() === "ppsspp") {
            await this.gameManager.loadCoreAssets("ppsspp-assets.zip", "/PPSSPP");
        } else if (this.getCore() === "uzdoom") {
            await this.gameManager.loadCoreAssets("uzdoom-assets.zip", "/uzdoom");
        }
    }
    isDoomCore() {
        return ["prboom", "uzdoom"].includes(this.getCore());
    }

    // Support files packed in the core archive, written under "/" before any BIOS (a real BIOS may replace them)
    writeCoreSystemFiles() {
        const FS = this.gameManager.FS;
        const files = this.coreSystemFiles || [];
        this.coreSystemDirs = new Set();
        for (const f of files) {
            const parts = f.path.split("/");
            this.coreSystemDirs.add(parts[0]);
            let dir = "";
            for (let i = 0; i < parts.length - 1; i++) {
                dir += "/" + parts[i];
                if (!FS.analyzePath(dir).exists) FS.mkdir(dir);
            }
            FS.writeFile("/" + f.path, f.bytes);
        }
        if (files.length && this.debug) console.log("[EJS Core] " + files.length + " system files from the core archive in " + [...this.coreSystemDirs].join(", "));
        this.coreSystemFiles = null;
    }
    /**
     * Determine CUE file handling settings based on core type and configuration
     */
    determineCueSettings() {
        const coresThatNeedCueHandling = ["pcsx_rearmed", "genesis_plus_gx", "picodrive", "mednafen_pce", "smsplus", "vice_x64", "vice_x64sc", "vice_x128", "vice_xvic", "vice_xpet", "puae"];
        let disableCue = false;

        if (coresThatNeedCueHandling.includes(this.getCore()) && this.config.disableCue === undefined) {
            disableCue = true;
        } else {
            disableCue = this.config.disableCue;
        }

        if (this.debug) console.log("Disable CUE handling:", disableCue);
        return disableCue;
    }

    /**
     * Check if extension is supported by the current core
     */
    supportsExtension(ext) {
        if (!this.extensions) return false;
        return this.extensions.includes(ext);
    }

    /**
     * First of the WAD files whose header says IWAD (read from the game FS), or null
     */
    firstIwad(fileNames) {
        const wads = fileNames.filter((n) => /\.(wad|iwad)$/i.test(n));
        if (wads.length < 2) return null;
        const FS = this.gameManager && this.gameManager.FS;
        if (!FS) return null;
        for (const name of wads) {
            let stream = null;
            try {
                stream = FS.open("/" + name, "r");
                const head = new Uint8Array(4);
                if (FS.read(stream, head, 0, 4, 0) === 4 && String.fromCharCode(...head) === "IWAD") return name;
            } catch (e) {
                // unreadable: try the next one
            } finally {
                if (stream) try { FS.close(stream); } catch (e) { /* already closed */ }
            }
        }
        return null;
    }

    /**
     * Select the most appropriate ROM file from available files
     */
    selectRomFile(fileNames, coreName) {
        const cueGenerationCores = ["mednafen_psx_hw"];
        const prioritizeExtensions = ["cue", "ccd", "toc", "m3u"];

        let createCueFile = cueGenerationCores.includes(this.getCore());
        if (this.determineCueSettings()) {
            createCueFile = false;
        }

        let isoFile = null;
        let supportedFile = null;
        let cueFile = null;
        this.romFileNames = fileNames.slice();

        fileNames.forEach(fileName => {
            const ext = fileName.split(".").pop().toLowerCase();
            if (supportedFile === null && this.supportsExtension(ext)) {
                supportedFile = fileName;
            }
            if (isoFile === null && ["iso", "cso", "chd", "elf"].includes(ext)) {
                isoFile = fileName;
            }
            if (prioritizeExtensions.includes(ext)) {
                const currentCueExt = (cueFile === null) ? null : cueFile.split(".").pop().toLowerCase();
                if (coreName === "psx") {
                    // Always prefer m3u files for psx cores
                    if (currentCueExt !== "m3u") {
                        if (cueFile === null || ext === "m3u") {
                            cueFile = fileName;
                        }
                    }
                } else {
                    const priority = ["cue", "ccd"]
                    // Prefer cue or ccd files over toc or m3u
                    if (!priority.includes(currentCueExt)) {
                        if (cueFile === null || priority.includes(ext)) {
                            cueFile = fileName;
                        }
                    }
                }
            }
        });

        // Doom engines: of several WADs (an IWAD with its add-ons), boot the IWAD
        if (this.isDoomCore()) {
            const iwad = this.firstIwad(fileNames);
            if (iwad !== null) supportedFile = iwad;
        }

        // Set the primary file selection with priority order
        if (supportedFile !== null) {
            this.fileName = supportedFile;
        } else {
            this.fileName = fileNames[0];
        }

        // ISO files take priority if supported
        if (isoFile !== null && this.supportsExtension(isoFile.split(".").pop().toLowerCase())) {
            this.fileName = isoFile;
        }

        // Images that carry their own track layout must not be wrapped in a generated cue
        const selfDescribingImages = ["chd", "pbp", "exe"];
        if (selfDescribingImages.includes(this.fileName.split(".").pop().toLowerCase())) {
            createCueFile = false;
        }

        // CUE/CCD files take priority if supported, or create a CUE file if needed
        if (cueFile !== null && this.supportsExtension(cueFile.split(".").pop().toLowerCase())) {
            this.fileName = cueFile;
        } else if (createCueFile && this.supportsExtension("m3u") && this.supportsExtension("cue")) {
            this.fileName = this.gameManager.createCueFile(fileNames);
        }

        // Special handling for DOS; a zip that the core mounts itself is passed as-is
        const coreMountsZip = POLICY.coreMountsZip(this.getCore()) && POLICY.isZip(this.fileName);
        if (this.getCore(true) === "dos" && !this.config.disableBatchBootup && !coreMountsZip) {
            this.fileName = this.gameManager.writeBootupBatchFile();
        }
    }

    /**
     * Extract file names from downloaded ROM data and start game
     */
    /**
     * A loose .m3u / .cmd game URL: fetch the files it lists from the same folder and write them next to it.
     * Returns false (after showing the error) when one of them can't be downloaded.
     */
    async downloadPlaylistFiles(romData) {
        const url = this.playlistUrl;
        const files = (romData.files || []).filter((f) => !f.filename.endsWith("/"));
        if (!url || files.length !== 1 || !PLAYLIST_RE.test(files[0].filename)) return true;
        const FS = this.gameManager.FS;
        const name = files[0].filename;
        let entries;
        try {
            entries = parsePlaylist(name, FS.readFile("/" + name, { encoding: "utf8" }));
        } catch (e) {
            return true;
        }
        const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
        const base = new URL(url, typeof location !== "undefined" ? location.href : undefined);
        const done = new Set();
        for (const entry of entries) {
            const rel = entry.path.replace(/\\/g, "/");
            if (!rel || done.has(rel) || /^[a-z][a-z0-9+.-]*:|^\//i.test(rel) || rel.split("/").includes("..")) continue;
            done.add(rel);
            const target = dir + rel;
            if (FS.analyzePath("/" + target).exists) continue;
            const fileUrl = new URL(rel.split("/").map(encodeURIComponent).join("/"), base).href;
            const res = await this.downloadFile(fileUrl, this.downloadType.rom.name,
                (progress) => this.frontend.setLoadingText("Download Game Data", progress),
                true, { responseType: "arraybuffer", method: "GET" }, false, this.downloadType.rom.dontCache, true);
            const bytes = res && res !== -1 && res.data && res.data.files && res.data.files[0] && res.data.files[0].bytes;
            if (!bytes) {
                this.startGameError(this.frontend.localization("Network Error") + ": " + rel);
                return false;
            }
            this.writeStreamFile(target, bytes);
            if (this.debug) console.log("[EJS ROM] Playlist file " + rel + " (" + bytes.byteLength + " bytes)");
        }
        return true;
    }
    startGameFromDownload(romData) {
        const fileNames = [];
        for (const file of romData.files) {
            if (file.filename.endsWith("/")) {
                continue;
            }
            fileNames.push(file.filename);
        }
        this.selectRomFile(fileNames, this.getCore());
        this.startGame();
    }

    /**
     * Download all necessary files and start the game
     */
    makeStreamDirs(path) {
        const FS = this.gameManager.FS;
        const parts = path.split("/");
        let dir = "";
        for (let i = 0; i < parts.length - 1; i++) {
            dir += "/" + parts[i];
            if (!FS.analyzePath(dir).exists) FS.mkdir(dir);
        }
    }
    writeStreamFile(path, data) {
        this.makeStreamDirs(path);
        this.gameManager.FS.writeFile("/" + path, data);
    }
    // RAM the game files may take when loaded whole (device RAM, or EJS_streamMemoryBudget in MB)
    streamBudget() {
        if (!this.streamBudgetInfo) {
            const nav = typeof navigator !== "undefined" ? navigator : {};
            this.streamBudgetInfo = POLICY.memoryBudget({ deviceMemory: nav.deviceMemory, mobile: this.isMobile, overrideMB: this.config.streamMemoryBudget });
        }
        return this.streamBudgetInfo;
    }
    // Block cache size from the Streaming cache setting / EJS_streamCacheSize (MB), else sized from the RAM budget
    streamCacheBytes() {
        return POLICY.cacheBytes(this.streamBudget(), this.streamSettings().cacheMB);
    }
    /**
     * Effective streaming settings (mode, cacheMB, preload, autoDiscSwap, locked, source): the player's saved
     * choice wins unless the host locked it with EJS_streamLock, then the host's EJS_ value, then the default.
     */
    streamSettings() {
        const player = {};
        for (const k of POLICY.SETTING_KEYS) {
            const v = this.preGetSetting(POLICY.SETTING_IDS[k]);
            if (v !== null && v !== undefined) player[k] = v;
        }
        return POLICY.streamSettings(this.config, player);
    }
    // Streaming settings without the player's saved choices (what "Reset to default" goes back to)
    streamDefaults() {
        return POLICY.streamSettings(this.config, {});
    }
    // Host config with the effective streaming settings applied, as read by the load rules
    streamConfig() {
        return POLICY.modeConfig(this.config, this.streamSettings());
    }
    /**
     * After start: once enough has been fetched to measure the link, a link slower than the core's drive needs
     * gets longer read-ahead and a short notice. Checked once.
     */
    startLinkWatch() {
        const files = (this.streamFiles || []).filter((sf) => sf instanceof EJS_StreamFile);
        if (!files.length) return;
        const core = this.getCore();
        this.streamLink = { mbit: 0, needMbit: POLICY.linkNeedMbit(core), slow: false, checked: false };
        let tries = 0;
        const timer = setInterval(() => {
            const measured = files.filter((sf) => sf.bytesPerMs > 0 && sf.stats.syncBytes + sf.stats.aheadBytes >= LINK_SAMPLE_BYTES);
            if (!measured.length) {
                if (++tries >= LINK_TRIES) clearInterval(timer);
                return;
            }
            clearInterval(timer);
            const mbit = Math.max(...measured.map((sf) => (sf.bytesPerMs * 8) / 1000));
            Object.assign(this.streamLink, { mbit: +mbit.toFixed(1), checked: true });
            if (!POLICY.slowLink(mbit, core)) return;
            this.streamLink.slow = true;
            for (const sf of this.streamFiles) if (sf instanceof EJS_StreamFile) sf.setSlowLink(true);
            this.frontend.displayMessage(this.frontend.localization("Slow connection") + " (" + mbit.toFixed(1) + " Mbit/s): " + this.frontend.localization("expect pauses while loading"), 6000);
            if (this.debug) console.log("[EJS STREAM] Slow link " + mbit.toFixed(1) + " Mbit/s (" + core + " wants " + this.streamLink.needMbit + "), longer read-ahead");
        }, LINK_CHECK_MS);
        this.on("exit", () => clearInterval(timer));
    }
    /**
     * Background preload (Streaming setting, off by default): after start, fetch the streamed files whole into RAM
     * (never stored) so a dropping link can't stall the game later. Only what fits the RAM budget left after the
     * whole loads, the disc in the drive first.
     */
    startPreload() {
        const all = this.streamFiles || [];
        if (!all.length || (this.streamPreload && this.streamPreload.state === "running")) return;
        const cur = this.gameManager && this.stream ? this.stream.discs[this.gameManager.getCurrentDisk()]?.path : null;
        const files = all.filter((sf) => (sf instanceof EJS_StreamFile && !sf.preloadDone) || (sf instanceof EJS_LazyFile && !sf.loaded && !sf.source));
        files.sort((a, b) => (b.file.path === cur) - (a.file.path === cur));
        const plan = POLICY.preloadPlan(files.map((sf, i) => ({ path: i, bytes: sf.size })), this.streamBudget(), this.streamWholeBytes || 0);
        const take = plan.take.map((i) => files[i]);
        const state = take.length ? "running" : plan.skip.length ? "too big" : "done";
        const p = (this.streamPreload = { state, total: plan.bytes, room: plan.room, skipped: plan.skip.length, files: take });
        const msg = (text, ms) => this.frontend.displayMessage(this.frontend.localization(text[0]) + text[1], ms);
        if (state === "too big") msg(["Game too big to preload", " (" + POLICY.formatBytes(files.reduce((n, sf) => n + sf.size, 0)) + ", " + POLICY.formatBytes(plan.room) + " free)"], 4000);
        if (state !== "running") return;
        msg(["Preloading game into memory", " (" + POLICY.formatBytes(plan.bytes) + ")"], 3000);
        if (this.debug) console.log("[EJS STREAM] Preloading " + take.length + " file(s), " + plan.bytes + " bytes; skipped " + plan.skip.length);
        (async () => {
            let failed = 0;
            for (const sf of take) {
                if (p.state !== "running") return;
                const ok = sf instanceof EJS_StreamFile ? await sf.preload() : (await sf.fetch(), sf.loaded);
                if (!ok) failed++;
            }
            if (p.state !== "running") return;
            p.state = failed ? "stopped" : plan.skip.length ? "partial" : "done";
            if (p.state === "done") msg(["Game loaded into memory", ""], 4000);
            else if (p.state === "partial") msg(["Part of the game preloaded", " (" + POLICY.formatBytes(plan.bytes) + ")"], 4000);
            else msg(["Preload stopped", ": " + this.frontend.localization("the game keeps streaming")], 4000);
        })();
    }
    stopPreload() {
        const p = this.streamPreload;
        if (!p || p.state !== "running") return;
        p.state = "stopped";
        for (const sf of p.files) if (sf instanceof EJS_StreamFile) sf.stopPreload();
    }
    // Shown once when a streamed read fails during play (the core only sees a read error); stays up, the error is sticky
    onStreamError(e) {
        console.error("[EJS STREAM]", e);
        this.frontend.displayMessage(e.name === "EJS_StreamError" ? e.message : "Network Error", 3600000, undefined, "error");
        if (this.streamStatus) this.streamStatus.setError();
    }
    // Corner network badge + "Paused N s waiting for data" notices for the streamed files (Streaming settings)
    startStreamStatus() {
        if (this.streamStatus) this.streamStatus.stop();
        const st = (this.streamStatus = new EJS_StreamStatus(this));
        st.start();
        this.on("exit", () => st.stop());
    }
    // Stream info panel lines: [[label, value], …]
    streamInfo() {
        const lines = streamInfoLines(this.streamStats(), this.streamDecisions(), this.streamStatus ? this.streamStatus.live() : {});
        const patch = this.patchState && patchSummary(this.patchState);
        if (patch) lines.push(["Patch", patch]);
        return lines;
    }
    /**
     * Totals for every streamed file: bytes fetched (sync + read-ahead), requests, time blocked on misses, cache counters
     */
    streamStats() {
        const files = (this.streamFiles || []).map((sf) => {
            const f = Object.assign({ path: sf.path || sf.file.path, size: sf.size, error: sf.error ? sf.error.kind : null, mbit: +((sf.bytesPerMs * 8) / 1000).toFixed(1), rttMs: Math.round(sf.rttMs) }, sf.stats);
            if (sf instanceof EJS_LazyFile) Object.assign(f, { onDemand: true, loaded: sf.loaded, writtenBytes: sf.writtenBytes });
            if (sf instanceof EJS_StreamFile && sf.full) Object.assign(f, { preloaded: sf.preloadedBytes, preloadDone: sf.preloadDone });
            return f;
        });
        const c = this.streamCache;
        const p = this.streamPreload;
        return {
            files,
            fetchedBytes: files.reduce((n, f) => n + f.syncBytes + f.aheadBytes, 0),
            syncMs: Math.round(files.reduce((n, f) => n + f.syncMs, 0)),
            syncMaxMs: Math.round(files.reduce((n, f) => Math.max(n, f.syncMaxMs), 0)),
            syncSlow: files.reduce((n, f) => n + f.syncSlow, 0),
            cache: c ? { limit: c.limit, bytes: c.bytes, blocks: c.map.size, hits: c.hits, misses: c.misses, evicted: c.evicted } : null,
            budget: this.streamBudgetInfo ? Object.assign({}, this.streamBudgetInfo) : null,
            link: this.streamLink ? Object.assign({}, this.streamLink) : null,
            preload: p ? { state: p.state, total: p.total, room: p.room, skipped: p.skipped, bytes: p.files.reduce((n, sf) => n + (sf instanceof EJS_StreamFile ? sf.preloadedBytes : sf.loaded ? sf.size : 0), 0) } : null,
            settings: this.streamSettings()
        };
    }
    // Disc names for the menu and notices (manifest name > m3u label > short file name > "Disc N"), worked out once
    discNames() {
        const gm = this.gameManager;
        const count = gm ? Math.max(0, gm.getDiskCount()) : 0;
        if (this.discNameCache && this.discNameCache.count === count) return this.discNameCache;
        let m3u = [];
        if (PLAYLIST_RE.test(String(this.fileName || ""))) {
            try {
                m3u = parsePlaylist(this.fileName, gm.FS.readFile(this.fileName, { encoding: "utf8" }));
            } catch (e) {
                m3u = [];
            }
        }
        const discs = (this.stream && this.stream.discs) || [];
        const paths = [];
        for (let i = 0; i < count; i++) paths.push((discs[i] && discs[i].path) || (m3u[i] && m3u[i].path) || "");
        const word = discWord(paths.filter(Boolean));
        const labels = discLabels({ count, discs, m3u, word: word }).map((l) => (/^(Disc|Disk) \d+$/.test(l) ? l.replace(/^(Disc|Disk)/, (w) => this.frontend.localization(w)) : l));
        this.discNameCache = { count, word, labels };
        return this.discNameCache;
    }
    discName(index) {
        return this.discNames().labels[index] || this.frontend.localization("Disc") + " " + (index + 1);
    }
    // Two-drive cores (DRIVE_CORES): tracker of what is in each drive, else null
    driveTracker() {
        const spec = DRIVE_CORES[this.getCore()];
        if (!spec || !this.gameManager) return null;
        if (!this.drives) this.drives = new EJS_DriveTracker(spec, this.gameManager.getDiskCount());
        return this.drives;
    }
    selectedDrive() {
        const tr = this.driveTracker();
        if (!tr) return 0;
        // The Disks menu is built before the settings menu, so allSettings may not exist yet
        const value = (this.allSettings || {})[tr.spec.option] || (this.frontend.settings || {})[tr.spec.option];
        return tr.driveIndex(value || tr.spec.fallback);
    }
    // Choose which drive the next insert goes into
    selectDrive(drive) {
        const tr = this.driveTracker();
        if (!tr || !tr.spec.drives[drive]) return false;
        this.frontend.changeSettingOption(tr.spec.option, tr.spec.drives[drive]);
        // Also straight to the core, in case the host hides that option from the settings menu
        this.gameManager.setVariable(tr.spec.option, tr.spec.drives[drive]);
        if (this.debug) console.log("[EJS DISC] Inserting into " + tr.spec.labels[drive]);
        this.frontend.refreshDiscMenu();
        return true;
    }
    // Disc in the (selected) drive, null when it is empty
    currentDisc() {
        const gm = this.gameManager;
        if (!gm) return null;
        const tr = this.driveTracker();
        if (tr) return tr.inDrive(this.selectedDrive());
        const count = gm.getDiskCount();
        if (this.discRemoved) return null;
        const cur = gm.getCurrentDisk();
        return cur >= 0 && cur < count ? cur : null;
    }
    // File behind a disc of a stream set (EJS_LazyFile / EJS_StreamFile), null when loaded whole or not streamed
    discFile(index) {
        const path = this.stream && this.stream.discs[index]?.path;
        if (!path) return null;
        return (this.streamFiles || []).find((sf) => sf.file && sf.file.path === path && (sf instanceof EJS_LazyFile || sf instanceof EJS_StreamFile)) || null;
    }
    // Everything the Disks menu shows
    discInfo() {
        const gm = this.gameManager;
        const count = gm ? Math.max(0, gm.getDiskCount()) : 0;
        const { word, labels } = this.discNames();
        const tr = this.driveTracker();
        const current = this.currentDisc();
        const remote = !!this.stream;
        const discs = [];
        for (let i = 0; i < count; i++) {
            discs.push({
                label: labels[i],
                current: current === i,
                drives: tr ? tr.drivesOf(i) : [],
                state: discFileState(this.discFile(i), remote)
            });
        }
        return {
            count,
            word,
            current,
            discs,
            canRemove: count > 0,
            drives: tr ? { labels: tr.spec.labels, selected: this.selectedDrive() } : null
        };
    }
    /**
     * Put another disc in the drive (lid open, swap, close) and show "<name> inserted".
     * rule = the autoSwap rule that asked for it, null for a manual swap. Returns false when nothing changed.
     */
    insertDisc(index, rule = null) {
        const gm = this.gameManager;
        index = Number(index);
        if (!gm || !Number.isInteger(index) || index < 0 || index >= gm.getDiskCount() || index === this.currentDisc()) return false;
        const tr = this.driveTracker();
        const drive = tr ? this.selectedDrive() : 0;
        // An on-demand disk goes into the drive once its background fetch is done, so the core never blocks on it
        const lf = this.discFile(index);
        const pending = lf instanceof EJS_LazyFile ? lf.fetch() : null;
        const swap = () => {
            gm.setCurrentDisk(index);
            this.frontend.refreshDiscMenu();
        };
        this.discRemoved = false;
        if (tr) tr.insert(drive, index);
        if (pending) {
            const token = (this.discInsertToken = (this.discInsertToken || 0) + 1);
            pending.then(() => {
                if (token === this.discInsertToken) swap();
            });
        } else {
            this.discInsertToken = (this.discInsertToken || 0) + 1;
            swap();
        }
        const name = this.discName(index);
        const where = tr ? " (" + this.frontend.localization(tr.spec.labels[drive]) + ")" : "";
        this.frontend.displayMessage(name + " " + this.frontend.localization("inserted") + where, 3000);
        if (this.debug) console.log("[EJS DISC] " + name + " inserted" + where + (rule ? (rule.index === "detector" ? " (disk prompt detector)" : " (autoSwap rule " + rule.index + ")") : ""));
        this.callEvent("discchange", { disc: index, name, auto: !!rule, rule: rule ? rule.index : null, drive: tr ? tr.spec.drives[drive] : null });
        this.frontend.refreshDiscMenu();
        return true;
    }
    // Take the disc out and leave the drive empty (libretro: image index = disc count)
    removeDisc() {
        const gm = this.gameManager;
        if (!gm || this.currentDisc() === null) return false;
        const count = gm.getDiskCount();
        const tr = this.driveTracker();
        const drive = tr ? this.selectedDrive() : 0;
        this.discInsertToken = (this.discInsertToken || 0) + 1;
        gm.setCurrentDisk(count);
        if (tr) tr.eject(drive);
        else this.discRemoved = true;
        const word = this.frontend.localization(this.discNames().word);
        const where = tr ? " (" + this.frontend.localization(tr.spec.labels[drive]) + ")" : "";
        this.frontend.displayMessage(word + " " + this.frontend.localization("removed") + where, 3000);
        if (this.debug) console.log("[EJS DISC] Drive emptied" + where);
        this.callEvent("discchange", { disc: null, name: null, auto: false, rule: null, drive: tr ? tr.spec.drives[drive] : null });
        this.frontend.refreshDiscMenu();
        return true;
    }
    // Next (dir 1) or previous (dir -1) disc, wrapping round; the Next/Previous disc controls
    stepDisc(dir) {
        const gm = this.gameManager;
        if (!gm || !(gm.getDiskCount() > 1) || this.isNetplay) return false;
        const cur = this.currentDisc();
        return this.insertDisc(stepIndex(cur === null ? -1 : cur, gm.getDiskCount(), dir));
    }
    /**
     * Read trace for writing autoSwap rules: streamReadTrace(true) starts (clears) it, streamReadTrace() returns
     * { "<file path>": [[ms, offset, length], …] } so far, streamReadTrace(false) returns it and stops.
     */
    streamReadTrace(start) {
        const files = this.streamFiles || [];
        const out = {};
        for (const sf of files) out[sf.file.path] = sf.trace || [];
        if (start === true) files.forEach((sf) => (sf.trace = []));
        if (start === false) files.forEach((sf) => (sf.trace = null));
        return out;
    }
    // EJS_autoDiscSwap: false turns the manifest autoSwap rules off (default on)
    setupDiscSwap() {
        const s = this.stream;
        this.setupDiskPromptDetector();
        const { rules, errors } = parseAutoSwap(s.manifest.autoSwap, s.files, s.discs.length);
        for (const e of errors) console.warn("[EJS DISC] Ignored manifest " + e);
        if (!rules.length) return;
        this.discSwapper = new EJS_DiscSwapper(rules, {
            getCurrent: () => this.gameManager.getCurrentDisk(),
            insert: (index, rule) => this.insertDisc(index, rule)
        });
        this.discSwapper.enabled = this.streamSettings().autoDiscSwap;
        let watched = 0;
        for (const sf of this.streamFiles) {
            const w = this.discSwapper.watcher(sf.file.path);
            if (w) {
                const other = sf.onRead;
                sf.onRead = other ? (pos, n) => { other(pos, n); w(pos, n); } : w;
                watched++;
            }
        }
        if (watched < new Set(rules.map((r) => r.file)).size) console.warn("[EJS DISC] Some autoSwap rules watch a file that is not streamed; they never fire");
        if (this.debug) console.log("[EJS DISC] " + rules.length + " autoSwap rule(s), " + (this.discSwapper.enabled ? "on" : "off (auto disc swap setting)"));
    }
    // Auto disc swap setting changed during play
    setAutoDiscSwap(on) {
        if (this.discSwapper) this.discSwapper.enabled = on;
        if (this.diskDetector) this.diskDetector.enabled = on;
    }
    // Floppy sets (every disk an on-demand file): swap disks at "insert disk N" prompts while auto disc swap is on
    setupDiskPromptDetector() {
        const s = this.stream;
        const p = POLICY.diskPromptDetector(this.getCore(), { autoDiscSwap: true }, s.discs.length);
        if (!p.on) {
            if (this.debug && s.discs.length > 1) console.log("[EJS DISC] Disk prompt detector off: " + p.reason);
            return;
        }
        const files = s.discs.map((d) => this.streamFiles.find((sf) => sf instanceof EJS_LazyFile && sf.file.path === d?.path));
        if (files.some((f) => !f)) return;
        this.diskDetector = new EJS_DiskPromptDetector({
            getCurrent: () => this.gameManager.getCurrentDisk(),
            count: () => s.discs.length,
            insert: (index, info) => this.insertDisc(index, info)
        });
        this.diskDetector.enabled = this.streamSettings().autoDiscSwap;
        files.forEach((sf, i) => (sf.onRead = this.diskDetector.watcher(i)));
        if (this.debug) console.log("[EJS DISC] Disk prompt detector " + (this.diskDetector.enabled ? "on" : "off (auto disc swap setting)") + " for " + files.length + " disks");
    }
    /**
     * Manifest mode: files marked `stream` are mounted as block-streamed nodes, the rest are fetched whole into
     * the emulator filesystem. Never touches IndexedDB.
     * Returns { extracted } (file names when the boot file was an archive) or null on error.
     */
    async downloadStreamFiles() {
        const s = this.stream;
        const dontExtract = this.romDontExtract();
        const cfg = this.streamConfig();
        const planList = POLICY.planFiles(s, { dontExtract, config: cfg });
        const plan = new Map(planList.map((d) => [d.path, d]));
        const modeOf = (f) => plan.get(f.path).mode;
        const budget = this.streamBudget();
        const tooBig = POLICY.planCheck(planList, budget, cfg.streamMode);
        if (tooBig) {
            for (const d of planList) this.noteStream(d.path, d.mode, d.reason);
            this.noteStream("(game)", "error", "too big to load into memory (" + budget.reason + ")");
            this.startGameError(tooBig);
            return null;
        }
        // RAM taken by whole loads; a file the server won't stream may not push it over the budget
        let wholeBytes = POLICY.startWholeBytes(planList);
        const addWhole = (n) => {
            wholeBytes += n;
            this.streamWholeBytes = wholeBytes;
            if (wholeBytes > budget.bytes) throw new EJS_StreamError(POLICY.tooBigMessage(wholeBytes, budget), "memory");
        };
        this.streamWholeBytes = wholeBytes;
        // Origins whose server already answered Range: further streamed files there are probed by their first read
        const probed = new Map();
        // A set's disk zipped on its own is unpacked in RAM and given to the core as "<zip name>.<image extension>";
        // m3u lines are renamed to match
        const renamed = new Map();
        const members = new Map(s.files.map((f) => {
            const m = modeOf(f) === "ondemand" ? POLICY.singleImageMember(f, s.files, dontExtract) : null;
            if (m) renamed.set(f.path, m.path);
            return [f.path, m ? m.entry : null];
        }));
        const base = (p) => p.slice(p.lastIndexOf("/") + 1);
        const renamedBase = new Map([...renamed].map(([from, to]) => [base(from), base(to)]));
        const renameLines = (text) => (renamed.size ? text.split(/(\r?\n)/).map((l) => renamed.get(l.trim()) || renamedBase.get(l.trim()) || l).join("") : text);
        const startBytes = (f) => {
            const d = plan.get(f.path);
            if (d.mode === "skip" || f.role === "patch") return 0;
            if (d.mode === "ondemand") return d.firstDisc || d.beforeStart ? f.size : 0;
            if (d.mode === "stream" || d.mode === "members") return Math.min(f.size, s.blockSize);
            return f.size;
        };
        let total = s.files.reduce((sum, f) => sum + startBytes(f), 0) || 1;
        for (const d of plan.values()) this.noteStream(d.path, d.mode, d.reason, renamed.has(d.path) ? { as: renamed.get(d.path) } : null);
        let loaded = 0, shown = "";
        const onBytes = (n) => {
            loaded += n;
            const suffix = loadingSuffix(loaded, total);
            if (suffix !== shown) {
                shown = suffix;
                this.frontend.setLoadingText("Download Game Data", suffix);
            }
        };
        let extracted = null;
        this.streamCache = new EJS_BlockCache(this.streamCacheBytes());
        this.streamFiles = [];
        this.on("exit", () => this.streamCache && this.streamCache.clear());
        try {
            for (const f of s.files) {
                const mode = modeOf(f);
                // Patches are fetched only when picked (applyPatch)
                if (mode === "skip" || f.role === "patch") continue;
                const subdir = f.role === "bios" ? CONSTS.biosSubdir[this.getCore()] : null;
                let fsPath = subdir ? subdir + "/" + f.path : f.path;
                if (f.role === "bios") this.noteBiosPath("/" + fsPath);
                if (mode === "members") {
                    const names = await this.mountZipMembers(f, onBytes, (n) => (total += n));
                    if (names) {
                        extracted = names;
                        continue;
                    }
                    // Server ignores Range: the zip is loaded whole and unpacked
                    addWhole(POLICY.wholeLoadBytes(f.size, true));
                    total += f.size - Math.min(f.size, s.blockSize);
                    this.noteStream(f.path, "whole", "boot archive, loaded whole and unpacked", { fallback: "server ignored Range" });
                }
                if (mode === "ondemand") {
                    const member = members.get(f.path);
                    if (member) fsPath = renamed.get(f.path);
                    const lf = new EJS_LazyFile(s, f, { debug: this.debug, member });
                    this.hookDiskLoad(lf, fsPath);
                    this.makeStreamDirs(fsPath);
                    mountStreamFile(this.gameManager.FS, "/" + fsPath, lf, (e) => this.onStreamError(e));
                    this.streamFiles.push(lf);
                    if (plan.get(f.path).firstDisc || plan.get(f.path).beforeStart) {
                        await lf.fetch();
                        onBytes(f.size);
                    }
                    if (this.debug) console.log("[EJS STREAM] On demand " + f.path + " (" + f.size + " bytes" + (member ? ", unzipped as " + fsPath : "") + (lf.loaded ? ", loaded" : "") + ")");
                    continue;
                }
                if (mode === "stream") {
                    const opts = { debug: this.debug, randomAccess: /\.esidx$/i.test(f.path) };
                    const origin = new URL(f.url).origin;
                    const like = probed.get(origin);
                    if (!like) this.frontend.setLoadingText("Connecting to server");
                    const sf = like ? EJS_StreamFile.deferred(s, f, this.streamCache, opts, like) : await EJS_StreamFile.open(s, f, this.streamCache, opts);
                    if (sf) {
                        if (!like) probed.set(origin, sf);
                        else this.noteStream(f.path, "stream", plan.get(f.path).reason, { probe: "first read" });
                        this.makeStreamDirs(fsPath);
                        mountStreamFile(this.gameManager.FS, "/" + fsPath, sf, (e) => this.onStreamError(e));
                        this.streamFiles.push(sf);
                        onBytes(Math.min(f.size, s.blockSize));
                        if (this.debug) console.log("[EJS STREAM] Streaming " + f.path + " (" + f.size + " bytes" + (like ? ", probed on first read" : "") + ")");
                        continue;
                    }
                    // Server ignores Range: this file is loaded whole after all
                    addWhole(f.size);
                    total += f.size - Math.min(f.size, s.blockSize);
                    this.noteStream(f.path, "whole", "loaded whole", { fallback: "server ignored Range" });
                }
                const bootArchive = plan.get(f.path).bootArchive;
                const { bytes, rangeOk } = await s.loadWhole(f, onBytes);
                if (this.debug) console.log("[EJS STREAM] Loaded " + f.path + " (" + f.size + " bytes, " + (rangeOk === false ? "no Range" : "Range") + ")");
                if (bootArchive) {
                    if (!this.compression) this.compression = new EJS_COMPRESSION(this);
                    extracted = [];
                    await this.compression.decompress(bytes, (m, appendMsg) => {
                        this.frontend.setLoadingText(appendMsg ? "Decompress Game Data" : null, m);
                    }, (name, data) => {
                        if (name === "!!notCompressedData") name = f.path;
                        if (name.endsWith("/")) return;
                        this.writeStreamFile(name, data instanceof Uint8Array ? data : new Uint8Array(data));
                        extracted.push(name);
                    });
                    continue;
                }
                if (renamed.size && /\.m3u$/i.test(f.path)) {
                    this.writeStreamFile(fsPath, renameLines(new TextDecoder().decode(bytes)));
                    continue;
                }
                this.writeStreamFile(fsPath, bytes);
            }
            for (const [path, text] of Object.entries(s.generated)) {
                this.writeStreamFile(path, /\.m3u$/i.test(path) ? renameLines(text) : text);
            }
            this.setupDiscSwap();
            this.startLinkWatch();
            this.startStreamStatus();
            this.on("start", () => {
                if (this.streamSettings().preload) this.startPreload();
            });
            this.on("exit", () => this.stopPreload());
        } catch (e) {
            console.error("[EJS STREAM]", e);
            this.startGameError(e.name === "EJS_StreamError" || e.name === "EJS_ArchiveError" ? e.message : "Network Error");
            return null;
        }
        return { extracted };
    }
    // Boot zip whose members are mounted one by one (streaming-protocol.md §2.5.3); EJS_zipMembers=false turns it off
    zipMembersMode(f, isBootArchive) {
        return POLICY.zipMembersMode(f, isBootArchive, this.streamConfig());
    }
    /**
     * Mount every member of a streamed zip as its own file: stored → read by Range inside the zip, small Deflate →
     * fetched + unpacked on first read, big Deflate → inflated between seek index restart points as it's read, or
     * (no index yet) fetched whole: the image the game boots from before the start, the rest on first read.
     * Returns the member paths, or null when the server ignores Range.
     */
    async mountZipMembers(f, onBytes, addTotal) {
        const s = this.stream;
        this.frontend.setLoadingText("Reading game archive");
        const zip = f.parts ? await EJS_ConcatFile.open(s, f, this.streamCache, { debug: this.debug }) : await EJS_StreamFile.open(s, f, this.streamCache, { debug: this.debug });
        if (!zip) return null;
        onBytes(Math.min(f.size, s.blockSize));
        if (f.parts) this.streamFiles.push(...zip.parts);
        else this.streamFiles.push(zip);
        let index = null;
        const is7z = f.zip.kind === "7z", isRar = f.zip.kind === "rar5";
        const idxFile = s.files.find((x) => x.path === f.path + ".esidx");
        if (idxFile) {
            const isf = await EJS_StreamFile.open(s, idxFile, this.streamCache, { debug: this.debug, randomAccess: true });
            if (isf) {
                index = is7z ? EJS_SeekIndex2.load(isf, f.size, f.zip.headerCrc) : isRar ? EJS_SeekIndex2.load(isf, f.size, rarListCrc(f.zip.entries), ARCHIVE_RAR5) : EJS_SeekIndex.load(isf, f.size);
                this.streamFiles.push(isf);
            }
            if (!index) console.warn("[EJS STREAM] Seek index " + idxFile.path + " doesn't match the archive; big members load whole");
        }
        // 7z: indexed folders stream through checkpoints, the other compressed folders are unpacked before start
        const folders = new Map();
        if (is7z) {
            const used = [...new Set(f.zip.entries.filter((e) => typeof e.method === "string").map((e) => e.folder))];
            const whole = [];
            for (const fi of used) {
                const st = index ? index.stream(fi) : null;
                if (st && st.unpackSize === f.zip.folders[fi].unpackSize) folders.set(fi, { lzma: new EJS_LzmaFolder(zip, index, st, this.streamCache, { debug: this.debug }), first: true });
                else whole.push(fi);
            }
            const packedOf = (fi) => f.zip.folders[fi].packSizes[0];
            addTotal(whole.reduce((n, fi) => n + packedOf(fi), 0));
            for (const fi of whole) {
                const fo = f.zip.folders[fi];
                this.frontend.setLoadingText("Unpacking game archive");
                const packed = await s.readRange(f, fo.packOffset, packedOf(fi));
                onBytes(packed.length);
                let bytes;
                try {
                    bytes = decodeFolderWhole(fo, packed);
                } catch (e) {
                    if (this.debug) console.warn("[EJS STREAM] 7z folder " + fi + ": " + e.message);
                    throw new EJS_StreamError("A game file from the server is damaged (zip data or checksum wrong).", "corrupt");
                }
                folders.set(fi, { bytes });
            }
        }
        // RAR5: indexed file groups stream through checkpoints, small ones are unpacked before start
        const rarOf = new Map();
        if (isRar) {
            const whole = [];
            for (const g of POLICY.rarGroupsOf(f.zip)) {
                const st = index ? index.stream(g.first) : null;
                const fo = { first: true };
                if (st && st.unpackSize === g.size) fo.lzma = new EJS_RarGroup(zip, index, st, g.entries, this.streamCache, { debug: this.debug });
                else whole.push({ g, fo });
                let at = 0;
                for (const e of g.entries) { rarOf.set(e, { fo, at }); at += e.size; }
            }
            addTotal(whole.reduce((n, { g }) => n + g.entries.reduce((m, e) => m + e.csize, 0), 0));
            for (const { g, fo } of whole) {
                this.frontend.setLoadingText("Unpacking game archive");
                const parts = [];
                for (const e of g.entries) {
                    for (const [ofs, len] of rarSegments(e)) {
                        const p = len ? await s.readRange(f, ofs, len) : new Uint8Array(0);
                        onBytes(p.length);
                        parts.push(p);
                    }
                }
                const packed = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
                let o = 0;
                for (const p of parts) { packed.set(p, o); o += p.length; }
                try {
                    fo.bytes = decodeRar5(g.entries.map((e) => ({ csize: e.csize, size: e.size })), packed, g.entries[0].dictSize, { version: g.entries[0].version });
                } catch (e) {
                    if (this.debug) console.warn("[EJS STREAM] RAR group at member " + g.first + ": " + e.message);
                    throw new EJS_StreamError("A game file from the server is damaged (zip data or checksum wrong).", "corrupt");
                }
            }
        }
        const FS = this.gameManager.FS;
        const names = [];
        const unindexed = [];
        const lazyByName = new Map();
        for (const e of f.zip.entries) {
            const name = e.name.replace(/\\/g, "/").replace(/^\/+/, "");
            if (!name || name.split("/").some((p) => p === ".." || p === ".")) {
                console.warn("[EJS STREAM] Skipped zip member with an unsafe name: " + e.name);
                continue;
            }
            if (name.endsWith("/")) {
                this.makeStreamDirs(name + "x");
                continue;
            }
            let sf = null;
            let kind = "";
            if ((is7z && typeof e.method === "string") || (isRar && rarOf.has(e))) {
                const r = isRar ? rarOf.get(e) : null;
                const fo = r ? r.fo : folders.get(e.folder);
                const at = r ? r.at : e.folderOffset;
                const m = POLICY.memberMode(e, !!fo.lzma);
                this.noteStream(f.path + "/" + name, m.mode, m.reason, { member: true, size: e.size });
                this.makeStreamDirs(name);
                names.push(name);
                if (!fo.lzma) {
                    FS.writeFile("/" + name, fo.bytes.subarray(at, at + e.size));
                    if (this.debug) console.log("[EJS STREAM] " + f.zip.kind + " member " + name + " (" + e.size + " bytes, " + e.method + ", unpacked)");
                    continue;
                }
                sf = new EJS_FolderMemberFile(fo.lzma, name, r ? { folderOffset: at, size: e.size } : e, fo.first);
                fo.first = false;
                mountStreamFile(FS, "/" + name, sf, (err) => this.onStreamError(err));
                this.streamFiles.push(sf);
                if (this.debug) console.log("[EJS STREAM] " + f.zip.kind + " member " + name + " (" + e.size + " bytes, " + e.method + ", streamed from " + fo.lzma.points.length + " checkpoints)");
                continue;
            }
            const points = e.method === 8 && e.size >= POLICY.BIG_MEMBER && index ? index.points(e) : null;
            const m = POLICY.memberMode(e, !!points);
            if (e.method === 0) {
                sf = new EJS_SliceFile(zip, name, e);
                kind = "stored, streamed";
            } else if (points) {
                sf = new EJS_InflateFile(zip, name, e, index, points, this.streamCache, { debug: this.debug });
                kind = "deflate, streamed (" + points.length + " restart points)";
            } else {
                sf = new EJS_LazyFile(s, f, { member: e, path: name, debug: this.debug, source: zip });
                this.hookDiskLoad(sf, name);
                lazyByName.set(name.toLowerCase(), sf);
                if (m.big) unindexed.push(sf);
                kind = "deflate, on demand";
            }
            this.noteStream(f.path + "/" + name, m.mode, m.reason, { member: true, size: e.size });
            this.makeStreamDirs(name);
            mountStreamFile(FS, "/" + name, sf, (err) => this.onStreamError(err));
            this.streamFiles.push(sf);
            names.push(name);
            if (this.debug) console.log("[EJS STREAM] Zip member " + name + " (" + e.size + " bytes, " + kind + ")");
        }
        if (unindexed.length) {
            // The image the game boots from = the cue's first FILE when there is a cue, else every big non-audio member
            const base = (p) => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
            let first = null;
            const cueName = names.find((n) => /\.cue$/i.test(n));
            if (cueName) {
                const cue = lazyByName.get(cueName.toLowerCase());
                if (cue) {
                    await cue.fetch();
                    const m = cue.bytes && /^\s*FILE\s+(?:"([^"]+)"|(\S+))/mi.exec(new TextDecoder().decode(cue.bytes));
                    const track = m ? base((m[1] || m[2]).replace(/\\/g, "/")) : null;
                    first = track ? unindexed.filter((lf) => base(lf.path) === track) : [];
                }
            }
            const before = first || unindexed.filter((lf) => !/\.(wav|ogg|mp3|flac|aif|aiff)$/i.test(lf.path));
            addTotal(before.reduce((n, lf) => n + lf.length, 0));
            for (const lf of before) {
                await lf.fetch(onBytes);
                if (lf.error) throw lf.error;
            }
            if (this.debug) console.log("[EJS STREAM] No seek index for " + unindexed.length + " big member(s): " + before.length + " loaded before start, the rest on first read");
        }
        return names;
    }
    downloadFiles() {
        (async () => {
            await this.initializeGameManager();

            if (this.stream) {
                const result = await this.downloadStreamFiles();
                if (!result) return;
                await this.downloadBios();
                await this.downloadStartState();
                await this.download(this.config.gameParentUrl, this.downloadType.parent);
                this.determineCueSettings();
                if (result.extracted) {
                    this.selectRomFile(result.extracted, this.getCore());
                } else {
                    this.fileName = this.stream.boot;
                }
                this.startGame();
                return;
            }

            const gameUrl = this.config.gameUrl;
            this.playlistUrl = typeof gameUrl === "string" && !this.toData(gameUrl, true) && PLAYLIST_RE.test(gameUrl.split(/[?#]/)[0]) ? gameUrl : null;
            const romData = await this.download(this.config.gameUrl, this.downloadType.rom);
            if (romData && !(await this.downloadPlaylistFiles(romData))) return;
            await this.downloadBios();
            await this.downloadStartState();
            await this.download(this.config.gameParentUrl, this.downloadType.parent);

            this.determineCueSettings();
            this.startGameFromDownload(romData);
        })();
    }
    initModule(wasmData, threadData) {
        if (typeof window.EJS_Runtime !== "function") {
            console.warn("EJS_Runtime is not defined!");
            this.startGameError("Error loading EmulatorJS runtime");
            throw new Error("EJS_Runtime is not defined!");
        }
        this.cheevos = this.createCheevos();
        window.EJS_Runtime({
            ...(this.cheevos ? this.cheevos.moduleHooks() : {}),
            noInitialRun: true,
            onRuntimeInitialized: null,
            EJS_onCoreShutdown: () => this.onCoreShutdown(),
            arguments: [],
            preRun: [],
            postRun: [],
            canvas: this.frontend.canvas,
            callbacks: {},
            parent: this.frontend.elements.parent,
            print: (msg) => {
                if (this.debug) {
                    console.log(msg);
                }
                this.watchCoreLog(msg);
            },
            printErr: (msg) => {
                if (this.debug) {
                    console.log(msg);
                }
                this.watchCoreLog(msg);
            },
            totalDependencies: 0,
            locateFile: function (fileName) {
                if (this.debug) console.log(fileName);
                if (fileName.endsWith(".wasm")) {
                    return URL.createObjectURL(new Blob([wasmData], { type: "application/wasm" }));
                } else if (fileName.endsWith(".worker.js")) {
                    return URL.createObjectURL(new Blob([threadData], { type: "application/javascript" }));
                }
            },
            getSavExt: () => {
                if (this.saveFileExt) {
                    return "." + this.saveFileExt;
                }
                return ".srm";
            },
            getInputText: (options) => {
                return this.frontend.showInputPrompt(options);
            }
        }).then(module => {
            this.Module = module;
            this.downloadFiles();
        }).catch(e => {
            console.warn(e);
            this.startGameError("Failed to start game");
        });
    }
    // Save folder for this game (see savekey.js) and its store (savestore.js); runs before callMain
    async prepareSaves() {
        const id = this.computeSaveIdentity();
        let picked;
        try {
            picked = createSaveStore(this.config);
        } catch (e) {
            console.warn("[EJS SAVES] " + e.message + ", saves are kept for this visit only");
            picked = { mode: "none", store: new EJS_MemorySaveStore(), signedIn: false, notice: null, error: e.message };
        }
        this.saveStoreInfo = picked;
        const sync = new EJS_SaveSync({
            store: picked.store,
            scope: { kind: "save", game: id.key, account: id.account },
            fs: this.gameManager.saveFolderFS(id.dir),
            onError: (e, failures) => {
                console.warn("[EJS SAVES] " + e.message);
                sync.hadError = true;
                if (failures === 1) this.frontend.displayMessage(this.frontend.localization("Saves couldn't be stored, retrying") + ": " + e.message, 6000, undefined, "error");
            },
            onStored: () => {
                if (!sync.hadError) return;
                sync.hadError = false;
                this.frontend.displayMessage(this.frontend.localization("Saves stored"), 3000, undefined, "success");
            }
        });
        this.gameManager.writeFile(id.dir + "/.keep", new Uint8Array(0));
        this.gameManager.FS.unlink(id.dir + "/.keep");
        let ok = true;
        try {
            const got = await sync.pull();
            if (picked.mode === "local" && got.files === 0) await this.restoreLegacySaves(id);
            if (this.debug) console.log("[EJS SAVES] " + picked.mode + " store: " + got.files + " file(s), " + got.bytes + " bytes loaded");
        } catch (e) {
            ok = false;
            console.warn("[EJS SAVES] Could not load saves", e);
            this.saveLoadError = e.message;
        }
        try {
            id.moved = this.gameManager.prepareSaveDir(id, this.fileName);
        } catch (e) {
            console.warn("[EJS SAVES] Could not set up the save folder", e);
            id.moved = [];
        }
        this.gameManager.saveSessionStart = Date.now();
        this.saveIdentityInfo = id;
        this.stateSlots = new EJS_StateSlots(picked.store, { game: id.key, account: id.account }, {
            core: this.getCore(),
            game: (typeof this.config.gameName === "string" && this.config.gameName) || this.fileName
        });
        // A failed load must not overwrite the stored saves with this session's new ones
        if (ok) {
            this.saveSync = sync;
            sync.start();
        }
        await this.prepareDiskWrites(picked, id);
        if (this.debug) console.log("[EJS SAVES] " + id.dir + " (" + id.source + ")" + (id.moved.length ? ", moved " + id.moved.join(", ") : ""));
    }
    noteBiosPath(path) {
        if (!this.biosFsPaths) this.biosFsPaths = new Set();
        this.biosFsPaths.add(path.replace(/\/+/g, "/"));
    }
    // EJS_biosUrl: one URL/File or a list of them
    async downloadBios() {
        const list = Array.isArray(this.config.biosUrl) ? this.config.biosUrl : [this.config.biosUrl];
        for (const url of list) await this.download(url, this.downloadType.bios);
    }
    biosContext() {
        const name = String(this.fileName || (this.stream && this.stream.boot) || this.config.gameUrl || "");
        const core = this.getCore();
        const disc = (/\.m3u$/i.test(name.split(/[?#]/)[0]) ? this.playlistHasDisc(name) : BIOS.isDiscName(name)) || (core === "puae" && this.needsThreads("puae"));
        const where = name + " " + String(this.preGetSetting("puae_model_cd") || "") + " " + String(this.preGetSetting("puae_model") || "") + " " + String((this.hostRom && this.hostRom.model) || "");
        const boot = this.stream && this.stream.files.find((f) => f.path === this.stream.boot);
        const cdtv = /cdtv/i.test(where) || !!(boot && /cdtv/i.test(decodeURIComponent(boot.url)));
        const ext = name.split(/[?#]/)[0].split(".").pop().toLowerCase();
        return { disc, cdtv, ext };
    }
    // An m3u counts as a disc game only when it lists disc images (floppy sets use m3u too)
    playlistHasDisc(name) {
        const isDisc = (p) => BIOS.isDiscName(p) && !/\.m3u$/i.test(p.split(/[?#]/)[0]);
        if (this.stream && Array.isArray(this.stream.files) && this.stream.files.length) {
            return this.stream.files.some((f) => f.path !== this.stream.boot && isDisc(String(f.path || "")));
        }
        try {
            const FS = this.gameManager && this.gameManager.FS;
            const text = new TextDecoder().decode(FS.readFile(name.split(/[?#]/)[0].split("/").pop()));
            const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
            if (lines.length) return lines.some((l) => isDisc(l.split("|")[0]));
        } catch (e) {
            if (this.debug) console.warn("[EJS BIOS] Can't read playlist " + name, e);
        }
        return true;
    }
    /**
     * Identify the BIOS files written to "/" (md5), give them the names the core reads and stop with a
     * "BIOS missing" message when the game can't run without one. Returns false when the game must not start.
     */
    async checkBios() {
        const core = this.getCore();
        if (this.config.biosCheck === false || !BIOS.CORES[core]) return true;
        const FS = this.gameManager.FS;
        const root = this.biosRoot();
        if (root !== "/") this.moveBiosToRoot(root);
        const files = [];
        for (const p of this.biosFsPaths || []) {
            try {
                if (!p.startsWith(root) || !FS.isFile(FS.lookupPath(p).node.mode)) continue;
                files.push({ path: p.slice(root.length), ...BIOS.identify(FS.readFile(p)) });
            } catch (e) {
                if (this.debug) console.warn("[EJS BIOS] Can't read " + p, e);
            }
        }
        let plan = BIOS.planBios(core, files, this.biosContext());
        // The host's other firmware files for this platform, before falling back to a free BIOS
        if (plan.status === "missing" && this.hostProfile && this.hostProfile.firmware && !this.hostFirmwareTried) {
            this.hostFirmwareTried = true;
            let urls = [];
            try {
                urls = await this.hostProfile.firmware(this.config, this.hostRom);
            } catch (e) {
                console.warn("[EJS BIOS] Could not list the host's firmware:", e.message);
            }
            const before = new Set(this.biosFsPaths || []);
            for (const url of urls) {
                try {
                    await this.download(url, this.downloadType.bios);
                } catch (e) {
                    console.warn("[EJS BIOS] Could not load " + url, e);
                }
            }
            // Only what the game's BIOS rule takes; other models' BIOS in the same folder confuse some cores
            if (root !== "/") this.moveBiosToRoot(root);
            const added = [];
            for (const p of this.biosFsPaths || []) {
                if (before.has(p) || !p.startsWith(root)) continue;
                try {
                    added.push({ path: p.slice(root.length), ...BIOS.identify(FS.readFile(p)) });
                } catch (e) {}
            }
            for (const rel of BIOS.unneededBios(core, files.concat(added), this.biosContext())) {
                if (!added.some((f) => f.path === rel)) continue;
                try {
                    FS.unlink(root + rel);
                } catch (e) {}
                this.biosFsPaths.delete(root + rel);
            }
            if (urls.length) return this.checkBios();
        }
        const free = BIOS.FREE[core];
        let freeError = null;
        if (plan.status === "missing" && free && this.config.freeBios !== false && plan.missing.includes(free.as)) {
            try {
                const bytes = await this.loadFreeBios(free);
                const p = root + free.as;
                this.makeStreamDirs(p.slice(1));
                FS.writeFile(p, bytes);
                this.noteBiosPath(p);
                files.push({ path: free.as, ...BIOS.identify(bytes) });
                plan = BIOS.planBios(core, files, this.biosContext());
            } catch (e) {
                freeError = e.message;
                console.warn("[EJS BIOS] Free BIOS " + free.name + " not loaded: " + e.message);
            }
        }
        try {
            this.applyBiosPlan(plan, root);
        } catch (e) {
            console.warn("[EJS BIOS] Could not rename BIOS files", e);
        }
        const sw = hleSwitch(core);
        if (sw && this.preGetSetting(sw.key) === sw.hle) plan = forceBuiltin(plan);
        this.biosStatus = { core, ...plan, files: files.map((f) => ({ path: f.path, md5: f.md5, name: f.name || null, desc: f.desc || null, known: f.known })) };
        this.biosStatus.region = regionCheck(core, plan, this.biosRegions(), this.biosContext());
        this.biosStatus.summary = biosSummary(this.biosStatus).text;
        for (const f of files) console.log("[EJS BIOS] " + f.path + " md5 " + f.md5 + (f.known ? " = " + f.desc : f.kind ? " = " + f.desc : " (not in the list)"));
        for (const u of plan.used) console.log("[EJS BIOS] /" + u.slot + " ← " + u.from + " (" + u.how + ")");
        if (plan.status === "missing") {
            console.warn("[EmulatorStream] BIOS missing for " + core + ". " + BIOS.missingText(core, plan) + ". Expected: " +
                plan.missing.map((n) => BIOS.describeSlot(core, n)).join(", ") + ". Give them through EJS_biosUrl (a file, zip or list) " +
                "or a manifest file with role \"bios\". See docs/bios.md." + (freeError ? " The free " + free.name + " could not be used: " + freeError + "." : ""));
            this.callEvent("bios", this.biosStatus);
            this.startGameError(["BIOS missing", BIOS.missingText(core, plan)]);
            this.frontend.showBiosMissing();
            return false;
        }
        if (this.biosStatus.region) {
            console.warn("[EJS BIOS] " + this.biosStatus.region.text);
            this.frontend.displayMessage(this.biosStatus.region.text, 7000);
        }
        if (plan.status === "unverified") {
            const u = plan.used.find((x) => x.how === "unverified");
            this.frontend.displayMessage(this.frontend.localization("BIOS not recognised, trying it anyway") + ": " + u.from + " (md5 " + u.md5.slice(0, 8) + "…)", 6000);
        }
        if (plan.status === "free" && free && plan.used.some((u) => u.from === free.as)) {
            this.frontend.displayMessage(this.frontend.localization("No BIOS given, using the free") + " " + plan.freeBios, 4000);
        }
        if (this.debug) console.log("[EJS BIOS] " + core + ": " + plan.status + (plan.status === "builtin" ? " (" + plan.builtin + ")" : "") + (plan.status === "free" ? " (" + plan.freeBios + ")" : ""));
        this.callEvent("bios", this.biosStatus);
        return true;
    }
    // A free BIOS from data/bios/ (or EJS_filePaths), checked against its pinned md5
    async loadFreeBios(free) {
        const name = free.file.split("/").pop();
        const url = (this.config.filePaths && typeof this.config.filePaths[name] === "string") ? this.config.filePaths[name] : this.config.dataPath + free.file;
        const res = await fetch(url);
        if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const hash = BIOS.md5(bytes);
        if (hash !== free.md5) throw new Error(name + " has md5 " + hash + ", expected " + free.md5);
        return bytes;
    }
    // Folder the core reads BIOS files from: "/" unless the host sends files into RetroArch's system folder
    // (EJS_externalFiles) and points system_directory there, as RomM does
    biosRoot() {
        const sys = "/home/web_user/retroarch/userdata/system/";
        const ext = this.config.externalFiles;
        if (ext && typeof ext === "object" && Object.keys(ext).some((k) => k.startsWith(sys))) return sys;
        return "/";
    }
    // BIOS files we wrote to "/" go next to the host's, and the host's become known BIOS paths
    moveBiosToRoot(root) {
        const FS = this.gameManager.FS;
        if (!this.biosFsPaths) this.biosFsPaths = new Set();
        for (const p of [...this.biosFsPaths]) {
            if (p.startsWith(root)) continue;
            try {
                const to = root + p.replace(/^\/+/, "");
                if (!FS.analyzePath(to).exists) {
                    this.makeStreamDirs(to.slice(1));
                    FS.writeFile(to, FS.readFile(p));
                }
                this.biosFsPaths.delete(p);
                this.biosFsPaths.add(to);
            } catch (e) {
                if (this.debug) console.warn("[EJS BIOS] Can't copy " + p + " to " + root, e);
            }
        }
        const walk = (dir) => {
            let names = [];
            try {
                names = FS.readdir(dir);
            } catch (e) {
                return;
            }
            for (const n of names) {
                if (n === "." || n === "..") continue;
                const p = dir + n;
                const mode = FS.lookupPath(p).node.mode;
                if (FS.isDir(mode)) walk(p + "/");
                else if (FS.isFile(mode)) this.biosFsPaths.add(p);
            }
        };
        walk(root);
    }
    applyBiosPlan(plan, root = "/") {
        const FS = this.gameManager.FS;
        const abs = (p) => root + p;
        for (const p of plan.drop || []) {
            try {
                FS.unlink(abs(p));
            } catch (e) {}
            this.biosFsPaths.delete(abs(p));
            console.log("[EJS BIOS] " + p + " not used for this game, removed");
        }
        // Two passes so a file can move into a name another file is leaving
        const temp = plan.moves.map((m, i) => {
            const t = root + ".ejs-bios-" + i;
            FS.rename(abs(m.from), t);
            this.biosFsPaths.delete(abs(m.from));
            return t;
        });
        plan.moves.forEach((m, i) => {
            this.makeStreamDirs(abs(m.to).slice(1));
            if (FS.analyzePath(abs(m.to)).exists) FS.unlink(abs(m.to));
            FS.rename(temp[i], abs(m.to));
            this.noteBiosPath(abs(m.to));
        });
        for (const c of plan.copies) {
            if (FS.analyzePath(abs(c.to)).exists) continue;
            this.makeStreamDirs(abs(c.to).slice(1));
            FS.writeFile(abs(c.to), FS.readFile(abs(c.from)));
            this.noteBiosPath(abs(c.to));
        }
    }
    biosInfo() {
        return this.biosStatus || null;
    }
    // Opens the BIOS panel (false when this core has no BIOS list or the menu isn't built yet)
    biosPanel() {
        if (!this.frontend || !this.frontend.showBiosPanel) return false;
        return this.frontend.showBiosPanel();
    }
    // Game regions for the BIOS region check: EJS_gameRegion ("E", "U", "J", "EU"…) or the file name's tags
    biosRegions() {
        const r = this.config.gameRegion;
        if (typeof r === "string" && r.trim()) return new Set(r.toUpperCase().replace(/[^EUJW]/g, "").replace("W", "EUJ").split(""));
        const names = [this.fileName, this.stream && this.stream.boot, this.stream && this.stream.manifest && this.stream.manifest.title, this.config.gameName];
        for (const n of names) {
            const got = gameRegions(n);
            if (got.size) return got;
        }
        return new Set();
    }
    // The core's "built-in BIOS" option, null when the core has none: { option, value }
    biosChoice() {
        const sw = hleSwitch(this.getCore());
        if (!sw) return null;
        return { option: sw, value: this.preGetSetting(sw.key) || sw.real };
    }
    // Takes effect at the next start, like the core option it sets
    setBiosChoice(builtin) {
        const sw = hleSwitch(this.getCore());
        if (!sw) return false;
        const v = builtin ? sw.hle : sw.real;
        if (this.frontend.changeSettingOption) this.frontend.changeSettingOption(sw.key, v);
        this.menuOptionChanged(sw.key, v);
        if (this.biosStatus) {
            this.biosStatus.choiceAfterRestart = builtin ? "builtin" : "real";
            this.callEvent("bios", this.biosStatus);
        }
        return true;
    }
    // RetroAchievements (cheevos.js); null when the host gives no proxy or turns it off
    createCheevos() {
        const c = this.config;
        if (c.achievements === false || typeof c.raProxy !== "string" || !c.raProxy) return null;
        const account = pickAccount(c, this.cheevosStorage());
        return new EJS_Cheevos({
            proxy: new URL(c.raProxy, location.href).toString(),
            user: account.user,
            token: account.token,
            source: account.source,
            canSignIn: account.canSignIn,
            getAccount: typeof c.raAccount === "function" ? c.raAccount : null,
            hash: c.raHash,
            manifest: () => (this.stream ? this.stream.manifest : null),
            hardcore: hardcoreWanted(c),
            badges: c.raBadges !== false,
            onEvent: (e) => this.callEvent("achievement", e)
        });
    }
    cheevosStorage() {
        try {
            return (window.localStorage && !this.config.disableLocalStorage) ? window.localStorage : null;
        } catch (e) {
            return null;
        }
    }
    cheevosInfo() {
        if (!this.cheevos) return null;
        const c = this.cheevos;
        return {
            configured: c.configured, user: c.user, source: c.source, canSignIn: c.canSignIn,
            hardcore: c.hardcoreActive, accountError: c.accountError,
            requests: c.requests, events: c.events.slice()
        };
    }
    hardcoreActive() {
        return !!(this.cheevos && this.cheevos.hardcoreActive);
    }
    // True (with a notice) when hardcore mode forbids this action; keys are in cheevos.js HARDCORE_BLOCKS
    hardcoreBlocks(what, quiet) {
        if (!this.hardcoreActive()) return false;
        if (!quiet && this.frontend) {
            this.frontend.displayMessage(HARDCORE_BLOCKS[what] || what, 3000, ": " + this.frontend.localization("not allowed in hardcore mode"), "error");
        }
        if (this.debug) console.log("[EJS CHEEVOS] Hardcore blocked " + what);
        return true;
    }
    /**
     * Player sign-in from the menu: the password goes once through the proxy for a token, only user + token are kept.
     * Achievements turn on the next time the game loads (the core reads the account at start).
     */
    async cheevosSignIn(user, password) {
        const c = this.cheevos;
        const storage = this.cheevosStorage();
        if (!c || !c.canSignIn || !storage) throw new Error("Sign-in is not available on this site");
        const got = await EJS_Cheevos.login({ proxy: c.proxy, user, password });
        storeAccount(storage, got);
        this.callEvent("cheevosAccount", { signedIn: true, user: got.user });
        return got;
    }
    cheevosSignOut() {
        const c = this.cheevos;
        const storage = this.cheevosStorage();
        if (!c || !c.canSignIn || !storage) return false;
        forgetAccount(storage);
        this.callEvent("cheevosAccount", { signedIn: false });
        return true;
    }
    // Stores saves/auto state, then reloads the page (used after sign-in/out)
    async reloadPage() {
        try {
            if (this.started && !this.failedToStart) {
                this.gameManager.saveSaveFiles();
                const auto = this.saveAutoState("exit");
                const waits = [auto, this.saveSync ? this.saveSync.finish() : null].filter(Boolean);
                await Promise.race([Promise.allSettled(waits), new Promise((r) => setTimeout(r, 5000))]);
            }
        } catch (e) {
            console.warn("[EJS] Could not store saves before reload", e);
        }
        location.reload();
    }
    hookDiskLoad(lf, fsPath) {
        lf.mountPath = fsPath;
        lf.onLoad = () => {
            if (this.diskOverlays) this.diskOverlays.loaded(fsPath);
        };
    }
    // Disk images the game may write (on-demand disks + disks loaded whole into MEMFS): [{ path, bytes, version, setBytes }]
    writableDisks() {
        const FS = this.gameManager.FS;
        const isDisk = (p) => CONSTS.diskImageExtensions.includes(p.split(".").pop().toLowerCase());
        const out = [];
        const mounted = new Set();
        for (const sf of this.streamFiles || []) {
            if (sf.mountPath) mounted.add("/" + sf.mountPath);
            if (!(sf instanceof EJS_LazyFile) || !sf.mountPath || !isDisk(sf.mountPath)) continue;
            out.push({ path: sf.mountPath, bytes: () => sf.bytes, version: () => sf.version, setBytes: (b) => sf.replaceBytes(b) });
        }
        const skip = new Set(["dev", "proc", "home", "tmp", "data", "shader"].concat(Object.values(CONSTS.biosSubdir), [...(this.coreSystemDirs || [])]));
        const bios = this.biosFsPaths || new Set();
        const walk = (dir, depth) => {
            let names = [];
            try {
                names = FS.readdir(dir);
            } catch (e) {
                return;
            }
            for (const n of names) {
                if (n === "." || n === ".." || (depth === 0 && skip.has(n))) continue;
                const p = (dir === "/" ? "" : dir) + "/" + n;
                let node;
                try {
                    node = FS.lookupPath(p).node;
                } catch (e) {
                    continue;
                }
                if (FS.isDir(node.mode)) {
                    if (depth < 4) walk(p, depth + 1);
                    continue;
                }
                // Streamed files have no contents (read-only, or tracked above)
                if (!FS.isFile(node.mode) || mounted.has(p) || bios.has(p) || !isDisk(n) || !node.contents) continue;
                const cur = () => {
                    try {
                        return FS.lookupPath(p).node;
                    } catch (e) {
                        return null;
                    }
                };
                out.push({
                    path: p.slice(1),
                    bytes: () => {
                        const nd = cur();
                        return nd && nd.contents ? nd.contents.subarray(0, nd.usedBytes) : null;
                    },
                    version: () => {
                        const nd = cur();
                        return nd ? nd.usedBytes + ":" + (nd.timestamp || +nd.mtime || 0) + ":" + (nd.contents ? nd.contents.length : 0) : "gone";
                    },
                    setBytes: (b) => FS.writeFile(p, b)
                });
            }
        };
        walk("/", 0);
        return out;
    }
    // Writes to the game's disks are kept as overlays in the save store (kind "disk"), never sent to the game server
    async prepareDiskWrites(picked, id) {
        if (this.config.saveDisks === false) return;
        let disks;
        try {
            disks = this.writableDisks();
        } catch (e) {
            console.warn("[EJS DISKS] Could not list the game's disks", e);
            return;
        }
        if (!disks.length) return;
        const loc = (t) => this.frontend.localization(t);
        const overlays = new EJS_DiskOverlays({
            onMismatch: (path, why) => {
                console.warn("[EJS DISKS] Saved changes for " + path + " not used: " + why);
                this.frontend.displayMessage(loc("Saved disk changes not used") + " (" + path.split("/").pop() + "): " + loc(why), 6000, undefined, "error");
            },
            onApplied: (path, pages) => {
                if (this.debug) console.log("[EJS DISKS] Saved changes put back on " + path + " (" + pages + " page(s))");
            }
        });
        for (const d of disks) overlays.add(d.path, d);
        const sync = new EJS_SaveSync({
            store: picked.store,
            scope: { kind: "disk", game: id.key, account: id.account },
            fs: overlays.fs(),
            onError: (e, failures) => {
                console.warn("[EJS DISKS] " + e.message);
                if (failures === 1) this.frontend.displayMessage(loc("Disk changes couldn't be stored, retrying") + ": " + e.message, 6000, undefined, "error");
            }
        });
        this.diskOverlays = overlays;
        try {
            const got = await sync.pull();
            if (this.debug) console.log("[EJS DISKS] " + disks.length + " writable disk(s), " + got.files + " saved overlay(s)");
        } catch (e) {
            // The game still runs; this visit's disk writes aren't stored so they can't replace the stored ones
            console.warn("[EJS DISKS] Could not load saved disk changes", e);
            this.diskLoadError = e.message;
            return;
        }
        this.diskSync = sync;
        sync.start();
    }
    /**
     * Cores that keep a disk in their own memory and write it to the file only on eject (px68k, hatari):
     * eject + re-insert the current disk so changes reach the file. Resolves once the overlays are stored.
     */
    writeBackDisks() {
        if (!this.started || !CONSTS.diskWritebackCores.includes(this.getCore())) return this.storeDisks(true);
        try {
            if (this.gameManager.getDiskCount() > 0) this.gameManager.setCurrentDisk(this.gameManager.getCurrentDisk());
        } catch (e) {
            console.warn("[EJS DISKS] Could not write the disk back", e);
        }
        return this.storeDisks(true);
    }
    storeDisks(force) {
        if (!this.diskSync) return Promise.resolve();
        try {
            if (force) this.diskOverlays.invalidate();
            this.diskSync.check();
        } catch (e) {
            console.warn("[EJS DISKS] Could not check the disks", e);
        }
        return this.diskSync.flush(force);
    }
    // This game's files from the old IDBFS save folder: its own folder, or flat/core-folder files named after the boot file
    async restoreLegacySaves(id) {
        const boot = this.fileName;
        const legacy = await readLegacySaves(typeof indexedDB !== "undefined" ? indexedDB : null, (p) => {
            if (p.startsWith(id.dir + "/")) return true;
            if (!p.startsWith(SAVE_ROOT + "/")) return false;
            const parts = p.slice(SAVE_ROOT.length + 1).split("/");
            if (parts.length === 1) return legacySaveNames(parts, boot).length === 1;
            return parts.length === 2 && isSharedSaveFolder(parts[0]) && legacySaveNames([parts[1]], boot).length === 1;
        });
        if (legacy.length) {
            this.gameManager.restoreLegacySaves(legacy);
            if (this.debug) console.log("[EJS SAVES] Restored " + legacy.length + " file(s) from the old save database");
        }
    }
    // Push changed save files to the store (after RetroArch writes them)
    storeSaves() {
        this.storeDisks(false);
        if (!this.saveSync) return;
        try {
            this.saveSync.check();
        } catch (e) {
            console.warn("[EJS SAVES] Could not check save files", e);
        }
    }
    finishSaves() {
        if (this.diskOverlays) this.diskOverlays.invalidate();
        return Promise.all([
            this.saveSync ? this.saveSync.finish() : Promise.resolve(),
            this.diskSync ? this.diskSync.finish() : Promise.resolve()
        ]);
    }
    // Resolves once every changed save file and disk overlay is in the store
    flushSaves() {
        if (this.started) this.gameManager.saveSaveFiles();
        return Promise.all([this.saveSync ? this.saveSync.flush(true) : Promise.resolve(), this.storeDisks(true)]);
    }
    // { mode, signedIn, syncing, loadError, pending, pushed, ... }
    saveStorage() {
        const s = this.saveStoreInfo;
        if (!s) return null;
        const disks = this.diskOverlays ? {
            syncing: !!this.diskSync,
            loadError: this.diskLoadError || null,
            files: this.diskOverlays.status(),
            sync: this.diskSync ? this.diskSync.status() : null
        } : null;
        return Object.assign({ mode: s.mode, signedIn: s.signedIn, syncing: !!this.saveSync, loadError: this.saveLoadError || null, storeError: s.error || null },
            this.saveSync ? this.saveSync.status() : {}, { disks });
    }
    computeSaveIdentity() {
        const s = this.stream;
        let bootSha1 = null, url = this.config.gameUrl;
        if (s) {
            const boot = s.files.find((f) => f.path === s.boot);
            const firstRom = s.files.find((f) => f.role === "rom" && f.sha1);
            bootSha1 = (boot && boot.sha1) || (!boot && firstRom ? firstRom.sha1 : null);
            url = boot ? boot.url : (typeof this.config.gameManifest === "string" ? this.config.gameManifest + "#" + s.boot : null);
        }
        const id = saveIdentity({
            hostKey: this.config.saveKey,
            manifestId: s ? s.id : null,
            gameId: this.config.gameId,
            bootSha1,
            url,
            base: document.baseURI,
            name: (typeof this.config.gameName === "string" && this.config.gameName) || this.fileName,
            account: this.config.saveAccount
        });
        id.moved = [];
        return id;
    }
    // { key, source, kind, account, dir, moved } once the game has started
    saveIdentity() {
        return this.saveIdentityInfo ? Object.assign({}, this.saveIdentityInfo) : null;
    }
    // Every file the game has saved: [{ path, size, mtime, data? }]
    saveFiles(withData) {
        if (!this.gameManager || !this.saveIdentityInfo) return [];
        return this.gameManager.listSaveFiles(withData);
    }
    stateStorageKey() {
        return this.saveIdentityInfo ? stateKey(this.saveIdentityInfo) : this.getBaseFileName() + ".state";
    }
    // Save state slots (statestore.js), kept in the same store as the saves
    currentStateSlot() {
        return slotId(this.getSettingValue("save-state-slot")) || "1";
    }
    // Small picture of the game screen for a state: { data, type, width, height } or null
    async captureStateThumbnail(timeoutMs = 1000) {
        if (typeof document === "undefined" || document.visibilityState === "hidden") return null;
        // The core's own frame (needs the main loop running); the WebGL canvas can read back blank
        const grab = (source) => Promise.race([
            new Promise((resolve) => this.screenshot((b) => resolve(b), source, "png", 1)),
            new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))
        ]);
        try {
            let blob = this.paused ? null : await grab("retroarch");
            if (!blob || !blob.size) blob = await grab("canvas");
            if (!blob || !blob.size) return null;
            const bmp = await createImageBitmap(blob);
            const scale = Math.min(1, STATE_THUMB_W / bmp.width, STATE_THUMB_H / bmp.height);
            const w = Math.max(1, Math.round(bmp.width * scale));
            const h = Math.max(1, Math.round(bmp.height * scale));
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            const ctx = c.getContext("2d", { alpha: false });
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(bmp, 0, 0, w, h);
            bmp.close();
            let out = await new Promise((resolve) => c.toBlob(resolve, "image/webp", 0.8));
            if (!out || out.type !== "image/webp") out = await new Promise((resolve) => c.toBlob(resolve, "image/jpeg", 0.8));
            if (!out) return null;
            return { data: new Uint8Array(await out.arrayBuffer()), type: out.type, width: w, height: h };
        } catch (e) {
            if (this.debug) console.warn("[EJS STATES] No thumbnail", e);
            return null;
        }
    }
    // The single browser state upstream kept per game is copied to slot 1 (once, when slot 1 is empty). The original
    // stays, so going back to stock EmulatorJS still finds it.
    adoptBrowserState() {
        if (this.browserStateAdopted) return this.browserStateAdopted;
        this.browserStateAdopted = (async () => {
            // Hosts that sync states themselves still read the browser state (e.g. RomM's "load latest state")
            if (this.hostProfile && this.hostProfile.ownSaves) return false;
            if (!this.stateSlots || !this.storage || !this.storage.states || !this.saveInBrowserSupported()) return false;
            const keys = [this.stateStorageKey(), this.getBaseFileName() + ".state"];
            for (const key of keys) {
                const mark = "EmulatorStream-adopted-state:" + key;
                if (adoptedMark(mark)) continue;
                let old;
                try {
                    old = await this.storage.states.get(key);
                } catch (e) {
                    old = null;
                }
                if (!old || !old.length) continue;
                if (!(await this.stateSlots.load("1"))) {
                    await this.stateSlots.save("1", old instanceof Uint8Array ? old : new Uint8Array(old), null);
                    if (this.debug) console.log("[EJS STATES] Browser state " + key + " copied to slot 1");
                }
                adoptedMark(mark, true);
                return true;
            }
            return false;
        })().catch((e) => {
            console.warn("[EJS STATES] Could not move the old browser state", e);
            return false;
        });
        return this.browserStateAdopted;
    }
    /**
     * Saves the running game into a slot ("1"-"9", "auto"; default = the current slot).
     * → the slot's meta, or false. opts: { quiet, thumbnail: false }
     */
    async saveStateToSlot(slot, opts = {}) {
        const id = slotId(slot == null ? this.currentStateSlot() : slot);
        const loc = (t) => this.frontend.localization(t);
        if (!id || !this.stateSlots || !this.started) return false;
        let state;
        try {
            state = this.gameManager.getState();
        } catch (e) {
            if (!opts.quiet) this.frontend.displayMessage("FAILED TO SAVE STATE", undefined, undefined, "error");
            return false;
        }
        if (!state || !state.length) {
            if (!opts.quiet) this.frontend.displayMessage("FAILED TO SAVE STATE", undefined, undefined, "error");
            return false;
        }
        state = state.slice();
        const thumb = opts.thumbnail === false ? null : (opts.thumbnail && opts.thumbnail.data ? opts.thumbnail : await this.captureStateThumbnail(opts.thumbnailTimeout));
        let meta;
        try {
            meta = await this.stateSlots.save(id, state, thumb);
        } catch (e) {
            console.warn("[EJS STATES] Could not store the state", e);
            if (!opts.quiet) this.frontend.displayMessage(loc("FAILED TO SAVE STATE") + ": " + e.message, 5000, undefined, "error");
            return false;
        }
        if (!opts.quiet) {
            if (id === "auto") this.frontend.displayMessage("SAVED AUTO STATE", undefined, undefined, "success");
            else this.frontend.displayMessage("SAVED STATE TO SLOT", undefined, " " + id, "success");
        }
        this.callEvent("stateSaved", Object.assign({}, meta));
        return meta;
    }
    // Loads a slot into the running game → true / false. opts: { quiet }
    async loadStateFromSlot(slot, opts = {}) {
        const id = slotId(slot == null ? this.currentStateSlot() : slot);
        const loc = (t) => this.frontend.localization(t);
        if (!id || !this.stateSlots || !this.started) return false;
        if (this.hardcoreBlocks("loadState", opts.quiet)) return false;
        if (id === "1") await this.adoptBrowserState();
        let data;
        try {
            data = await this.stateSlots.load(id);
        } catch (e) {
            console.warn("[EJS STATES] Could not load the state", e);
            if (!opts.quiet) this.frontend.displayMessage(loc("FAILED TO LOAD STATE") + ": " + e.message, 5000, undefined, "error");
            return false;
        }
        if (!data || !data.length) {
            if (!opts.quiet) this.frontend.displayMessage(id === "auto" ? "NO AUTO STATE SAVED" : "NO STATE IN SLOT", undefined, id === "auto" ? undefined : " " + id, "error");
            return false;
        }
        this.gameManager.loadState(data);
        if (!opts.quiet) {
            if (id === "auto") this.frontend.displayMessage("LOADED AUTO STATE", undefined, undefined, "success");
            else this.frontend.displayMessage("LOADED STATE FROM SLOT", undefined, " " + id, "success");
        }
        this.callEvent("stateLoaded", { slot: id });
        return true;
    }
    // [{ slot, time, size, core, game, thumb, thumbType, width, height }], newest first
    async listStates() {
        if (!this.stateSlots) return [];
        await this.adoptBrowserState();
        return this.stateSlots.list();
    }
    // Thumbnail of a slot as a Blob, or null
    async stateThumbnail(slot) {
        if (!this.stateSlots || !slotId(slot)) return null;
        const t = await this.stateSlots.thumbnail(slot);
        return t ? new Blob([t.data], { type: t.type }) : null;
    }
    async deleteState(slot) {
        if (!this.stateSlots || !slotId(slot)) return false;
        return this.stateSlots.remove(slot);
    }
    // Every setting in the menu: [{ id, title, group, info, value, default, changed, restart, values }]
    settingsInfo() {
        return (this.frontend && this.frontend.settingsInfo) ? this.frontend.settingsInfo() : [];
    }
    // One setting back to its default → true when the setting exists
    resetSetting(id) {
        return !!(this.frontend && this.frontend.resetSetting && this.frontend.resetSetting(id));
    }
    // Every setting (no group), or one group by title or path ("Core Options › Video") → reset ids
    resetSettings(group) {
        return (this.frontend && this.frontend.resetSettings) ? this.frontend.resetSettings(group) : [];
    }
    // Fills the settings search box and returns the matching ids, best first
    searchSettings(query) {
        return (this.frontend && this.frontend.settingsSearch) ? this.frontend.settingsSearch(query) : [];
    }
    // Starts again so restart-only settings apply: EJS_onRestart(settings) when given, else reloads the page
    restartForSettings() {
        this.saveSettings();
        const ids = (this.settingsInfo() || []).filter((s) => s.restart && s.changed).map((s) => s.id);
        this.callEvent("restart", { settings: ids });
        if (typeof this.config.onRestart === "function") {
            this.config.onRestart({ settings: ids });
            return "host";
        }
        if (typeof window !== "undefined" && window.location) window.location.reload();
        return "reload";
    }
    /** Change the host theme at runtime (preset name or theme object, like EJS_theme) → themeInfo() */
    setTheme(theme) {
        this.config.theme = theme;
        return this.frontend.applyTheme();
    }
    /** Theme in use: preset, CSS values, logo, menu size, reduced motion, high contrast, player choices, warnings */
    themeInfo() {
        return this.frontend.themeInfo();
    }
    /** Player UI choices kept in this browser: { theme, scale, motion, contrast }; "auto" clears one */
    uiPrefs() {
        return { ...this.frontend.loadUiPrefs() };
    }
    setUiPrefs(prefs) {
        return this.frontend.setUiPrefs(prefs || {});
    }
    /** Open the menu bar for keyboard/gamepad use (pauses the game) → true when open */
    openMenu() {
        return this.frontend.menuNav ? this.frontend.menuNav.open("api") : false;
    }
    closeMenu() {
        return this.frontend.menuNav ? this.frontend.menuNav.close() : false;
    }
    /** { open, source, menuKey, padMenu } */
    menuInfo() {
        return this.frontend.menuNav ? this.frontend.menuNav.info() : { open: false, source: null, menuKey: null, padMenu: false };
    }
    // { show, reason } for the save state browser (statebrowser.js)
    stateBrowserInfo() {
        return browserAvailable({
            slots: !!this.stateSlots,
            ownSaves: !!(this.hostProfile && this.hostProfile.ownSaves),
            netplay: !!this.isNetplay,
            setting: this.config.stateBrowser
        });
    }
    // Opens the save state browser → true when shown. opts: { importFile: File }
    openStateBrowser(opts = {}) {
        if (!this.started || !this.frontend || !this.frontend.showStateBrowser || !this.stateBrowserInfo().show) return false;
        this.frontend.showStateBrowser(opts);
        return true;
    }
    // Raw state bytes of a slot, or null
    async stateData(slot) {
        if (!this.stateSlots || !slotId(slot)) return null;
        return this.stateSlots.load(slot);
    }
    // Stores an uploaded state (bytes, File or Blob) in a slot "1"-"9" → the slot's meta, or false
    async importState(slot, file) {
        const id = slotId(slot);
        if (!id || id === "auto" || !this.stateSlots) return false;
        const problem = file instanceof Uint8Array ? (file.length ? null : "The file is empty") : importProblem(file);
        if (problem) throw new Error(problem);
        const data = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
        const meta = await this.stateSlots.save(id, data, null);
        this.callEvent("stateSaved", Object.assign({ imported: true }, meta));
        return meta;
    }
    // Starts a download of a slot's state file → true when there was one
    async downloadState(slot) {
        const data = await this.stateData(slot);
        if (!data || !data.length) return false;
        const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
        const a = this.createElement("a");
        a.href = url;
        a.download = stateFileName(this.getBaseFileName(), slotId(slot));
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        return true;
    }
    // The slot used by Save/Load State, quick save/load and the hotkeys
    setCurrentStateSlot(slot) {
        const id = slotId(slot);
        if (!id || id === "auto") return false;
        if (this.frontend.changeSettingOption) this.frontend.changeSettingOption("save-state-slot", id);
        else this.allSettings["save-state-slot"] = id;
        this.saveSettings();
        return true;
    }
    autoStateEnabled() {
        if (this.hostProfile && this.hostProfile.ownSaves) return false;
        const v = this.getSettingValue("save-state-auto");
        if (v === "enabled" || v === "disabled") return v === "enabled";
        return this.config.autoSaveState === true;
    }
    // Keeps the "auto" slot on exit / tab hidden (opt-in). The state is read now; storing finishes in the background.
    saveAutoState(reason) {
        if (!this.autoStateEnabled() || !this.started || this.failedToStart || this.isNetplay || !this.stateSlots) return null;
        const now = Date.now();
        if (reason !== "exit" && this.lastAutoState && now - this.lastAutoState < AUTO_STATE_MIN_MS) return null;
        this.lastAutoState = now;
        let state;
        try {
            state = this.gameManager.getState();
        } catch (e) {
            return null;
        }
        if (!state || !state.length) return null;
        state = state.slice();
        const thumb = this.lastAutoThumb || null;
        const p = this.stateSlots.save("auto", state, thumb).then((meta) => {
            if (this.debug) console.log("[EJS STATES] Auto state stored (" + reason + ", " + meta.size + " bytes)");
            return meta;
        }).catch((e) => {
            console.warn("[EJS STATES] Could not store the auto state", e);
            return null;
        });
        this.pendingAutoState = p;
        return p;
    }
    // A thumbnail for the auto state is taken every so often while playing, because none can be taken on exit
    startAutoStateThumbnails() {
        if (this.autoThumbTimer) return;
        const grab = async () => {
            if (!this.autoStateEnabled() || !this.started || this.paused) return;
            const t = await this.captureStateThumbnail(500);
            if (t) this.lastAutoThumb = t;
        };
        this.autoThumbTimer = setInterval(grab, AUTO_THUMB_MS);
        setTimeout(grab, 3000);
    }
    // On start: load the auto state when auto-save is on and the host didn't give a start state
    async resumeAutoState() {
        if (!this.autoStateEnabled() || this.config.loadState || this.isNetplay || !this.stateSlots) return false;
        if (this.hardcoreBlocks("loadState", true)) return false;
        let data;
        try {
            data = await this.stateSlots.load("auto");
        } catch (e) {
            return false;
        }
        if (!data || !data.length) return false;
        await new Promise((r) => setTimeout(r, 10));
        this.gameManager.loadState(data);
        this.frontend.displayMessage("RESUMED FROM AUTO STATE", 3000, undefined, "success");
        this.callEvent("stateLoaded", { slot: "auto", resumed: true });
        return true;
    }
    // Host IWAD list: EJS_doomIwads > manifest doomIwads > host profile
    async doomIwadList() {
        if (this.config.doomIwads && typeof this.config.doomIwads === "object") return this.config.doomIwads;
        const m = this.stream && this.stream.manifest;
        if (m && m.doomIwads && typeof m.doomIwads === "object") return m.doomIwads;
        const p = this.hostProfile;
        if (p && p.doomIwads) {
            try {
                return (await p.doomIwads(this.config, this.hostRom)) || {};
            } catch (e) {
                console.warn("[EJS DOOM] Could not list the host's IWADs:", e.message);
            }
        }
        return {};
    }
    // IWADs already on the file system outside the game: the IWAD slot and host firmware
    localIwads(skip) {
        const FS = this.gameManager.FS;
        const root = this.biosRoot();
        const paths = new Set([...(this.biosFsPaths || [])]);
        for (const dir of [root + "prboom/", root, "/prboom/"]) {
            let names = [];
            try { names = FS.readdir(dir); } catch (e) { continue; }
            for (const n of names) if (/\.(wad|iwad)$/i.test(n)) paths.add(dir + n);
        }
        const out = [];
        for (const p of paths) {
            if (skip.has(p) || !/\.(wad|iwad)$/i.test(p)) continue;
            try {
                if (!FS.isFile(FS.lookupPath(p).node.mode)) continue;
                const bytes = FS.readFile(p);
                if (String.fromCharCode(...bytes.subarray(0, 4)) === "IWAD") out.push({ path: p, bytes });
            } catch (e) {}
        }
        return out;
    }
    // Textures + flats of host IWADs read by Range (header, directory, TEXTURE1/2), so nothing big is fetched
    async fetchIwadInventories(urls) {
        const out = {};
        const range = async (url, from, len) => {
            const res = await fetch(url, { headers: { Range: "bytes=" + from + "-" + (from + len - 1) } });
            if (res.status !== 206) throw new Error("no Range support (HTTP " + res.status + ")");
            return new Uint8Array(await res.arrayBuffer());
        };
        for (const [kind, url] of Object.entries(urls)) {
            try {
                const head = WADINFO.wadHeader(await range(url, 0, 12));
                if (!head || head.type !== "IWAD") continue;
                const lumps = WADINFO.wadDirectory(await range(url, head.dirOffset, head.count * 16), head.count);
                const tex = {};
                for (const l of lumps) if ((l.name === "TEXTURE1" || l.name === "TEXTURE2") && l.size > 0) tex[l.name] = await range(url, l.offset, l.size);
                out[kind] = WADINFO.inventoryFromParts(lumps, tex, kind);
                if (this.debug) console.log("[EJS DOOM] Read the " + kind + " IWAD's textures by Range");
            } catch (e) {
                console.warn("[EJS DOOM] Can't look inside the " + kind + " IWAD: " + e.message);
            }
        }
        return out;
    }
    // Fetch a host IWAD (a .wad or an archive holding one) into prboom/; returns its path or null
    async fetchDoomIwad(iwad) {
        const before = new Set(this.biosFsPaths || []);
        await this.download(iwad.url, this.downloadType.bios);
        const FS = this.gameManager.FS;
        const added = [...(this.biosFsPaths || [])].filter((p) => !before.has(p) && /\.(wad|iwad)$/i.test(p));
        const iwads = added.filter((p) => {
            try { return String.fromCharCode(...FS.readFile(p).subarray(0, 4)) === "IWAD"; } catch (e) { return false; }
        });
        return iwads.find((p) => DOOMBOOT.iwadKind(p, null) === iwad.kind) || iwads[0] || null;
    }
    // Sound fonts given with the IWADs (EJS_biosUrl, host firmware) go where UZDoom's FluidSynth looks for them
    placeDoomSoundfonts() {
        const FS = this.gameManager.FS;
        const root = this.biosRoot();
        const paths = new Set([...(this.biosFsPaths || [])]);
        for (const dir of [root + "prboom/", root, "/prboom/"]) {
            let names = [];
            try { names = FS.readdir(dir); } catch (e) { continue; }
            for (const n of names) if (/\.sf[23]$/i.test(n)) paths.add(dir + n);
        }
        const placed = [];
        for (const p of paths) {
            if (!/\.sf[23]$/i.test(p) || p.startsWith("/uzdoom/")) continue;
            try {
                if (!FS.isFile(FS.lookupPath(p).node.mode)) continue;
                const to = "/uzdoom/soundfonts/" + p.slice(p.lastIndexOf("/") + 1);
                this.gameManager.writeFile(to, FS.readFile(p));
                placed.push(to);
            } catch (e) {}
        }
        if (placed.length) console.log("[EJS DOOM] Sound fonts for FluidSynth: " + placed.join(", "));
        return placed;
    }
    // Music packs for UZDoom: EJS_doomMusicPacks (object or URL), else data/local/doom-music/packs.json
    async loadDoomMusicPacks() {
        if (this.doomMusic) return this.doomMusic;
        const empty = { packs: [], default: null };
        if (this.getCore() !== "uzdoom" || this.config.doomMusicPacks === false) return (this.doomMusic = empty);
        let src = this.config.doomMusicPacks;
        let base = document.baseURI;
        try {
            if (!src || typeof src === "string") {
                const url = new URL(src || this.config.dataPath + DOOMMUSIC.DEFAULT_LIST, document.baseURI).href;
                const r = await fetch(url, { cache: "no-cache" });
                if (!r.ok) return (this.doomMusic = empty);
                src = await r.json();
                base = url;
            }
            this.doomMusic = DOOMMUSIC.parsePackList(src, base);
        } catch (e) {
            if (this.debug) console.warn("[EJS DOOM] No music pack list:", e.message);
            this.doomMusic = empty;
        }
        return this.doomMusic;
    }
    // For the Settings menu: { packs, choice, inUse } or null when there are no packs
    doomMusicInfo() {
        const list = this.doomMusic;
        if (!list || !list.packs.length || this.getCore() !== "uzdoom") return null;
        const inUse = this.doomMusicFile && this.doomBoot ? this.doomMusicChoice() : DOOMMUSIC.OFF;
        return { packs: list.packs, choice: this.doomMusicChoice(), inUse };
    }
    // Music pack id in use (or "off"); the choice is kept for every game
    doomMusicChoice() {
        let saved = null;
        try { saved = localStorage.getItem(DOOMMUSIC.CHOICE_KEY); } catch (e) {}
        return DOOMMUSIC.chosenPack(this.doomMusic || { packs: [], default: null }, saved);
    }
    // Stream the chosen pack's file for this game kind; returns its file system path or null
    async mountDoomMusic(kind) {
        const list = await this.loadDoomMusicPacks();
        const pack = list.packs.find((p) => p.id === this.doomMusicChoice());
        const url = DOOMMUSIC.packFileFor(pack, kind);
        if (!url) return null;
        const path = DOOMMUSIC.packFsPath(url);
        try {
            const s = await EJS_Stream.fromUrl(url, this.config.streamAuth, this.debug);
            if (!s) throw new Error("the server doesn't answer Range requests for it");
            this.doomMusicCache = this.doomMusicCache || new EJS_BlockCache(64 * 1024 * 1024);
            const sf = await EJS_StreamFile.open(s, s.files[0], this.doomMusicCache, { debug: this.debug });
            if (!sf) throw new Error("the server doesn't answer Range requests for it");
            this.makeStreamDirs(path.slice(1));
            mountStreamFile(this.gameManager.FS, path, sf, (e) => this.onStreamError(e));
            this.doomMusicFile = sf;
            console.log("[EJS DOOM] Music pack: " + pack.name + " (" + path + ", streamed)");
            return path;
        } catch (e) {
            console.warn("[EJS DOOM] Music pack " + pack.name + " not used: " + e.message);
            return null;
        }
    }
    // A plain IWAD boot with a music pack: boot "IWAD + pack" through a generated playlist
    async addDoomMusicToIwadBoot() {
        const boot = String(this.fileName);
        if (!/\.(wad|iwad)$/i.test(boot)) return;
        const FS = this.gameManager.FS;
        let kind = DOOMBOOT.iwadKind(boot, null);
        if (!kind) {
            try {
                const bytes = FS.readFile("/" + boot.replace(/^\/+/, ""));
                if (String.fromCharCode(...bytes.subarray(0, 4)) !== "IWAD") return;
                kind = DOOMBOOT.iwadKind(boot, bytes);
            } catch (e) { return; }
        }
        const music = await this.mountDoomMusic(kind);
        if (!music) return;
        const stem = boot.replace(/^\/+/, "").replace(/\.[^./]*$/, "");
        const m3u = FS.analyzePath("/" + stem + ".m3u").exists ? stem + ".es.m3u" : stem + ".m3u";
        this.writeStreamFile(m3u, WADINFO.buildM3u("/" + boot.replace(/^\/+/, ""), [music], []));
        console.log("[EJS DOOM] Boot " + m3u + ": " + boot + " + " + music);
        this.doomBoot = { kind, iwad: boot, loads: [music], dehs: [], playlist: m3u, reasons: ["music pack"] };
        this.fileName = m3u;
    }
    // Doom add-ons: find the IWAD the game needs, fetch only that one and boot through a generated playlist
    async prepareDoom() {
        if (!this.isDoomCore() || !this.fileName) return true;
        const uz = this.getCore() === "uzdoom";
        if (uz) {
            this.placeDoomSoundfonts();
            await this.loadDoomMusicPacks();
        }
        const FS = this.gameManager.FS;
        const gameFiles = this.romFileNames && this.romFileNames.length ? this.romFileNames
            : this.stream ? this.stream.files.filter((f) => f.role !== "bios" && f.role !== "patch").map((f) => f.path) : [this.fileName];
        const names = gameFiles.filter((n) => DOOMBOOT.ADDON_RE.test(n));
        const files = names.map((name) => {
            let bytes = null;
            if (DOOMBOOT.needsBytes(name)) try { bytes = FS.readFile("/" + name); } catch (e) {}
            return { name, bytes };
        });
        const key = DOOMBOOT.rememberKey(this.config, this.fileName);
        let remembered = null;
        try { remembered = localStorage.getItem(key); } catch (e) {}
        const m = this.stream && this.stream.manifest;
        const opts = {
            boot: this.fileName,
            files,
            local: this.localIwads(new Set(names.map((n) => "/" + n))),
            host: await this.doomIwadList(),
            hint: this.config.doomIwad || (m && m.doomIwad) || null,
            remembered
        };
        let plan = DOOMBOOT.planDoomBoot(opts);
        if (plan.action === "inventories") {
            opts.inventories = await this.fetchIwadInventories(plan.urls);
            opts.inventoriesTried = true;
            plan = DOOMBOOT.planDoomBoot(opts);
        }
        if (plan.action === "ask") {
            opts.remembered = await this.frontend.askDoomIwad(plan.choices.map((kind) => ({ kind, title: WADINFO.kindTitle(kind) })));
            try { localStorage.setItem(key, opts.remembered); } catch (e) {}
            plan = DOOMBOOT.planDoomBoot(opts);
        }
        if (plan.detect) console.log("[EJS DOOM] " + this.fileName + ": " + (plan.kind || plan.detect.kind || "unknown") + " (" + plan.detect.confidence + ") — " + plan.detect.reasons.join("; "));
        if (plan.action === "none") {
            if (uz) await this.addDoomMusicToIwadBoot();
            return true;
        }
        if (plan.action !== "boot") {
            const title = plan.title || "a Doom IWAD";
            console.warn("[EmulatorStream] " + this.fileName + " is a Doom add-on for " + title + " and that IWAD wasn't given. List the host's " +
                "IWADs in EJS_doomIwads ({ doom2: url, tnt: url, … }) or give it through EJS_biosUrl. See docs/embedding.md §3.21.");
            this.startGameError(["IWAD missing", "This add-on needs " + title]);
            return false;
        }
        let iwadPath = plan.iwad.path;
        if (!iwadPath) {
            iwadPath = await this.fetchDoomIwad(plan.iwad);
            if (!iwadPath) {
                this.startGameError(["IWAD missing", "This add-on needs " + WADINFO.kindTitle(plan.kind)]);
                return false;
            }
        }
        const music = uz ? await this.mountDoomMusic(plan.kind) : null;
        if (music) plan = Object.assign({}, plan, { loads: [...plan.loads, music] });
        const m3u = FS.analyzePath("/" + plan.m3u).exists ? plan.m3u.replace(/\.m3u$/, ".es.m3u") : plan.m3u;
        this.writeStreamFile(m3u, DOOMBOOT.playlistText("/" + iwadPath.replace(/^\/+/, ""), plan));
        console.log("[EJS DOOM] Boot " + m3u + ": " + iwadPath + (plan.loads.length ? " + " + plan.loads.join(", ") : "") + (plan.dehs.length ? " + " + plan.dehs.join(", ") : ""));
        this.doomBoot = { kind: plan.kind, iwad: iwadPath, loads: plan.loads, dehs: plan.dehs, playlist: m3u, reasons: plan.detect.reasons };
        this.fileName = m3u;
        if (plan.warning) this.frontend.displayMessage(this.frontend.localization(plan.warning), 7000);
        return true;
    }
    async startGame() {
        if (!(await this.checkBios())) return;
        if (!(await this.prepareDoom())) return;
        if (this.cheevos) {
            await this.cheevos.resolveAccount();
            if (this.cheevos.accountError) console.warn("[EJS CHEEVOS] EJS_raAccount failed, achievements are off: " + this.cheevos.accountError);
            if (this.cheevos.hardcoreActive) this.rewindEnabled = false;
        }
        this.prepareSaves().catch((e) => console.warn("[EJS SAVES] Save setup failed", e))
            .then(() => this.applyDosLaunch().catch((e) => console.warn("[EJS DOS] Launch hint not used:", e)))
            .then(() => this.restoreHostPureSave().catch((e) => console.warn("[EJS SAVES] DOSBox Pure save not restored before start:", e)))
            .then(() => this.applyPatch().catch((e) => {
                console.warn("[EJS PATCH] Patch not applied:", e);
                if (this.patchState) this.patchState.error = String(e && e.message || e);
            }))
            .then(() => this.runGame());
    }
    // The host's DOSBox Pure save, written where the core looks for it when it mounts C: (hostprofile.js pureSave)
    async restoreHostPureSave() {
        const p = this.hostProfile;
        const id = this.saveIdentityInfo;
        if (!p || !p.pureSave || this.getCore() !== "dosbox_pure" || !id || !this.hostRom) return;
        const zip = await p.pureSave(this.config, this.hostRom);
        if (!zip) return;
        const base = String(this.fileName || "").replace(/^.*\//, "").replace(/\.[^.]*$/, "");
        if (!base) return;
        const dir = id.dir + "/DOSBox-pure/";
        this.gameManager.writeFile(dir + base + ".pure.zip", zip);
        // The host compares its save with the .srm and resets the core when they differ
        this.gameManager.writeFile(dir + base + ".srm", wrapPureSave(zip));
        console.log("[EJS SAVES] DOSBox Pure save from " + p.name + " restored before start (" + zip.length + " bytes)");
    }
    // Launch hint for a DOSBox Pure zip: EJS_dosLaunch (object, function or false) > manifest dosLaunch > host profile
    async resolveDosLaunch() {
        const c = this.config.dosLaunch;
        if (c === false) return null;
        if (typeof c === "function") {
            const raw = await c({ fileName: this.fileName, gameUrl: this.config.gameUrl, gameId: this.config.gameId, rom: this.hostRom || null });
            if (raw) return { raw, source: "host" };
        } else if (c && typeof c === "object") {
            return { raw: c, source: "host" };
        }
        const m = this.stream && this.stream.manifest;
        if (m && m.dosLaunch) return { raw: m.dosLaunch, source: "manifest" };
        const p = this.hostProfile;
        if (p && p.dosLaunch && !this.config.gameManifest) {
            const raw = await p.dosLaunch(this.config, this.hostRom);
            if (raw) return { raw, source: p.name };
            return null;
        }
        const url = this.config.gameManifest ? null : dosLaunchSidecar(this.config);
        if (url) {
            const s = this.stream;
            // The game's auth goes only to the game's own server
            const sameServer = new URL(url).origin === new URL(String(this.config.gameUrl), location.href).origin;
            const opts = s && sameServer ? { headers: await s.requestHeaders({}), credentials: s.authType === "cookie" ? "include" : "same-origin" } : {};
            const raw = await fetchSidecarJson(url, opts);
            if (raw) return { raw, source: "hint folder" };
        }
        return null;
    }
    /**
     * Mounts the game as <name>.dosz with a generated <name>.dosc (DOS.YML) next to it, so DOSBox Pure starts the
     * game the hint names. The player's own auto start choice (AUTOBOOT.DBP in the save) still comes first.
     */
    async applyDosLaunch() {
        this.dosLaunchInfo = null;
        if (this.getCore() !== "dosbox_pure") return;
        const names = launchNames(this.fileName);
        if (!names) return;
        const r = await this.resolveDosLaunch();
        if (!r) return;
        const parsed = parseDosLaunch(r.raw);
        for (const e of parsed.errors) console.warn("[EJS DOS] Launch hint (" + r.source + "): " + e);
        if (!parsed.hint) return;
        const FS = this.gameManager.FS;
        const exists = (p) => FS.analyzePath("/" + p).exists;
        if (!exists(names.zip) || exists(names.dosz) || exists(names.dosc)) return;
        const hint = parsed.hint;
        const movedIndex = exists(names.zipIndex);
        FS.rename("/" + names.zip, "/" + names.dosz);
        try {
            if (movedIndex) FS.rename("/" + names.zipIndex, "/" + names.doszIndex);
            FS.writeFile("/" + names.dosc, buildDosc(hint));
        } catch (e) {
            FS.rename("/" + names.dosz, "/" + names.zip);
            if (movedIndex && exists(names.doszIndex)) FS.rename("/" + names.doszIndex, "/" + names.zipIndex);
            throw e;
        }
        this.fileName = names.dosz;
        this.dosLaunchInfo = { source: r.source, hint, text: describeHint(hint) };
        console.log("[EJS DOS] Launch hint from " + r.source + ": " + this.dosLaunchInfo.text);
        this.callEvent("dosLaunch", { source: r.source, hint });
    }
    // The launch hint in use ({ source, hint, text }) or null
    dosLaunch() {
        return this.dosLaunchInfo ? JSON.parse(JSON.stringify(this.dosLaunchInfo)) : null;
    }
    // Patches offered for this game: EJS_patches, manifest files with role "patch", EJS_gamePatchUrl
    patchList() {
        const s = this.stream;
        let manifest = [];
        if (s && s.manifest && Array.isArray(s.manifest.files)) {
            manifest = s.manifest.files.filter((f) => f && f.role === "patch").map((f) => {
                const resolved = (s.files || []).find((x) => x.path === f.path);
                return Object.assign({}, f, { url: resolved ? resolved.url : f.url || f.path });
            });
        }
        return buildPatchList({ patches: this.config.patches, patchUrl: this.config.gamePatchUrl, manifest });
    }
    // Hashes known for the game file: manifest entry, EJS_gameHash, CRC32 worked out for a game already in memory
    patchGameHashes() {
        const out = {};
        const c = this.config.gameHash;
        if (c && typeof c === "object") Object.assign(out, c);
        const s = this.stream;
        if (s && s.manifest && Array.isArray(s.manifest.files)) {
            const f = s.manifest.files.find((x) => x && x.path === s.boot);
            if (f) for (const h of ["crc32", "md5", "sha1"]) if (f[h] && !out[h]) out[h] = f[h];
        }
        if (this.patchCrc && !out.crc32) out.crc32 = this.patchCrc;
        return out;
    }
    // CRC32 of the game file when it's fully in memory and small; a streamed file would be fetched whole by reading it
    computePatchCrc() {
        if (this.patchCrc !== undefined) return this.patchCrc;
        this.patchCrc = null;
        const path = "/" + String(this.fileName || "").replace(/^\/+/, "");
        const FS = this.gameManager && this.gameManager.FS;
        if (!FS || !FS.analyzePath(path).exists) return null;
        const d = this.streamDecisions().find((x) => "/" + x.path === path || x.as === path.slice(1));
        if (d && d.mode !== "whole") return null;
        try {
            if (FS.stat(path).size > 64 * 1024 * 1024) return null;
            this.patchCrc = crc32(FS.readFile(path));
        } catch (e) {
            this.patchCrc = null;
        }
        return this.patchCrc;
    }
    patchSettingValue() {
        return this.preGetSetting("ejs_patch") || null;
    }
    /**
     * Fetches the picked patch and puts it next to the game file under the game's name, where the emulator's soft
     * patching finds it at start. Formats or cores that can't do that yet are listed but never applied.
     */
    async applyPatch() {
        const list = this.patchList();
        const core = this.getCore();
        const lock = this.config.patchLock === true;
        const selected = list.length ? pickPatch(list, this.patchSettingValue(), core, lock) : PATCH_NONE;
        this.patchState = { offered: list.length > 0, list, selected, locked: lock, patch: null, applied: false, error: null, mismatch: false, path: null };
        if (!list.length) return;
        if (list.some((p) => p.target && Object.keys(p.target).length) || selected !== PATCH_NONE) this.computePatchCrc();
        if (selected === PATCH_NONE) {
            this.callEvent("patch", this.patchesInfo());
            return;
        }
        const p = list.find((x) => x.id === selected);
        this.patchState.patch = p;
        const data = await this.downloadFile(p.url, "Patch", (progress) => this.frontend.setLoadingText("Download Patch", progress),
            true, { responseType: "arraybuffer", method: "GET" }, false, true, false);
        if (data === -1 || !data || !data.data) throw new Error("download failed");
        const files = (data.data.files || []).filter((f) => f && f.bytes);
        const file = files.find((f) => formatOf(f.filename, f.bytes)) || null;
        if (!file) throw new Error("no patch file found");
        const format = formatOf(file.filename, file.bytes);
        if (format !== p.format) p.format = format;
        if (!patchSupport(p, core).usable) throw new Error(PATCH_REASON[patchSupport(p, core).reason]);
        const game = this.patchGameHashes();
        const fromFooter = patchSourceCrc(file.bytes, format);
        const listed = matchState(p, game);
        this.patchState.mismatch = listed === "mismatch" || (!!fromFooter && !!game.crc32 && fromFooter !== String(game.crc32).toLowerCase().padStart(8, "0"));
        const dest = patchPath(this.fileName, format);
        this.gameManager.FS.writeFile(dest, file.bytes);
        this.patchState.path = dest;
        this.patchState.applied = true;
        console.log("[EJS PATCH] " + p.name + " (" + format + ") written to " + dest + (this.patchState.mismatch ? ", made for a different game version" : ""));
        if (this.patchState.mismatch) {
            this.frontend.displayMessage(this.frontend.localization("Patch doesn't match this game version") + ": " + p.name, 7000);
        }
        this.callEvent("patch", this.patchesInfo());
    }
    // Patch picker state: { offered, locked, selected, applied, mismatch, error, summary, rows[] }
    patchesInfo() {
        const st = this.patchState;
        if (!st) {
            const list = this.patchList();
            return { offered: list.length > 0, locked: this.config.patchLock === true, selected: null, applied: false, mismatch: false, error: null, summary: null, rows: pickerRows(list, { core: this.getCore(), game: this.patchGameHashes() }) };
        }
        return {
            offered: st.offered,
            locked: st.locked,
            selected: st.selected,
            defaultId: pickPatch(st.list, undefined, this.getCore(), st.locked),
            next: st.next || null,
            applied: st.applied,
            mismatch: st.mismatch,
            error: st.error,
            path: st.path,
            summary: patchSummary(st),
            rows: pickerRows(st.list, { core: this.getCore(), game: this.patchGameHashes() })
        };
    }
    // Saves the patch choice for this game; used the next time the game starts
    setPatch(id) {
        const st = this.patchState;
        if (!st || !st.offered || st.locked) return false;
        const want = id === null || id === undefined ? PATCH_NONE : String(id);
        if (want !== PATCH_NONE) {
            const p = st.list.find((x) => x.id === want);
            if (!p || !patchSupport(p, this.getCore()).usable) return false;
        }
        if (this.frontend.changeSettingOption) this.frontend.changeSettingOption("ejs_patch", want);
        else this.frontend.settings["ejs_patch"] = want;
        this.menuOptionChanged("ejs_patch", want);
        return true;
    }
    runGame() {
        try {
            const args = [];
            if (this.debug) args.push("-v");
            args.push("/" + this.fileName);
            if (this.debug) console.log(args);
            this.Module.callMain(args);
            if (typeof this.config.softLoad === "number" && this.config.softLoad > 0) {
                this.resetTimeout = setTimeout(() => {
                    this.gameManager.restart();
                }, this.config.softLoad * 1000);
            }
            this.Module.resumeMainLoop();
            this.frontend.gameStarted();
            // hide the disks menu if the disk count is not greater than 1
            if (!(this.gameManager.getDiskCount() > 1)) {
                this.frontend.hideDisksButton();
            }
            this.loadSettings();
            this.frontend.updateCheatUI();
            this.frontend.updateGamepadLabels();
            if (!this.muted) this.setVolume(this.volume);
            this.frontend.showCanvas();
            this.started = true;
            this.paused = false;
            if (this.touch) {
                this.frontend.showVirtualGamepad();
            } else if ((this.defaultCoreOpts && this.defaultCoreOpts.supportsMouse) || mouseSupport(this.coreName)) {
                this.frontend.canvas.classList.remove("ejs-canvas-no-pointer");
            }
            if (mouseSupport(this.coreName) && this.config.mouseControl !== false) {
                this.mouseControl = new EJS_MouseControl(this);
                this.mouseControl.start();
            }
            this.frontend.handleResize();
            if (this.config.fullscreenOnLoad) {
                try {
                    this.toggleFullscreen(true);
                } catch(e) {
                    if (this.debug) console.warn("Could not fullscreen on load");
                }
            }
            this.frontend.menu.open();
            if (this.isSafari && (this.isMobile || this.hasTouchScreen)) {
                // iPadOS can use a desktop Safari user agent, so touch support
                // is a more reliable fallback than mobile user-agent detection.
                this.checkStarted();
            }

            // debug list directory structure
            if (this.debug && this.gameManager && this.gameManager.FS) {
                console.log("File system directory");
                this.gameManager.listDir("/");
            }
        } catch(e) {
            console.warn("Failed to start game", e);
            this.startGameError("Failed to start game");
            this.callEvent("exit");
            return;
        }
        this.showSaveNotice();
        this.resumeAutoState().catch((e) => console.warn("[EJS STATES] Could not resume", e));
        this.startAutoStateThumbnails();
        if (!this.savePageHideHooked) {
            this.savePageHideHooked = true;
            const store = () => {
                if (this.started && !this.failedToStart) {
                    this.gameManager.saveSaveFiles();
                    this.saveAutoState("hidden");
                }
            };
            window.addEventListener("pagehide", store);
            document.addEventListener("visibilitychange", () => {
                if (document.visibilityState === "hidden") store();
            });
        }
        this.gameManager.prepareHostRestoreFolder();
        this.callEvent("start");
    }
    showSaveNotice() {
        const s = this.saveStoreInfo;
        if (!s) return;
        const loc = (t) => this.frontend.localization(t);
        if (this.saveLoadError) {
            this.frontend.displayMessage(loc("Saves couldn't be loaded") + " (" + this.saveLoadError + "): " + loc("this session's saves won't be stored"), 8000, undefined, "error");
        } else if (s.notice) {
            this.frontend.displayMessage(loc(s.notice), 5000);
        }
    }
    checkStarted() {
        (async () => {
            let sleep = (ms) => new Promise(r => setTimeout(r, ms));
            let state = "suspended";
            let popup;
            while (state === "suspended") {
                if (!this.Module.AL) return;
                this.Module.AL.currentCtx.sources.forEach(ctx => {
                    state = ctx.gain.context.state;
                });
                if (state !== "suspended") break;
                if (!popup) {
                    popup = this.frontend.showResumePrompt();
                }
                await sleep(10);
            }
            if (popup) this.frontend.closePopup();
        })();
    }
    bindListeners() {
        this.frontend.bindListeners();

        this.gamepad = new GamepadHandler(); //https://github.com/ethanaobrien/Gamepad
        this.gamepad.on("connected", (e) => {
            const gp = this.gamepad.gamepads.find(g => g && g.index === e.gamepadIndex);
            if (gp) {
                const info = this.padInfo(gp);
                if (this.debug) console.log("[EJS PAD] connected:", gp.index, info.family, info.name, info.standard ? "standard" : "non-standard");
                this.callEvent("gamepadtype", { index: gp.index, id: gp.id, ...info });
            }
            if (!this.frontend.gamepadLabels) return;
            const gamepadSelection = this.getGamepadSelectionValue(e.gamepadIndex);
            if (!gamepadSelection) return;
            for (let i = 0; i < this.frontend.gamepadSelection.length; i++) {
                if (this.frontend.gamepadSelection[i] === "") {
                    this.frontend.gamepadSelection[i] = gamepadSelection;
                    break;
                }
            }
            this.frontend.updateGamepadLabels();
        })
        this.gamepad.on("disconnected", (e) => {
            const gamepadSelection = this.getGamepadSelectionValue(e.gamepadIndex);
            if (!gamepadSelection) return;
            for (let i = 0; i < this.frontend.gamepadSelection.length; i++) {
                if (this.frontend.gamepadSelection[i] === gamepadSelection) {
                    this.frontend.gamepadSelection[i] = "";
                }
            }
            setTimeout(this.frontend.updateGamepadLabels.bind(this.frontend), 10);
        })
        const onPad = (e) => {
            this.frontend.padPress(e);
            if (this.frontend.menuNav && !this.frontend.isRemapping() && this.frontend.menuNav.handlePad(e)) return;
            if (this.mouseControl && this.mouseControl.handlePad(e)) return;
            this.gamepadEvent(e);
        };
        this.gamepad.on("axischanged", onPad);
        this.gamepad.on("buttondown", onPad);
        this.gamepad.on("buttonup", onPad);
    }
    /** Mouse state for computer systems: { supported, system, settings, padActive, touch, held, stats } */
    mouseInfo() {
        if (this.mouseControl) return this.mouseControl.info();
        const s = mouseSupport(this.coreName);
        return { supported: !!s, system: s ? s.system : null };
    }
    /** { family, name, vendor, product, standard } for a gamepad (EJS_padType forces the family) */
    padInfo(gamepad) {
        return detectPad(gamepad && gamepad.id, gamepad && gamepad.mapping, this.config.padType);
    }
    /** Connected gamepads: [{ index, id, family, name, vendor, product, standard, player }] (player = 0-3 or null) */
    gamepadInfo() {
        if (!this.gamepad) return [];
        return this.gamepad.gamepads.filter(Boolean).map(gp => {
            const player = this.frontend.gamepadSelection ? this.frontend.gamepadSelection.indexOf(gp.id + "_" + gp.index) : -1;
            return { index: gp.index, id: gp.id, ...this.padInfo(gp), player: player >= 0 ? player : null };
        });
    }
    getGamepadSelectionValue(gamepadIndex) {
        const gamepad = this.gamepad.gamepads.find((candidate) => candidate && candidate.index === gamepadIndex);
        if (!gamepad) {
            return null;
        }
        return gamepad.id + "_" + gamepad.index;
    }
    buildButtonOptions(buttonUserOpts) {
        this.defaultButtonOptions = {
            playPause: {
                visible: true,
                icon: "play",
                displayName: "Play/Pause"
            },
            play: {
                visible: true,
                icon: '<svg viewBox="0 0 320 512"><path d="M361 215C375.3 223.8 384 239.3 384 256C384 272.7 375.3 288.2 361 296.1L73.03 472.1C58.21 482 39.66 482.4 24.52 473.9C9.377 465.4 0 449.4 0 432V80C0 62.64 9.377 46.63 24.52 38.13C39.66 29.64 58.21 29.99 73.03 39.04L361 215z"/></svg>',
                displayName: "Play"
            },
            pause: {
                visible: true,
                icon: '<svg viewBox="0 0 320 512"><path d="M272 63.1l-32 0c-26.51 0-48 21.49-48 47.1v288c0 26.51 21.49 48 48 48L272 448c26.51 0 48-21.49 48-48v-288C320 85.49 298.5 63.1 272 63.1zM80 63.1l-32 0c-26.51 0-48 21.49-48 48v288C0 426.5 21.49 448 48 448l32 0c26.51 0 48-21.49 48-48v-288C128 85.49 106.5 63.1 80 63.1z"/></svg>',
                displayName: "Pause"
            },
            restart: {
                visible: true,
                icon: '<svg viewBox="0 0 512 512"><path d="M496 48V192c0 17.69-14.31 32-32 32H320c-17.69 0-32-14.31-32-32s14.31-32 32-32h63.39c-29.97-39.7-77.25-63.78-127.6-63.78C167.7 96.22 96 167.9 96 256s71.69 159.8 159.8 159.8c34.88 0 68.03-11.03 95.88-31.94c14.22-10.53 34.22-7.75 44.81 6.375c10.59 14.16 7.75 34.22-6.375 44.81c-39.03 29.28-85.36 44.86-134.2 44.86C132.5 479.9 32 379.4 32 256s100.5-223.9 223.9-223.9c69.15 0 134 32.47 176.1 86.12V48c0-17.69 14.31-32 32-32S496 30.31 496 48z"/></svg>',
                displayName: "Restart"
            },
            mute: {
                visible: true,
                icon: '<svg viewBox="0 0 640 512"><path d="M412.6 182c-10.28-8.334-25.41-6.867-33.75 3.402c-8.406 10.24-6.906 25.35 3.375 33.74C393.5 228.4 400 241.8 400 255.1c0 14.17-6.5 27.59-17.81 36.83c-10.28 8.396-11.78 23.5-3.375 33.74c4.719 5.806 11.62 8.802 18.56 8.802c5.344 0 10.75-1.779 15.19-5.399C435.1 311.5 448 284.6 448 255.1S435.1 200.4 412.6 182zM473.1 108.2c-10.22-8.334-25.34-6.898-33.78 3.34c-8.406 10.24-6.906 25.35 3.344 33.74C476.6 172.1 496 213.3 496 255.1s-19.44 82.1-53.31 110.7c-10.25 8.396-11.75 23.5-3.344 33.74c4.75 5.775 11.62 8.771 18.56 8.771c5.375 0 10.75-1.779 15.22-5.431C518.2 366.9 544 313 544 255.1S518.2 145 473.1 108.2zM534.4 33.4c-10.22-8.334-25.34-6.867-33.78 3.34c-8.406 10.24-6.906 25.35 3.344 33.74C559.9 116.3 592 183.9 592 255.1s-32.09 139.7-88.06 185.5c-10.25 8.396-11.75 23.5-3.344 33.74C505.3 481 512.2 484 519.2 484c5.375 0 10.75-1.779 15.22-5.431C601.5 423.6 640 342.5 640 255.1S601.5 88.34 534.4 33.4zM301.2 34.98c-11.5-5.181-25.01-3.076-34.43 5.29L131.8 160.1H48c-26.51 0-48 21.48-48 47.96v95.92c0 26.48 21.49 47.96 48 47.96h83.84l134.9 119.8C272.7 477 280.3 479.8 288 479.8c4.438 0 8.959-.9314 13.16-2.835C312.7 471.8 320 460.4 320 447.9V64.12C320 51.55 312.7 40.13 301.2 34.98z"/></svg>',
                displayName: "Mute"
            },
            unmute: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512"><path d="M301.2 34.85c-11.5-5.188-25.02-3.122-34.44 5.253L131.8 160H48c-26.51 0-48 21.49-48 47.1v95.1c0 26.51 21.49 47.1 48 47.1h83.84l134.9 119.9c5.984 5.312 13.58 8.094 21.26 8.094c4.438 0 8.972-.9375 13.17-2.844c11.5-5.156 18.82-16.56 18.82-29.16V64C319.1 51.41 312.7 40 301.2 34.85zM513.9 255.1l47.03-47.03c9.375-9.375 9.375-24.56 0-33.94s-24.56-9.375-33.94 0L480 222.1L432.1 175c-9.375-9.375-24.56-9.375-33.94 0s-9.375 24.56 0 33.94l47.03 47.03l-47.03 47.03c-9.375 9.375-9.375 24.56 0 33.94c9.373 9.373 24.56 9.381 33.94 0L480 289.9l47.03 47.03c9.373 9.373 24.56 9.381 33.94 0c9.375-9.375 9.375-24.56 0-33.94L513.9 255.1z"/></svg>',
                displayName: "Unmute"
            },
            settings: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M495.9 166.6C499.2 175.2 496.4 184.9 489.6 191.2L446.3 230.6C447.4 238.9 448 247.4 448 256C448 264.6 447.4 273.1 446.3 281.4L489.6 320.8C496.4 327.1 499.2 336.8 495.9 345.4C491.5 357.3 486.2 368.8 480.2 379.7L475.5 387.8C468.9 398.8 461.5 409.2 453.4 419.1C447.4 426.2 437.7 428.7 428.9 425.9L373.2 408.1C359.8 418.4 344.1 427 329.2 433.6L316.7 490.7C314.7 499.7 307.7 506.1 298.5 508.5C284.7 510.8 270.5 512 255.1 512C241.5 512 227.3 510.8 213.5 508.5C204.3 506.1 197.3 499.7 195.3 490.7L182.8 433.6C167 427 152.2 418.4 138.8 408.1L83.14 425.9C74.3 428.7 64.55 426.2 58.63 419.1C50.52 409.2 43.12 398.8 36.52 387.8L31.84 379.7C25.77 368.8 20.49 357.3 16.06 345.4C12.82 336.8 15.55 327.1 22.41 320.8L65.67 281.4C64.57 273.1 64 264.6 64 256C64 247.4 64.57 238.9 65.67 230.6L22.41 191.2C15.55 184.9 12.82 175.3 16.06 166.6C20.49 154.7 25.78 143.2 31.84 132.3L36.51 124.2C43.12 113.2 50.52 102.8 58.63 92.95C64.55 85.8 74.3 83.32 83.14 86.14L138.8 103.9C152.2 93.56 167 84.96 182.8 78.43L195.3 21.33C197.3 12.25 204.3 5.04 213.5 3.51C227.3 1.201 241.5 0 256 0C270.5 0 284.7 1.201 298.5 3.51C307.7 5.04 314.7 12.25 316.7 21.33L329.2 78.43C344.1 84.96 359.8 93.56 373.2 103.9L428.9 86.14C437.7 83.32 447.4 85.8 453.4 92.95C461.5 102.8 468.9 113.2 475.5 124.2L480.2 132.3C486.2 143.2 491.5 154.7 495.9 166.6V166.6zM256 336C300.2 336 336 300.2 336 255.1C336 211.8 300.2 175.1 256 175.1C211.8 175.1 176 211.8 176 255.1C176 300.2 211.8 336 256 336z"/></svg>',
                displayName: "Settings"
            },
            fullscreen: {
                visible: true,
                icon: "fullscreen",
                displayName: "Fullscreen"
            },
            enterFullscreen: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M208 281.4c-12.5-12.5-32.76-12.5-45.26-.002l-78.06 78.07l-30.06-30.06c-6.125-6.125-14.31-9.367-22.63-9.367c-4.125 0-8.279 .7891-12.25 2.43c-11.97 4.953-19.75 16.62-19.75 29.56v135.1C.0013 501.3 10.75 512 24 512h136c12.94 0 24.63-7.797 29.56-19.75c4.969-11.97 2.219-25.72-6.938-34.87l-30.06-30.06l78.06-78.07c12.5-12.49 12.5-32.75 .002-45.25L208 281.4zM487.1 0h-136c-12.94 0-24.63 7.797-29.56 19.75c-4.969 11.97-2.219 25.72 6.938 34.87l30.06 30.06l-78.06 78.07c-12.5 12.5-12.5 32.76 0 45.26l22.62 22.62c12.5 12.5 32.76 12.5 45.26 0l78.06-78.07l30.06 30.06c9.156 9.141 22.87 11.84 34.87 6.937C504.2 184.6 512 172.9 512 159.1V23.1C512 10.74 501.3 0 487.1 0z"/></svg>',
                displayName: "Enter Fullscreen"
            },
            exitFullscreen: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M215.1 272h-136c-12.94 0-24.63 7.797-29.56 19.75C45.47 303.7 48.22 317.5 57.37 326.6l30.06 30.06l-78.06 78.07c-12.5 12.5-12.5 32.75-.0012 45.25l22.62 22.62c12.5 12.5 32.76 12.5 45.26 .0013l78.06-78.07l30.06 30.06c6.125 6.125 14.31 9.367 22.63 9.367c4.125 0 8.279-.7891 12.25-2.43c11.97-4.953 19.75-16.62 19.75-29.56V296C239.1 282.7 229.3 272 215.1 272zM296 240h136c12.94 0 24.63-7.797 29.56-19.75c4.969-11.97 2.219-25.72-6.938-34.87l-30.06-30.06l78.06-78.07c12.5-12.5 12.5-32.76 .0002-45.26l-22.62-22.62c-12.5-12.5-32.76-12.5-45.26-.0003l-78.06 78.07l-30.06-30.06c-9.156-9.141-22.87-11.84-34.87-6.937c-11.97 4.953-19.75 16.62-19.75 29.56v135.1C272 229.3 282.7 240 296 240z"/></svg>',
                displayName: "Exit Fullscreen"
            },
            saveState: {
                visible: true,
                icon: '<svg viewBox="0 0 448 512"><path fill="currentColor" d="M433.941 129.941l-83.882-83.882A48 48 0 0 0 316.118 32H48C21.49 32 0 53.49 0 80v352c0 26.51 21.49 48 48 48h352c26.51 0 48-21.49 48-48V163.882a48 48 0 0 0-14.059-33.941zM224 416c-35.346 0-64-28.654-64-64 0-35.346 28.654-64 64-64s64 28.654 64 64c0 35.346-28.654 64-64 64zm96-304.52V212c0 6.627-5.373 12-12 12H76c-6.627 0-12-5.373-12-12V108c0-6.627 5.373-12 12-12h228.52c3.183 0 6.235 1.264 8.485 3.515l3.48 3.48A11.996 11.996 0 0 1 320 111.48z"/></svg>',
                displayName: "Save State"
            },
            loadState: {
                visible: true,
                icon: '<svg viewBox="0 0 576 512"><path fill="currentColor" d="M572.694 292.093L500.27 416.248A63.997 63.997 0 0 1 444.989 448H45.025c-18.523 0-30.064-20.093-20.731-36.093l72.424-124.155A64 64 0 0 1 152 256h399.964c18.523 0 30.064 20.093 20.73 36.093zM152 224h328v-48c0-26.51-21.49-48-48-48H272l-64-64H48C21.49 64 0 85.49 0 112v278.046l69.077-118.418C86.214 242.25 117.989 224 152 224z"/></svg>',
                displayName: "Load State"
            },
            screenRecord: {
                visible: true
            },
            gamepad: {
                visible: true,
                icon: '<svg viewBox="0 0 640 512"><path fill="currentColor" d="M480 96H160C71.6 96 0 167.6 0 256s71.6 160 160 160c44.8 0 85.2-18.4 114.2-48h91.5c29 29.6 69.5 48 114.2 48 88.4 0 160-71.6 160-160S568.4 96 480 96zM256 276c0 6.6-5.4 12-12 12h-52v52c0 6.6-5.4 12-12 12h-40c-6.6 0-12-5.4-12-12v-52H76c-6.6 0-12-5.4-12-12v-40c0-6.6 5.4-12 12-12h52v-52c0-6.6 5.4-12 12-12h40c6.6 0 12 5.4 12 12v52h52c6.6 0 12 5.4 12 12v40zm184 68c-26.5 0-48-21.5-48-48s21.5-48 48-48 48 21.5 48 48-21.5 48-48 48zm80-80c-26.5 0-48-21.5-48-48s21.5-48 48-48 48 21.5 48 48-21.5 48-48 48z"/></svg>',
                displayName: "Control Settings"
            },
            cheat: {
                visible: true,
                icon: '<svg viewBox="0 0 496 512"><path fill="currentColor" d="M248 8C111 8 0 119 0 256s111 248 248 248 248-111 248-248S385 8 248 8zm0 448c-110.3 0-200-89.7-200-200S137.7 56 248 56s200 89.7 200 200-89.7 200-200 200zm-80-216c17.7 0 32-14.3 32-32s-14.3-32-32-32-32 14.3-32 32 14.3 32 32 32zm160 0c17.7 0 32-14.3 32-32s-14.3-32-32-32-32 14.3-32 32 14.3 32 32 32zm4 72.6c-20.8 25-51.5 39.4-84 39.4s-63.2-14.3-84-39.4c-8.5-10.2-23.7-11.5-33.8-3.1-10.2 8.5-11.5 23.6-3.1 33.8 30 36 74.1 56.6 120.9 56.6s90.9-20.6 120.9-56.6c8.5-10.2 7.1-25.3-3.1-33.8-10.1-8.4-25.3-7.1-33.8 3.1z" class=""></path></svg>',
                displayName: "Cheats"
            },
            volumeSlider: {
                visible: true
            },
            saveSavFiles: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 23 23"><path d="M3 6.5V5C3 3.89543 3.89543 3 5 3H16.1716C16.702 3 17.2107 3.21071 17.5858 3.58579L20.4142 6.41421C20.7893 6.78929 21 7.29799 21 7.82843V19C21 20.1046 20.1046 21 19 21H5C3.89543 21 3 20.1046 3 19V17.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M8 3H16V8.4C16 8.73137 15.7314 9 15.4 9H8.6C8.26863 9 8 8.73137 8 8.4V3Z" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M18 21V13.6C18 13.2686 17.7314 13 17.4 13H15" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M6 21V17.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M12 12H1M1 12L4 9M1 12L4 15" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
                displayName: "Export Save File"
            },
            loadSavFiles: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 23 23"><path d="M3 7.5V5C3 3.89543 3.89543 3 5 3H16.1716C16.702 3 17.2107 3.21071 17.5858 3.58579L20.4142 6.41421C20.7893 6.78929 21 7.29799 21 7.82843V19C21 20.1046 20.1046 21 19 21H5C3.89543 21 3 20.1046 3 19V16.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M6 21V17" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path><path d="M18 21V13.6C18 13.2686 17.7314 13 17.4 13H15" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M16 3V8.4C16 8.73137 15.7314 9 15.4 9H13.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="transparent"></path><path d="M8 3V6" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path><path d="M1 12H12M12 12L9 9M12 12L9 15" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
                displayName: "Import Save File"
            },
            quickSave: {
                visible: true
            },
            quickLoad: {
                visible: true
            },
            screenshot: {
                visible: true
            },
            cacheManager: {
                visible: true,
                icon: '<svg viewBox="0 0 1800 1800"><path d="M896 768q237 0 443-43t325-127v170q0 69-103 128t-280 93.5-385 34.5-385-34.5T231 896 128 768V598q119 84 325 127t443 43zm0 768q237 0 443-43t325-127v170q0 69-103 128t-280 93.5-385 34.5-385-34.5-280-93.5-103-128v-170q119 84 325 127t443 43zm0-384q237 0 443-43t325-127v170q0 69-103 128t-280 93.5-385 34.5-385-34.5-280-93.5-103-128V982q119 84 325 127t443 43zM896 0q208 0 385 34.5t280 93.5 103 128v128q0 69-103 128t-280 93.5T896 640t-385-34.5T231 512 128 384V256q0-69 103-128t280-93.5T896 0z"/></svg>',
                displayName: "Cache Manager"
            },
            exitEmulation: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 460"><path style="fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke:rgb(255,255,255);stroke-opacity:1;stroke-miterlimit:4;" d="M 14.000061 7.636414 L 14.000061 4.5 C 14.000061 4.223877 13.776123 3.999939 13.5 3.999939 L 4.5 3.999939 C 4.223877 3.999939 3.999939 4.223877 3.999939 4.5 L 3.999939 19.5 C 3.999939 19.776123 4.223877 20.000061 4.5 20.000061 L 13.5 20.000061 C 13.776123 20.000061 14.000061 19.776123 14.000061 19.5 L 14.000061 16.363586 " transform="matrix(21.333333,0,0,21.333333,0,0)"/><path style="fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;stroke:rgb(255,255,255);stroke-opacity:1;stroke-miterlimit:4;" d="M 9.999939 12 L 21 12 M 21 12 L 18.000366 8.499939 M 21 12 L 18 15.500061 " transform="matrix(21.333333,0,0,21.333333,0,0)"/></svg>',
                displayName: "Exit Emulation"
            },
            netplay: {
                visible: true,
                icon: '<svg viewBox="0 0 512 512"><path fill="currentColor" d="M364.215 192h131.43c5.439 20.419 8.354 41.868 8.354 64s-2.915 43.581-8.354 64h-131.43c5.154-43.049 4.939-86.746 0-128zM185.214 352c10.678 53.68 33.173 112.514 70.125 151.992.221.001.44.008.661.008s.44-.008.661-.008c37.012-39.543 59.467-98.414 70.125-151.992H185.214zm174.13-192h125.385C452.802 84.024 384.128 27.305 300.95 12.075c30.238 43.12 48.821 96.332 58.394 147.925zm-27.35 32H180.006c-5.339 41.914-5.345 86.037 0 128h151.989c5.339-41.915 5.345-86.037-.001-128zM152.656 352H27.271c31.926 75.976 100.6 132.695 183.778 147.925-30.246-43.136-48.823-96.35-58.393-147.925zm206.688 0c-9.575 51.605-28.163 104.814-58.394 147.925 83.178-15.23 151.852-71.949 183.778-147.925H359.344zm-32.558-192c-10.678-53.68-33.174-112.514-70.125-151.992-.221 0-.44-.008-.661-.008s-.44.008-.661.008C218.327 47.551 195.872 106.422 185.214 160h141.572zM16.355 192C10.915 212.419 8 233.868 8 256s2.915 43.581 8.355 64h131.43c-4.939-41.254-5.154-84.951 0-128H16.355zm136.301-32c9.575-51.602 28.161-104.81 58.394-147.925C127.872 27.305 59.198 84.024 27.271 160h125.385z"/></svg>',
                displayName: "Netplay"
            },
            diskButton: {
                visible: true,
                icon: '<svg fill="#FFFFFF" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 473.109 473.109"><path d="M340.963,101.878H12.105C5.423,101.878,0,107.301,0,113.983v328.862c0,6.68,5.423,12.105,12.105,12.105h328.857 c6.685,0,12.104-5.426,12.104-12.105V113.983C353.067,107.301,347.647,101.878,340.963,101.878z M67.584,120.042h217.895v101.884 H67.584V120.042z M296.076,429.228H56.998V278.414h239.079V429.228z M223.947,135.173h30.269v72.638h-30.269V135.173z M274.13,315.741H78.933v-12.105H274.13V315.741z M274.13,358.109H78.933v-12.105H274.13V358.109z M274.13,398.965H78.933v-12.105 H274.13V398.965z M473.109,30.263v328.863c0,6.68-5.426,12.105-12.105,12.105H384.59v-25.724h31.528V194.694H384.59v-56.489h20.93 V36.321H187.625v43.361h-67.583v-49.42c0-6.682,5.423-12.105,12.105-12.105H461.01C467.695,18.158,473.109,23.581,473.109,30.263z M343.989,51.453h30.269v31.321c-3.18-1.918-6.868-3.092-10.853-3.092h-19.416V51.453z M394.177,232.021h-9.581v-12.105h9.581 V232.021z M384.59,262.284h9.581v12.105h-9.581V262.284z M384.59,303.14h9.581v12.104h-9.581V303.14z"/></svg>',
                displayName: "Disks"
            },
            contextMenu: {
                visible: true,
                icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512"><!--!Font Awesome Free 6.5.1 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free Copyright 2023 Fonticons, Inc.--><path d="M0 96C0 78.3 14.3 64 32 64H416c17.7 0 32 14.3 32 32s-14.3 32-32 32H32C14.3 128 0 113.7 0 96zM0 256c0-17.7 14.3-32 32-32H416c17.7 0 32 14.3 32 32s-14.3 32-32 32H32c-17.7 0-32-14.3-32-32zM448 416c0 17.7-14.3 32-32 32H32c-17.7 0-32-14.3-32-32s14.3-32 32-32H416c17.7 0 32 14.3 32 32z"/></svg>',
                displayName: "Context Menu"
            }
        };
        this.defaultButtonAliases = {
            volume: "volumeSlider"
        };

        let mergedButtonOptions = this.defaultButtonOptions;

        // merge buttonUserOpts with mergedButtonOptions
        if (buttonUserOpts) {
            for (const key in buttonUserOpts) {
                let searchKey = key;
                // If the key is an alias, find the actual key in the default buttons
                if (this.defaultButtonAliases[key]) {
                    // Use the alias to find the actual key
                    // and update the searchKey to the actual key
                    searchKey = this.defaultButtonAliases[key];
                }

                // Check if the button exists in the default buttons, and update its properties
                // If the button does not exist, create a custom button
                if (!mergedButtonOptions[searchKey]) {
                    // If the button does not exist in the default buttons, create a custom button
                    // Custom buttons must have a displayName, icon, and callback property
                    if (!buttonUserOpts[searchKey] || !buttonUserOpts[searchKey].displayName || !buttonUserOpts[searchKey].icon || !buttonUserOpts[searchKey].callback) {
                        if (this.debug) console.warn(`Custom button "${searchKey}" is missing required properties`);
                        continue;
                    }

                    mergedButtonOptions[searchKey] = {
                        visible: true,
                        displayName: buttonUserOpts[searchKey].displayName || searchKey,
                        icon: buttonUserOpts[searchKey].icon || "",
                        callback: buttonUserOpts[searchKey].callback || (() => { }),
                        custom: true
                    };
                }

                // if the value is a boolean, set the visible property to the value
                if (typeof buttonUserOpts[searchKey] === "boolean") {
                    mergedButtonOptions[searchKey].visible = buttonUserOpts[searchKey];
                } else if (typeof buttonUserOpts[searchKey] === "object") {
                    // If the value is an object, merge it with the default button properties
    
                    // if the button is the contextMenu, only allow the visible property to be set
                    if (searchKey === "contextMenu") {
                        mergedButtonOptions[searchKey].visible = buttonUserOpts[searchKey].visible !== undefined ? buttonUserOpts[searchKey].visible : true;
                    } else if (this.defaultButtonOptions[searchKey]) {
                        // copy properties from the button definition if they aren't null
                        for (const prop in buttonUserOpts[searchKey]) {
                            if (buttonUserOpts[searchKey][prop] !== null) {
                                mergedButtonOptions[searchKey][prop] = buttonUserOpts[searchKey][prop];
                            }
                        }
                    } else {
                        // button was not in the default buttons list and is therefore a custom button
                        // verify that the value has a displayName, icon, and callback property
                        if (buttonUserOpts[searchKey].displayName && buttonUserOpts[searchKey].icon && buttonUserOpts[searchKey].callback) {
                            mergedButtonOptions[searchKey] = {
                                visible: true,
                                displayName: buttonUserOpts[searchKey].displayName,
                                icon: buttonUserOpts[searchKey].icon,
                                callback: buttonUserOpts[searchKey].callback,
                                custom: true
                            };
                        } else if (this.debug) {
                            console.warn(`Custom button "${searchKey}" is missing required properties`);
                        }
                    }
                }
    
                // behaviour exceptions
                switch (searchKey) {
                    case "playPause":
                        mergedButtonOptions.play.visible = mergedButtonOptions.playPause.visible;
                        mergedButtonOptions.pause.visible = mergedButtonOptions.playPause.visible;
                        break;
    
                    case "mute":
                        mergedButtonOptions.unmute.visible = mergedButtonOptions.mute.visible;
                        break;
    
                    case "fullscreen":
                        mergedButtonOptions.enterFullscreen.visible = mergedButtonOptions.fullscreen.visible;
                        mergedButtonOptions.exitFullscreen.visible = mergedButtonOptions.fullscreen.visible;
                        break;
                }
            }
        }

        return mergedButtonOptions;
    }
    /**
     * Default controls for this system/core (controllayouts.js) with the host's EJS_defaultControls merged on top.
     * Returns true when the layout changed after the first call (e.g. a manifest picked the system).
     */
    applyControlLayout() {
        const layout = this.config.controlLayouts === false ? null : layoutFor(this.getControlScheme(), this.getCore());
        const key = layout ? layout.key : null;
        const first = this.controlLayout === undefined;
        if (!first && (this.controlLayout ? this.controlLayout.key : null) === key) return false;
        this.controlLayout = layout;
        this.defaultControllers = layout ? buildDefaults(layout) : { 0: JSON.parse(JSON.stringify(UPSTREAM_DEFAULT)), 1: {}, 2: {}, 3: {} };
        if (this.config.defaultControllers) {
            // Merge user config with defaults instead of replacing
            for (const [player, buttons] of Object.entries(this.config.defaultControllers)) {
                this.defaultControllers[player] = this.defaultControllers[player] || {};
                for (const [button, config] of Object.entries(buttons)) {
                    this.defaultControllers[player][button] = {
                        ...(this.defaultControllers[player][button] || {}),
                        ...config
                    };
                }
            }
        }
        if (this.debug) console.log("[EJS CONTROLS] layout:", key || "upstream default");
        return !first;
    }
    /** Which layout the default controls come from: { layout, version, buttons: [{id, label, key, pad}] } */
    /** A core that quits by itself (Doom "Quit Game", a DOS program ending) ends the game instead of showing RetroArch's menu */
    watchCoreLog(msg) {
        if (typeof msg === "string" && msg.includes("[Environ] SHUTDOWN")) this.onCoreShutdown();
    }
    /** Called by RetroArch patch 0006 (or the log line above, for cores built before it) */
    onCoreShutdown() {
        if (this.coreShutDown || !this.started) return;
        this.coreShutDown = true;
        if (this.debug) console.log("[EmulatorStream] core shut down, exiting");
        if (this.frontend.canvas) this.frontend.canvas.style.visibility = "hidden";
        setTimeout(() => {
            const host = this.hostProfile;
            if (host && typeof host.quit === "function" && host.quit(this)) return;
            this.frontend.exitGame();
        }, 0);
    }
    /** After an exit: go to EJS_exitUrl, the host's page (RomM: the game page) or Back to the same-site page that opened the player */
    leaveAfterExit(win = window) {
        const host = this.hostProfile;
        // linuxserver goes Back in its own exit hook (prepareLegacyPage)
        if (host && host.legacyPage) return false;
        const url = this.config.exitUrl || (host && typeof host.exitUrl === "function" ? host.exitUrl(win) : null);
        let back = false;
        if (!url) {
            try {
                back = win.top === win && !!win.document.referrer && new URL(win.document.referrer).origin === win.location.origin && win.history.length > 1;
            } catch (e) {}
        }
        if (!url && !back) return false;
        const go = () => (url ? win.location.assign(url) : win.history.back());
        Promise.race([this.finishSaves(), new Promise((r) => setTimeout(r, 3000))]).catch(() => {}).then(() => setTimeout(go, 300));
        return true;
    }
    controlLayoutInfo() {
        const l = this.controlLayout;
        return { layout: l ? l.key : null, version: l ? layoutVersion(l.key) : null, buttons: l ? l.buttons.map(b => ({ ...b })) : [] };
    }
    getControlScheme() {
        if (this.config.controlScheme && typeof this.config.controlScheme === "string") {
            return this.config.controlScheme;
        } else {
            return this.getCore(true);
        }
    }
    initControlVars() {
        this.defaultControllers = {
            0: {
                0: {
                    "value": "x",
                    "value2": "BUTTON_2"
                },
                1: {
                    "value": "s",
                    "value2": "BUTTON_4"
                },
                2: {
                    "value": "v",
                    "value2": "SELECT"
                },
                3: {
                    "value": "enter",
                    "value2": "START"
                },
                4: {
                    "value": "up arrow",
                    "value2": "DPAD_UP"
                },
                5: {
                    "value": "down arrow",
                    "value2": "DPAD_DOWN"
                },
                6: {
                    "value": "left arrow",
                    "value2": "DPAD_LEFT"
                },
                7: {
                    "value": "right arrow",
                    "value2": "DPAD_RIGHT"
                },
                8: {
                    "value": "z",
                    "value2": "BUTTON_1"
                },
                9: {
                    "value": "a",
                    "value2": "BUTTON_3"
                },
                10: {
                    "value": "q",
                    "value2": "LEFT_TOP_SHOULDER"
                },
                11: {
                    "value": "e",
                    "value2": "RIGHT_TOP_SHOULDER"
                },
                12: {
                    "value": "tab",
                    "value2": "LEFT_BOTTOM_SHOULDER"
                },
                13: {
                    "value": "r",
                    "value2": "RIGHT_BOTTOM_SHOULDER"
                },
                14: {
                    "value": "",
                    "value2": "LEFT_STICK",
                },
                15: {
                    "value": "",
                    "value2": "RIGHT_STICK",
                },
                16: {
                    "value": "h",
                    "value2": "LEFT_STICK_X:+1"
                },
                17: {
                    "value": "f",
                    "value2": "LEFT_STICK_X:-1"
                },
                18: {
                    "value": "g",
                    "value2": "LEFT_STICK_Y:+1"
                },
                19: {
                    "value": "t",
                    "value2": "LEFT_STICK_Y:-1"
                },
                20: {
                    "value": "l",
                    "value2": "RIGHT_STICK_X:+1"
                },
                21: {
                    "value": "j",
                    "value2": "RIGHT_STICK_X:-1"
                },
                22: {
                    "value": "k",
                    "value2": "RIGHT_STICK_Y:+1"
                },
                23: {
                    "value": "i",
                    "value2": "RIGHT_STICK_Y:-1"
                },
                24: {
                    "value": "1"
                },
                25: {
                    "value": "2"
                },
                26: {
                    "value": "3"
                },
                27: {},
                28: {},
                29: {},
                30: {},
                31: {},
            },
            1: {},
            2: {},
            3: {}
        }
        // Analog stick axes - these use 0x7fff values and don't support autofire
        this.analogAxes = [16, 17, 18, 19, 20, 21, 22, 23];
        this.keyMap = {
            0: "",
            8: "backspace",
            9: "tab",
            13: "enter",
            16: "shift",
            17: "ctrl",
            18: "alt",
            19: "pause/break",
            20: "caps lock",
            27: "escape",
            32: "space",
            33: "page up",
            34: "page down",
            35: "end",
            36: "home",
            37: "left arrow",
            38: "up arrow",
            39: "right arrow",
            40: "down arrow",
            45: "insert",
            46: "delete",
            48: "0",
            49: "1",
            50: "2",
            51: "3",
            52: "4",
            53: "5",
            54: "6",
            55: "7",
            56: "8",
            57: "9",
            65: "a",
            66: "b",
            67: "c",
            68: "d",
            69: "e",
            70: "f",
            71: "g",
            72: "h",
            73: "i",
            74: "j",
            75: "k",
            76: "l",
            77: "m",
            78: "n",
            79: "o",
            80: "p",
            81: "q",
            82: "r",
            83: "s",
            84: "t",
            85: "u",
            86: "v",
            87: "w",
            88: "x",
            89: "y",
            90: "z",
            91: "left window key",
            92: "right window key",
            93: "select key",
            96: "numpad 0",
            97: "numpad 1",
            98: "numpad 2",
            99: "numpad 3",
            100: "numpad 4",
            101: "numpad 5",
            102: "numpad 6",
            103: "numpad 7",
            104: "numpad 8",
            105: "numpad 9",
            106: "multiply",
            107: "add",
            109: "subtract",
            110: "decimal point",
            111: "divide",
            112: "f1",
            113: "f2",
            114: "f3",
            115: "f4",
            116: "f5",
            117: "f6",
            118: "f7",
            119: "f8",
            120: "f9",
            121: "f10",
            122: "f11",
            123: "f12",
            144: "num lock",
            145: "scroll lock",
            186: "semi-colon",
            187: "equal sign",
            188: "comma",
            189: "dash",
            190: "period",
            191: "forward slash",
            192: "grave accent",
            219: "open bracket",
            220: "backslash",
            221: "close bracket",
            222: "single quote"
        }
    }
    setupKeys() {
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < CONTROL_COUNT; j++) {
                if (this.controls[i][j]) {
                    this.controls[i][j].value = parseInt(this.keyLookup(this.controls[i][j].value));
                    if (this.controls[i][j].value === -1 && this.debug) {
                        delete this.controls[i][j].value;
                        if (this.debug) console.warn("Invalid key for control " + j + " player " + i);
                    }
                }
            }
        }
    }
    keyLookup(controllerkey) {
        if (controllerkey === undefined) return 0;
        if (typeof controllerkey === "number") return controllerkey;
        controllerkey = controllerkey.toString().toLowerCase()
        const values = Object.values(this.keyMap);
        if (values.includes(controllerkey)) {
            const index = values.indexOf(controllerkey);
            return Object.keys(this.keyMap)[index];
        }
        return -1;
    }
    getAutofireInterval(playerIndex, buttonIndex) {
        const control = this.controls[playerIndex] && this.controls[playerIndex][buttonIndex];
        if (control && typeof control.autoFireInterval === "number") {
            return control.autoFireInterval;
        }
        const settingValue = this.getSettingValue("autofireInterval");
        return settingValue ? parseInt(settingValue) : this.defaultAutoFireInterval;
    }
    isAutofireEnabled(playerIndex, buttonIndex) {
        const control = this.controls[playerIndex] && this.controls[playerIndex][buttonIndex];
        return control && control.autofire === true;
    }
    startAutofire(playerIndex, buttonIndex, inputValue) {
        const key = `${playerIndex}-${buttonIndex}`;
        if (this.autofireIntervals[key]) {
            return;
        }
        let pressed = true;
        const interval = this.getAutofireInterval(playerIndex, buttonIndex);
        this.autofireIntervals[key] = setInterval(() => {
            if (this.paused || !this.gameManager) return;
            pressed = !pressed;
            this.gameManager.simulateInput(playerIndex, buttonIndex, pressed ? inputValue : 0);
        }, interval);
    }
    stopAutofire(playerIndex, buttonIndex) {
        const key = `${playerIndex}-${buttonIndex}`;
        if (this.autofireIntervals[key]) {
            clearInterval(this.autofireIntervals[key]);
            delete this.autofireIntervals[key];
            this.gameManager.simulateInput(playerIndex, buttonIndex, 0);
        }
    }
    stopAllAutofire() {
        for (const key in this.autofireIntervals) {
            clearInterval(this.autofireIntervals[key]);
            const [playerIndex, buttonIndex] = key.split("-").map(Number);
            if (this.gameManager) {
                this.gameManager.simulateInput(playerIndex, buttonIndex, 0);
            }
        }
        this.autofireIntervals = {};
    }
    keyChange(e) {
        if (e.repeat) return;
        if (!this.started) return;
        this.frontend.keyPress(e);
        if (this.frontend.isRemapping()) {
            const { num, player } = this.frontend.getRemapTarget();
            if (!this.controls[player][num]) {
                this.controls[player][num] = {};
            }
            this.controls[player][num].value = e.keyCode;
            this.frontend.clearRemapTarget();
            this.frontend.checkGamepadInputs();
            this.saveSettings();
            return;
        }
        if (this.frontend.isSettingsMenuOpen() || this.frontend.isPopupOpen() || this.getSettingValue("keyboardInput") === "enabled") return;
        if (this.frontend.menuNav && this.frontend.menuNav.blocksGameInput()) return;
        e.preventDefault();
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < CONTROL_COUNT; j++) {
                if (this.controls[i][j] && this.controls[i][j].value === e.keyCode) {
                    const isAnalog = this.analogAxes.includes(j);
                    const inputValue = isAnalog ? 0x7fff : 1;
                    const isKeyUp = e.type === "keyup";
                    const value = isKeyUp ? 0 : inputValue;

                    if (this.isAutofireEnabled(i, j) && !isAnalog) {
                        isKeyUp ? this.stopAutofire(i, j) : this.startAutofire(i, j, inputValue);
                    } else {
                        this.gameManager.simulateInput(i, j, value);
                    }
                }
            }
        }
    }
    gamepadEvent(e) {
        if (!this.started) return;
        const gamepadSelection = this.getGamepadSelectionValue(e.gamepadIndex);
        if (!gamepadSelection) {
            return;
        }
        const gamepadIndex = this.frontend.gamepadSelection.indexOf(gamepadSelection);
        if (gamepadIndex < 0) {
            return; // Gamepad not set anywhere
        }

        const toIntValue = (value) => {
            if (value > 0.5 || value < -0.5) {
                return (value > 0) ? 1 : -1;
            } else {
                return 0;
            }
        };

        const value = toIntValue(e.value || 0);
        const oldValue = toIntValue(e.oldValue || 0);
        const skippedZero = (value !== 0) && (value + oldValue === 0);

        if (this.frontend.isRemapping()) {
            if ("buttonup" === e.type || (e.type === "axischanged" && value === 0)) return;
            const target = this.frontend.getRemapTarget();
            const num = target.num;
            const player = parseInt(target.player);
            if (gamepadIndex !== player) return;
            if (!this.controls[player][num]) {
                this.controls[player][num] = {};
            }
            this.controls[player][num].value2 = e.label;
            this.frontend.clearRemapTarget();
            this.frontend.checkGamepadInputs();
            this.saveSettings();
            return;
        }
        if (e.type === "buttondown" && this.frontend.popupGamepadButton && this.frontend.popupGamepadButton(e.label)) return;
        if (this.frontend.isSettingsMenuOpen() || this.frontend.isPopupOpen()) return;
        for (let i = 0; i < 4; i++) {
            if (gamepadIndex !== i) continue;
            for (let j = 0; j < CONTROL_COUNT; j++) {
                if (!this.controls[i][j] || this.controls[i][j].value2 === undefined) {
                    continue;
                }
                const controlValue = this.controls[i][j].value2;
                const isAnalog = this.analogAxes.includes(j);

                if (["buttonup", "buttondown"].includes(e.type) && (controlValue === e.label || controlValue === e.index)) {
                    const inputValue = isAnalog ? 0x7fff : 1;
                    const isButtonUp = e.type === "buttonup";
                    const value = isButtonUp ? 0 : inputValue;

                    if (this.isAutofireEnabled(i, j) && !isAnalog) {
                        isButtonUp ? this.stopAutofire(i, j) : this.startAutofire(i, j, inputValue);
                    } else {
                        this.gameManager.simulateInput(i, j, value);
                    }
                } else if (e.type === "axischanged") {
                    if (typeof controlValue === "string" && controlValue.split(":")[0] === e.axis) {
                        if (isAnalog) {
                            if (j === 16 || j === 17) {
                                if (e.value > 0) {
                                    this.gameManager.simulateInput(i, 16, 0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 17, 0);
                                } else {
                                    this.gameManager.simulateInput(i, 17, -0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 16, 0);
                                }
                            } else if (j === 18 || j === 19) {
                                if (e.value > 0) {
                                    this.gameManager.simulateInput(i, 18, 0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 19, 0);
                                } else {
                                    this.gameManager.simulateInput(i, 19, -0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 18, 0);
                                }
                            } else if (j === 20 || j === 21) {
                                if (e.value > 0) {
                                    this.gameManager.simulateInput(i, 20, 0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 21, 0);
                                } else {
                                    this.gameManager.simulateInput(i, 21, -0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 20, 0);
                                }
                            } else if (j === 22 || j === 23) {
                                if (e.value > 0) {
                                    this.gameManager.simulateInput(i, 22, 0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 23, 0);
                                } else {
                                    this.gameManager.simulateInput(i, 23, -0x7fff * e.value);
                                    this.gameManager.simulateInput(i, 22, 0);
                                }
                            }
                        } else if (value === 0 || controlValue === e.label || controlValue === `${e.axis}:${value}`) {
                            this.gameManager.simulateInput(i, j, ((value === 0) ? 0 : 1));
                        } else if (skippedZero) {
                            this.gameManager.simulateInput(i, j, 0);
                        }
                    }
                }
            }
        }
    }
    saveSettings() {
        if (!window.localStorage || this.config.disableLocalStorage || !this.settingsLoaded) return;
        if (!this.started && !this.failedToStart) return;
        const coreSpecific = {
            controlSettings: this.controls,
            settings: this.frontend.settings,
            cheats: this.cheats
        }
        if (this.controlLayout) coreSpecific.controlLayout = layoutVersion(this.controlLayout.key);
        const ejs_settings = {
            volume: this.volume,
            muted: this.muted
        }
        localStorage.setItem("ejs-settings", JSON.stringify(ejs_settings));
        localStorage.setItem(this.getLocalStorageKey(), JSON.stringify(coreSpecific));
    }
    getLocalStorageKey() {
        let identifier = (this.config.gameId || 1) + "-" + this.getCore(true);
        if (typeof this.config.gameName === "string") {
            identifier += "-" + this.config.gameName;
        } else if (typeof this.config.gameUrl === "string" && !this.config.gameUrl.toLowerCase().startsWith("blob:")) {
            identifier += "-" + this.config.gameUrl;
        } else if (this.config.gameUrl instanceof File) {
            identifier += "-" + this.config.gameUrl.name;
        } else if (typeof this.config.gameId !== "number") {
            console.warn("gameId (EJS_gameID) is not set. This may result in settings persisting across games.");
        }
        return "ejs-" + identifier + "-settings";
    }
    preGetSetting(setting) {
        if (window.localStorage && !this.config.disableLocalStorage) {
            let coreSpecific = localStorage.getItem(this.getLocalStorageKey());
            try {
                coreSpecific = JSON.parse(coreSpecific);
                if (coreSpecific && coreSpecific.settings) {
                    return coreSpecific.settings[setting];
                }
            } catch(e) {
                console.warn("Could not load previous settings", e);
            }
        }
        if (this.config.defaultOptions && this.config.defaultOptions[setting]) {
            return this.config.defaultOptions[setting];
        }
        return null;
    }
    // Core options file: the core package's defaults, then the page's defaultOptions, then the player's saved settings
    getCoreSettings() {
        const merged = Object.assign({}, (this.defaultCoreOpts && this.defaultCoreOpts.settings) || {}, this.config.defaultOptions || {});
        if (window.localStorage && !this.config.disableLocalStorage) {
            const saved = localStorage.getItem(this.getLocalStorageKey());
            if (saved) {
                try {
                    const coreSpecific = JSON.parse(saved);
                    if (!(coreSpecific.settings instanceof Object)) throw new Error("Not a JSON object");
                    Object.assign(merged, coreSpecific.settings);
                } catch(e) {
                    console.warn("Could not load previous settings", e);
                }
            }
        }
        let rv = "";
        for (const k in merged) {
            const value = isNaN(merged[k]) ? `"${merged[k]}"` : merged[k];
            rv += `${k} = ${value}\n`;
        }
        return rv;
    }
    loadSettings() {
        if (!window.localStorage || this.config.disableLocalStorage) return;
        this.settingsLoaded = true;
        let ejs_settings = localStorage.getItem("ejs-settings");
        let coreSpecific = localStorage.getItem(this.getLocalStorageKey());
        if (coreSpecific) {
            try {
                coreSpecific = JSON.parse(coreSpecific);
                if (!(coreSpecific.controlSettings instanceof Object) || !(coreSpecific.settings instanceof Object) || !Array.isArray(coreSpecific.cheats)) return;
                const ctl = migrateControls(coreSpecific, this.defaultControllers, !!this.controlLayout, (v) => this.keyLookup(v), this.controlLayout && this.controlLayout.key);
                this.controls = ctl.controls;
                if (ctl.migrated) {
                    this.setupKeys();
                    if (this.debug) console.log("[EJS CONTROLS] saved map was the old default, now", this.controlLayout.key);
                }
                this.frontend.checkGamepadInputs();
                for (const k in coreSpecific.settings) {
                    this.frontend.changeSettingOption(k, coreSpecific.settings[k]);
                }
                for (let i = 0; i < coreSpecific.cheats.length; i++) {
                    const cheat = coreSpecific.cheats[i];
                    let includes = false;
                    for (let j = 0; j < this.cheats.length; j++) {
                        if (this.cheats[j].desc === cheat.desc && this.cheats[j].code === cheat.code) {
                            this.cheats[j].checked = cheat.checked;
                            includes = true;
                            break;
                        }
                    }
                    if (includes) continue;
                    this.cheats.push(cheat);
                }

            } catch(e) {
                console.warn("Could not load previous settings", e);
            }
        }
        if (ejs_settings) {
            try {
                ejs_settings = JSON.parse(ejs_settings);
                if (typeof ejs_settings.volume !== "number" || typeof ejs_settings.muted !== "boolean") return;
                this.volume = ejs_settings.volume;
                this.muted = ejs_settings.muted;
                this.setVolume(this.muted ? 0 : this.volume);
            } catch(e) {
                console.warn("Could not load previous settings", e);
            }
        }
    }
    handleSpecialOptions(option, value) {
        if (option === "shader") {
            this.enableShader(value);
        } else if (option === "disk") {
            if (value === "remove") this.removeDisc();
            else this.insertDisc(value);
        } else if (option === POLICY.SETTING_IDS.preload) {
            if (value === "enabled") this.startPreload();
            else this.stopPreload();
        } else if (option === POLICY.SETTING_IDS.autoDiscSwap) {
            this.setAutoDiscSwap(value !== "disabled");
        } else if (option === POLICY.SETTING_IDS.badge) {
            if (this.streamStatus && POLICY.BADGE_MODES.includes(value)) this.streamStatus.setMode(value);
        } else if (option === "virtual-gamepad") {
            this.frontend.toggleVirtualGamepad(value !== "disabled");
        } else if (option === "menu-bar-button") {
            this.frontend.setMenuBarButtonVisible(value === "visible");
        } else if (option === "virtual-gamepad-left-handed-mode") {
            this.frontend.toggleVirtualGamepadLeftHanded(value !== "disabled");
        } else if (option === "ff-ratio") {
            if (this.isFastForward) this.gameManager.toggleFastForward(0);
            if (value === "unlimited") {
                this.gameManager.setFastForwardRatio(0);
            } else if (!isNaN(value)) {
                this.gameManager.setFastForwardRatio(parseFloat(value));
            }
            setTimeout(() => {
                if (this.isFastForward) this.gameManager.toggleFastForward(1);
            }, 10)
        } else if (option === "fastForward") {
            if (value === "enabled") {
                this.isFastForward = true;
                this.gameManager.toggleFastForward(1);
            } else if (value === "disabled") {
                this.isFastForward = false;
                this.gameManager.toggleFastForward(0);
            }
        } else if (option === "sm-ratio") {
            if (this.isSlowMotion) this.gameManager.toggleSlowMotion(0);
            this.gameManager.setSlowMotionRatio(parseFloat(value));
            setTimeout(() => {
                if (this.isSlowMotion) this.gameManager.toggleSlowMotion(1);
            }, 10);
        } else if (option === "slowMotion") {
            if (value === "enabled" && this.hardcoreBlocks("slowMotion")) {
                this.isSlowMotion = false;
            } else if (value === "enabled") {
                this.isSlowMotion = true;
                this.gameManager.toggleSlowMotion(1);
            } else if (value === "disabled") {
                this.isSlowMotion = false;
                this.gameManager.toggleSlowMotion(0);
            }
        } else if (option === "rewind-granularity") {
            if (this.rewindEnabled) {
                this.gameManager.setRewindGranularity(parseInt(value));
            }
        } else if (option === "vsync") {
            this.gameManager.setVSync(value === "enabled");
        } else if (option === "videoRotation") {
            value = parseInt(value);
            if (this.videoRotationChanged === true || value !== 0) {
                this.gameManager.setVideoRotation(value);
                this.videoRotationChanged = true;
            } else if (this.videoRotationChanged === true && value === 0) {
                this.gameManager.setVideoRotation(0);
                this.videoRotationChanged = true;
            }
        } else if (option === "save-save-interval" && !this.config.fixedSaveInterval) {
            value = parseInt(value);
            this.startSaveInterval(value * 1000);
        } else if (option === "menubarBehavior") {
            this.frontend.createBottomMenuBarListeners();
        } else if (option === "keyboardInput") {
            this.gameManager.setKeyboardEnabled(value === "enabled");
        } else if (option === "altKeyboardInput") {
            this.gameManager.setAltKeyEnabled(value === "enabled");
        } else if (option === "lockMouse") {
            this.enableMouseLock = (value === "enabled");
        } else if (option.startsWith("mouse-")) {
            if (this.mouseControl) this.mouseControl.settingsChanged();
        } else if (option === "autofireInterval") {
            this.defaultAutoFireInterval = parseInt(value);
        } else if (option.startsWith("controller-port-device-p")) {
            const port = parseInt(option.replace("controller-port-device-p", "")) - 1;
            const deviceId = parseInt(value);
            this.gameManager.setControllerPortDevice(port, deviceId);
            /* RETRO_DEVICE_LIGHTGUN = 4; subclass mask = 0xFF */
            const isLightgun = (deviceId & 0xFF) === 4;
            if (isLightgun) {
                this.lightgunActive = true;
            } else {
                /* Re-check all ports */
                this.lightgunActive = false;
                for (const k in this.allSettings) {
                    if (k.startsWith("controller-port-device-p")) {
                        const v = parseInt(this.allSettings[k]);
                        if ((v & 0xFF) === 4) this.lightgunActive = true;
                    }
                }
            }
            this.frontend.setLightgunCursor(this.lightgunActive);
        }
    }
    menuOptionChanged(option, value) {
        const uiKey = Object.keys(UI_PREF_IDS).find((k) => UI_PREF_IDS[k] === option);
        if (uiKey) {
            // Kept for every game in the UI prefs, not in this game's settings
            this.allSettings[option] = value;
            if (this.frontend.settings) delete this.frontend.settings[option];
            const cur = this.frontend.loadUiPrefs();
            if ((cur[uiKey] || "auto") !== value) this.frontend.setUiPrefs({ [uiKey]: value });
            return;
        }
        this.saveSettings();
        this.allSettings[option] = value;
        if (this.debug) console.log(option, value);
        if (option === "ejs_doom_music") {
            try { localStorage.setItem(DOOMMUSIC.CHOICE_KEY, value); } catch (e) {}
        }
        if (option === "ejs_patch" && this.patchState) {
            this.patchState.next = value === this.patchState.selected ? null : value;
            this.callEvent("patch", this.patchesInfo());
        }
        if (!this.gameManager) return;
        this.handleSpecialOptions(option, value);
        this.gameManager.setVariable(option, value);
        this.saveSettings();
    }
    getSettingValue(id) {
        return this.allSettings[id] || this.frontend.settings[id] || null;
    }
    cheatChanged(checked, code, index) {
        if (!this.gameManager) return;
        if (checked && this.hardcoreBlocks("cheats")) return;
        this.gameManager.setCheat(index, checked, code);
    }

    enableShader(name) {
        if (!this.gameManager) return;
        try {
            this.Module.FS.unlink("/shader/shader.glslp");
        } catch(e) {}

        if (name === "disabled" || !this.shaders[name]) {
            this.gameManager.toggleShader(0);
            return;
        }

        const shaderConfig = this.shaders[name];

        if (typeof shaderConfig === "string") {
            this.Module.FS.writeFile("/shader/shader.glslp", shaderConfig, {}, "w+");
        } else {
            const shader = shaderConfig.shader;
            this.Module.FS.writeFile("/shader/shader.glslp", shader.type === "base64" ? atob(shader.value) : shader.value, {}, "w+");
            if (Array.isArray(shaderConfig.resources)) {
                shaderConfig.resources.forEach(resource => {
                    this.Module.FS.writeFile(`/shader/${resource.name}`, resource.type === "base64" ? atob(resource.value) : resource.value, {}, "w+");
                });
            }
        }

        this.gameManager.toggleShader(1);
    }

    screenshot(callback, source, format, upscale) {
        const imageFormat = format || this.getSettingValue("screenshotFormat") || this.capture.photo.format;
        const imageUpscale = upscale || parseInt(this.getSettingValue("screenshotUpscale") || this.capture.photo.upscale);
        const screenshotSource = source || this.getSettingValue("screenshotSource") || this.capture.photo.source;
        const videoRotation = parseInt(this.getSettingValue("videoRotation") || 0);
        const aspectRatio = this.gameManager.getVideoDimensions("aspect") || 1.333333;
        const gameWidth = this.gameManager.getVideoDimensions("width") || 256;
        const gameHeight = this.gameManager.getVideoDimensions("height") || 224;
        const videoTurned = (videoRotation === 1 || videoRotation === 3);
        let width = this.frontend.canvas.width;
        let height = this.frontend.canvas.height;
        let scaleHeight = imageUpscale;
        let scaleWidth = imageUpscale;
        let scale = 1;
        
        if (screenshotSource === "retroarch") {
            if (width >= height) {
                width = height * aspectRatio;
            } else if (width < height) {
                height = width / aspectRatio;
            }
            this.gameManager.screenshot().then(screenshot => {
                const blob = new Blob([screenshot], { type: "image/png" });
                if (imageUpscale <= 1) {
                    callback(blob, "png");
                } else {
                    scale = imageUpscale;
                    const img = new Image();
                    const screenshotUrl = URL.createObjectURL(blob);
                    img.src = screenshotUrl;
                    img.onload = () => {
                        const canvas = document.createElement("canvas");
                        canvas.width = width * scale;
                        canvas.height = height * scale;
                        const ctx = canvas.getContext("2d", { alpha: false });
                        ctx.imageSmoothingEnabled = false;
                        ctx.scale(scaleWidth, scaleHeight);
                        ctx.drawImage(img, 0, 0, width, height);
                        canvas.toBlob((blob) => {
                            callback(blob, imageFormat);
                            img.remove();
                            URL.revokeObjectURL(screenshotUrl);
                            canvas.remove();
                        }, "image/" + imageFormat, 1);
                    }
                }
            });
        } else if (screenshotSource === "canvas") {
            if (width >= height && !videoTurned) {
                width = height * aspectRatio;
            } else if (width < height && !videoTurned) {
                height = width / aspectRatio;
            } else if (width >= height && videoTurned) {
                width = height * (1/aspectRatio);
            } else if (width < height && videoTurned) {
                width = height / (1/aspectRatio);
            }
            if (imageUpscale === 0) {
                scale = gameHeight / height;
                scaleHeight = scale;
                scaleWidth = scale;
            } else if (imageUpscale > 1) {
                scale = imageUpscale;
            }
            const captureCanvas = document.createElement("canvas");
            captureCanvas.width = width * scale;
            captureCanvas.height = height * scale;
            captureCanvas.style.display = "none";
            const captureCtx = captureCanvas.getContext("2d", { alpha: false });
            captureCtx.imageSmoothingEnabled = false;
            captureCtx.scale(scale, scale);
            const imageAspect = this.frontend.canvas.width / this.frontend.canvas.height;
            const canvasAspect = width / height;
            let offsetX = 0;
            let offsetY = 0;

            if (imageAspect > canvasAspect) {
                offsetX = (this.frontend.canvas.width - width) / -2;
            } else if (imageAspect < canvasAspect) {
                offsetY = (this.frontend.canvas.height - height) / -2;
            }
            const drawNextFrame = () => {
                captureCtx.drawImage(this.frontend.canvas, offsetX, offsetY, this.frontend.canvas.width, this.frontend.canvas.height);
                captureCanvas.toBlob((blob) => {
                    callback(blob, imageFormat);
                    captureCanvas.remove();
                }, "image/" + imageFormat, 1);
            };
            requestAnimationFrame(drawNextFrame);
        }
    }

    takeScreenshot(source, format, upscale) {
        return new Promise((resolve) => {
            this.screenshot(async (blob, returnFormat) => {
                const arrayBuffer = await blob.arrayBuffer();
                const uint8 = new Uint8Array(arrayBuffer);
                resolve({ screenshot: uint8, format: returnFormat });
            }, source, format, upscale);
        });
    }

    collectScreenRecordingMediaTracks(canvasEl, fps) {
        let videoTrack = null;
        const videoTracks = canvasEl.captureStream(fps).getVideoTracks();
        if (videoTracks.length !== 0) {
            videoTrack = videoTracks[0];
        } else {
            if (this.debug) console.error("Unable to capture video stream");
            return null;
        }

        let audioTrack = null;
        if (this.Module.AL && this.Module.AL.currentCtx && this.Module.AL.currentCtx.audioCtx) {
            const alContext = this.Module.AL.currentCtx;
            const audioContext = alContext.audioCtx;

            const gainNodes = [];
            for (let sourceIdx in alContext.sources) {
                gainNodes.push(alContext.sources[sourceIdx].gain);
            }

            const merger = audioContext.createChannelMerger(gainNodes.length);
            gainNodes.forEach(node => node.connect(merger));

            const destination = audioContext.createMediaStreamDestination();
            merger.connect(destination);

            const audioTracks = destination.stream.getAudioTracks();
            if (audioTracks.length !== 0) {
                audioTrack = audioTracks[0];
            }
        }

        const stream = new MediaStream();
        if (videoTrack && videoTrack.readyState === "live") {
            stream.addTrack(videoTrack);
        }
        if (audioTrack && audioTrack.readyState === "live") {
            stream.addTrack(audioTrack);
        }
        return stream;
    }

    screenRecord() {
        const captureFps = this.getSettingValue("screenRecordingFPS") || this.capture.video.fps;
        const captureFormat = this.getSettingValue("screenRecordFormat") || this.capture.video.format;
        const captureUpscale = this.getSettingValue("screenRecordUpscale") || this.capture.video.upscale;
        const captureVideoBitrate = this.getSettingValue("screenRecordVideoBitrate") || this.capture.video.videoBitrate;
        const captureAudioBitrate = this.getSettingValue("screenRecordAudioBitrate") || this.capture.video.audioBitrate;
        const aspectRatio = this.gameManager.getVideoDimensions("aspect") || 1.333333;
        const videoRotation = parseInt(this.getSettingValue("videoRotation") || 0);
        const videoTurned = (videoRotation === 1 || videoRotation === 3);
        let width = 800;
        let height = 600;
        let frameAspect = this.frontend.canvas.width / this.frontend.canvas.height;
        let canvasAspect = width / height;
        let offsetX = 0;
        let offsetY = 0;

        const captureCanvas = document.createElement("canvas");
        const captureCtx = captureCanvas.getContext("2d", { alpha: false });
        captureCtx.fillStyle = "#000";
        captureCtx.imageSmoothingEnabled = false;
        const updateSize = () => {
            width = this.frontend.canvas.width;
            height = this.frontend.canvas.height;
            frameAspect = width / height
            if (width >= height && !videoTurned) {
                width = height * aspectRatio;
            } else if (width < height && !videoTurned) {
                height = width / aspectRatio;
            } else if (width >= height && videoTurned) {
                width = height * (1/aspectRatio);
            } else if (width < height && videoTurned) {
                width = height / (1/aspectRatio);
            }
            canvasAspect = width / height;
            captureCanvas.width = width * captureUpscale;
            captureCanvas.height = height * captureUpscale;
            captureCtx.scale(captureUpscale, captureUpscale);
            if (frameAspect > canvasAspect) {
                offsetX = (this.frontend.canvas.width - width) / -2;
            } else if (frameAspect < canvasAspect) {
                offsetY = (this.frontend.canvas.height - height) / -2;
            }
        }
        updateSize();
        this.addEventListener(this.frontend.canvas, "resize", () => {
            updateSize();
        });

        let animation = true;

        const drawNextFrame = () => {
            captureCtx.drawImage(this.frontend.canvas, offsetX, offsetY, this.frontend.canvas.width, this.frontend.canvas.height);
            if (animation) {
                requestAnimationFrame(drawNextFrame);
            }
        };
        requestAnimationFrame(drawNextFrame);

        const chunks = [];
        const tracks = this.collectScreenRecordingMediaTracks(captureCanvas, captureFps);
        const recorder = new MediaRecorder(tracks, {
            videoBitsPerSecond: captureVideoBitrate,
            audioBitsPerSecond: captureAudioBitrate,
            mimeType: "video/" + captureFormat
        });
        recorder.addEventListener("dataavailable", e => {
            chunks.push(e.data);
        });
        recorder.addEventListener("stop", () => {
            const blob = new Blob(chunks);
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = this.getBaseFileName() + "-" + this.getFileNameTimestamp(new Date()) + "." + captureFormat;
            a.click();

            animation = false;
            captureCanvas.remove();
        });
        recorder.start();

        return recorder;
    }

    enableSaveUpdateEvent() {
        function withGameSaveHash(saveFile, callback) {
            if (saveFile) {
                cyrb53(saveFile).then(digest => callback(digest, saveFile));
            } else {
                console.warn("Save file not found when attempting to hash");
                callback(null, null);
            }
        }

        var recentHash = null;
        if (this.gameManager) { withGameSaveHash(this.gameManager.getSaveFile(false), (hash, _) => { recentHash = hash }) }

        this.on("saveSaveFiles", saveFile => {
            withGameSaveHash(saveFile, (newHash, fileContents) => {
                if (newHash && fileContents && newHash !== recentHash) {
                    recentHash = newHash;
                    this.takeScreenshot(this.capture.photo.source, this.capture.photo.format, this.capture.photo.upscale).then(({ screenshot, format }) => {
                        this.callEvent("saveUpdate", {
                            hash: newHash,
                            save: fileContents,
                            screenshot: screenshot,
                            format: format
                        });
                    })
                }
            })
        })
    }
}

export default EmulatorJS;
