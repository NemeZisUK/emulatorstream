import { SAVE_ROOT, legacySaveNames, isSharedSaveFolder } from "./savekey.js";
import { syncPureSave, syncDsgSaves, pickHostRestoredSave } from "./hostprofile.js";
import { NEXT_DISC_CONTROL, PREV_DISC_CONTROL } from "./discmenu.js";
import { noStateCores } from "./consts.js";

class EJS_GameManager {
    constructor(Module, EJS) {
        this.EJS = EJS;
        this.Module = Module;
        this.FS = this.Module.FS;
        this.functions = {
            restart: this.Module.cwrap("system_restart", "", []),
            //saveStateInfo: this.Module.cwrap("save_state_info", "string", []),
            loadState: this.Module.cwrap("load_state", "number", ["string", "number"]),
            screenshot: this.Module.cwrap("cmd_take_screenshot", "", []),
            simulateInput: this.Module.cwrap("simulate_input", "null", ["number", "number", "number"]),
            toggleMainLoop: this.Module.cwrap("toggleMainLoop", "null", ["number"]),
            getCoreOptions: this.Module.cwrap("get_core_options", "string", []),
            getCoreOptionsJSON: this.Module.cwrap("get_core_options_json", "string", []),
            setVariable: this.Module.cwrap("ejs_set_variable", "null", ["string", "string"]),
            setCheat: this.Module.cwrap("set_cheat", "null", ["number", "number", "string"]),
            resetCheat: this.Module.cwrap("reset_cheat", "null", []),
            toggleShader: this.Module.cwrap("shader_enable", "null", ["number"]),
            getDiskCount: this.Module.cwrap("get_disk_count", "number", []),
            getCurrentDisk: this.Module.cwrap("get_current_disk", "number", []),
            setCurrentDisk: this.Module.cwrap("set_current_disk", "null", ["number"]),
            getSaveFilePath: this.Module.cwrap("save_file_path", "string", []),
            saveSaveFiles: this.Module.cwrap("cmd_savefiles", "", []),
            supportsStates: this.Module.cwrap("supports_states", "number", []),
            loadSaveFiles: this.Module.cwrap("refresh_save_files", "null", []),
            toggleFastForward: this.Module.cwrap("toggle_fastforward", "null", ["number"]),
            setFastForwardRatio: this.Module.cwrap("set_ff_ratio", "null", ["number"]),
            toggleRewind: this.Module.cwrap("toggle_rewind", "null", ["number"]),
            setRewindGranularity: this.Module.cwrap("set_rewind_granularity", "null", ["number"]),
            toggleSlowMotion: this.Module.cwrap("toggle_slow_motion", "null", ["number"]),
            setSlowMotionRatio: this.Module.cwrap("set_sm_ratio", "null", ["number"]),
            getFrameNum: this.Module.cwrap("get_current_frame_count", "number", [""]),
            setVSync: this.Module.cwrap("set_vsync", "null", ["number"]),
            setVideoRoation: this.Module.cwrap("set_video_rotation", "null", ["number"]),
            getVideoDimensions: this.Module.cwrap("get_video_dimensions", "number", ["string"]),
            setKeyboardEnabled: this.Module.cwrap("ejs_set_keyboard_enabled", "null", ["number"]),
            setControllerPortDevice: this.Module.cwrap("ejs_set_controller_port_device", "null", ["number", "number"]),
            getControllerPortInfo: this.Module.cwrap("ejs_get_controller_port_info", "string", [])
        }

        this.writeFile("/home/web_user/.config/retroarch/retroarch.cfg", this.getRetroArchCfg());

        this.writeConfigFile();
        this.initShaders();
        this.setupPreLoadSettings();

        this.EJS.on("exit", () => {
            if (this.EJS.coreShutDown) {
                // The core already closed its content (save files written); only sync them
                this.EJS.writeBackDisks();
                this.saveSaveFiles();
            } else if (!this.EJS.failedToStart) {
                this.EJS.saveAutoState("exit");
                this.EJS.writeBackDisks();
                this.saveSaveFiles();
                this.functions.restart();
                this.saveSaveFiles();
            }
            this.toggleMainLoop(0);
            this.EJS.finishSaves();
            setTimeout(() => {
                try {
                    this.Module.abort();
                } catch(e) {
                    console.warn(e);
                };
            }, 1000);
        })
    }
    setupPreLoadSettings() {
        this.Module.callbacks.setupCoreSettingFile = (filePath) => {
            if (this.EJS.debug) console.log("Setting up core settings with path:", filePath);
            this.writeFile(filePath, this.withPackageDefaults(this.EJS.getCoreSettings()));
        }
    }
    // Hosts may replace getCoreSettings(); core package defaults still apply for keys it leaves out
    withPackageDefaults(text) {
        text = text || "";
        const defaults = (this.EJS.defaultCoreOpts && this.EJS.defaultCoreOpts.settings) || {};
        const present = new Set(text.split("\n").map((line) => line.split("=")[0].trim()).filter(Boolean));
        let extra = "";
        for (const k in defaults) {
            if (!present.has(k)) extra += k + ' = "' + defaults[k] + '"\n';
        }
        if (extra && text && !text.endsWith("\n")) text += "\n";
        return text + extra;
    }
    // Saves live in memory; savestore.js fills the game's folder before start and stores changes
    mountFileSystems() {
        this.mkdir("/data");
        this.mkdir(SAVE_ROOT);
        return Promise.resolve();
    }
    // Old IDBFS save files copied back into the shared layout, so prepareSaveDir can move this game's ones
    restoreLegacySaves(files) {
        for (const f of files) {
            if (!f.path.startsWith(SAVE_ROOT + "/") || this.FS.analyzePath(f.path).exists) continue;
            try {
                this.writeFile(f.path, f.data);
            } catch (e) {
                console.warn("[EJS SAVES] Could not restore " + f.path, e);
            }
        }
    }
    // Sync view of one game folder for EJS_SaveSync (paths relative to dir)
    saveFolderFS(dir) {
        return {
            list: () => this.listSaveFiles(false, dir),
            read: (path) => this.FS.readFile(dir + "/" + path),
            write: (path, data) => this.writeFile(dir + "/" + path, data),
            remove: (path) => this.FS.unlink(dir + "/" + path)
        };
    }
    /**
     * Points RetroArch's save folder at the game's own folder (identity.dir) and moves this game's files out of
     * the flat save folder when the game folder doesn't have them yet. Returns the names moved.
     */
    prepareSaveDir(identity, bootPath) {
        const moved = [];
        this.writeFile(identity.dir + "/.keep", new Uint8Array(0));
        this.FS.unlink(identity.dir + "/.keep");
        const entries = (dir) => {
            const files = [], dirs = [];
            let names = [];
            try {
                names = this.FS.readdir(dir);
            } catch (e) {}
            for (const n of names) {
                if (n === "." || n === "..") continue;
                try {
                    const mode = this.FS.stat(dir + "/" + n).mode;
                    if (this.FS.isFile(mode)) files.push(n);
                    else if (this.FS.isDir(mode)) dirs.push(n);
                } catch (e) {}
            }
            return { files, dirs };
        };
        const move = (rel) => {
            const to = identity.dir + "/" + rel;
            if (this.FS.analyzePath(to).exists) return;
            try {
                if (rel.includes("/")) this.mkdir(identity.dir + "/" + rel.split("/")[0]);
                this.FS.rename(SAVE_ROOT + "/" + rel, to);
                moved.push(rel);
            } catch (e) {
                console.warn("[EJS SAVES] Could not move " + rel, e);
            }
        };
        // Shared layout: SAVE_ROOT/<file> and SAVE_ROOT/<core folder>/<file>
        const root = entries(SAVE_ROOT);
        for (const name of legacySaveNames(root.files, bootPath)) move(name);
        for (const sub of root.dirs.filter(isSharedSaveFolder)) {
            for (const name of legacySaveNames(entries(SAVE_ROOT + "/" + sub).files, bootPath)) move(sub + "/" + name);
        }
        this.saveDir = identity.dir;
        this.writeFile("/home/web_user/.config/retroarch/retroarch.cfg", this.getRetroArchCfg());
        return moved;
    }
    // Every file under the game's save folder: [{ path (relative), size, mtime, data? }]
    listSaveFiles(withData, dir) {
        const root = dir || this.saveDir || SAVE_ROOT;
        const out = [];
        const walk = (dir, rel) => {
            let names;
            try {
                names = this.FS.readdir(dir);
            } catch (e) {
                return;
            }
            for (const n of names) {
                if (n === "." || n === "..") continue;
                const full = dir + "/" + n;
                const st = this.FS.stat(full);
                if (this.FS.isDir(st.mode)) {
                    if (dir === SAVE_ROOT && root === SAVE_ROOT) continue;
                    walk(full, rel + n + "/");
                } else if (this.FS.isFile(st.mode)) {
                    const f = { path: rel + n, size: st.size, mtime: new Date(st.mtime).getTime() };
                    if (withData) f.data = this.FS.readFile(full);
                    out.push(f);
                }
            }
        };
        walk(root, "");
        return out;
    }
    writeConfigFile() {
        if (!this.EJS.defaultCoreOpts.file || !this.EJS.defaultCoreOpts.settings) {
            return;
        }
        let output = "";
        for (const k in this.EJS.defaultCoreOpts.settings) {
            output += k + ' = "' + this.EJS.defaultCoreOpts.settings[k] + '"\n';
        }

        this.writeFile("/home/web_user/retroarch/userdata/config/" + this.EJS.defaultCoreOpts.file, output);
    }
    loadExternalFiles() {
        return new Promise(async (resolve, reject) => {
            if (this.EJS.config.externalFiles && this.EJS.config.externalFiles.constructor.name === "Object") {
                for (const key in this.EJS.config.externalFiles) {
                    await new Promise(async (done) => {
                        try {
                            const url = this.EJS.config.externalFiles[key];
                            
                            const cacheItem = await this.EJS.downloadFile(
                                url,
                                this.EJS.downloadType.support.name,
                                null,          // progress callback
                                true,          // notWithPath (URL is already absolute)
                                { responseType: "arraybuffer" },  // opts (was null → causes crash)
                                false,         // forceExtract
                                this.EJS.downloadType.support.dontCache,
                                false          // dontExtract
                            );
                            
                            let path = key;
                            if (key.trim().endsWith("/")) {
                                // Extract to directory
                                for (let i = 0; i < cacheItem.data.files.length; i++) {
                                    const file = cacheItem.data.files[i];
                                    this.writeFile(path + file.filename, file.bytes);
                                }
                            } else {
                                // Write single file (or first file from archive)
                                if (cacheItem.data.files.length > 0) {
                                    this.writeFile(path, cacheItem.data.files[0].bytes);
                                }
                            }
                            done();
                        } catch (e) {
                            if (this.EJS.debug) console.warn("Failed to fetch file from '" + this.EJS.config.externalFiles[key] + "'. Make sure the file exists.", e);
                            done();
                        }
                    })
                }
            }
            resolve();
        });
    }
    writeFile(path, data) {
        const parts = path.split("/");
        let current = "/";
        for (let i = 0; i < parts.length - 1; i++) {
            if (!parts[i].trim()) continue;
            current += parts[i] + "/";
            this.mkdir(current);
        }
        this.FS.writeFile(path, data);
    }
    mkdir(path) {
        try {
            this.FS.mkdir(path);
        } catch(e) {}
    }
    getSampleRate() {
        let detectedSampleRate = 44100;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                const ac = new AudioCtx();
                if (ac.sampleRate) {
                    detectedSampleRate = ac.sampleRate;
                }
                ac.close();
            }
        } catch(e) {}
        return detectedSampleRate;
    }
    getRetroArchCfg() {
        let cfg = "autosave_interval = 60\n" +
            "screenshot_directory = \"/\"\n" +
            "block_sram_overwrite = false\n" +
            "video_gpu_screenshot = false\n" +
            "audio_latency = 64\n" +
            "audio_out_rate = " + this.getSampleRate() + "\n" +
            "video_top_portrait_viewport = true\n" +
            "video_vsync = true\n" +
            "video_smooth = false\n" +
            "fastforward_ratio = 3.0\n" +
            "slowmotion_ratio = 3.0\n" +
            (this.EJS.rewindEnabled && !this.EJS.hardcoreActive() ? "rewind_enable = true\nrewind_granularity = 6\n" : "") +
            "savefile_directory = \"" + (this.saveDir || SAVE_ROOT) + "\"\n" +
            (this.EJS.biosRoot() !== "/" ? "system_directory = \"" + this.EJS.biosRoot().replace(/\/$/, "") + "\"\n" : "") +
            (this.EJS.cheevos ? this.EJS.cheevos.cfgLines() : "cheevos_enable = false\n");

        if (this.EJS.retroarchOpts && Array.isArray(this.EJS.retroarchOpts)) {
            this.EJS.retroarchOpts.forEach((option) => {
                let selected = this.EJS.preGetSetting(option.name);
                if (selected === undefined || selected === null) {
                    selected = option.value !== undefined ? option.value : option.default;
                }
                if (selected !== undefined && selected !== null) {
                    const value = option.isString === false ? selected : '"' + selected + '"';
                    cfg += option.name + " = " + value + "\n";
                }
            });
        }
        return cfg;
    }
    writeBootupBatchFile() {
        const data = `
SET BLASTER=A220 I7 D1 H5 T6

@ECHO OFF
mount A / -t floppy
SET PATH=Z:\;A:\
mount c /emulator/c
c:
IF EXIST AUTORUN.BAT CALL AUTORUN.BAT
`;
        const filename = "BOOTUP.BAT";
        this.FS.writeFile("/" + filename, data);
        return filename;
    }
    initShaders() {
        if (!this.EJS.shaders) return;
        this.mkdir("/shader");
        for (const shaderFileName in this.EJS.shaders) {
            const shader = this.EJS.shaders[shaderFileName];
            if (typeof shader === "string") {
                this.FS.writeFile(`/shader/${shaderFileName}`, shader);
            }
        }
    }
    clearEJSResetTimer() {
        if (this.EJS.resetTimeout) {
            clearTimeout(this.EJS.resetTimeout);
            delete this.EJS.resetTimeout;
        }
    }
    restart() {
        this.clearEJSResetTimer();
        this.pureRestartPending = false;
        this.functions.restart();
    }
    getState() {
        if (noStateCores.includes(this.EJS.getCore())) throw new Error("Save states aren't supported with " + this.EJS.getCore());
        return this.Module.EmulatorJSGetState();
    }
    loadState(state) {
        if (this.EJS.hardcoreBlocks("loadState")) return false;
        if (noStateCores.includes(this.EJS.getCore())) return false;
        try {
            this.FS.unlink("game.state");
        } catch(e) {}
        this.FS.writeFile("/game.state", state);
        this.clearEJSResetTimer();
        this.functions.loadState("game.state", 0);
        setTimeout(() => {
            try {
                this.FS.unlink("game.state");
            } catch(e) {}
        }, 5000)
    }
    screenshot() {
        try {
            this.FS.unlink("/screenshot.png");
        } catch(e) {}
        this.functions.screenshot();
        return new Promise(async resolve => {
            while (1) {
                try {
                    this.FS.stat("/screenshot.png");
                    return resolve(this.FS.readFile("/screenshot.png"));
                } catch(e) {}
                await new Promise(res => setTimeout(res, 50));
            }
        })
    }
    quickSave(slot) {
        if (!slot) slot = 1;
        let name = slot + "-quick.state";
        try {
            this.FS.unlink(name);
        } catch(e) {}
        try {
            let data = this.getState();
            this.FS.writeFile("/" + name, data);
        } catch(e) {
            return false;
        }
        return true;
    }
    quickLoad(slot) {
        if (!slot) slot = 1;
        if (this.EJS.hardcoreBlocks("loadState")) return;
        (async () => {
            let name = slot + "-quick.state";
            this.clearEJSResetTimer();
            this.functions.loadState(name, 0);
        })();
    }
    simulateInput(player, index, value) {
        if (index === NEXT_DISC_CONTROL || index === PREV_DISC_CONTROL) {
            if (value) this.EJS.stepDisc(index === NEXT_DISC_CONTROL ? 1 : -1);
            return;
        }
        if (this.EJS.isNetplay) {
            this.EJS.netplay.simulateInput(player, index, value);
            return;
        }
        if ([24, 25, 26, 27, 28, 29].includes(index)) {
            if (index === 24 && value === 1) {
                this.EJS.saveStateToSlot();
            }
            if (index === 25 && value === 1) {
                this.EJS.loadStateFromSlot();
            }
            if (index === 26 && value === 1) {
                let newSlot;
                try {
                    newSlot = parseFloat(this.EJS.frontend.settings["save-state-slot"] ? this.EJS.frontend.settings["save-state-slot"] : "1") + 1;
                } catch(e) {
                    newSlot = 1;
                }
                if (newSlot > 9) newSlot = 1;
                this.EJS.frontend.displayMessage("SET SAVE STATE SLOT TO", undefined, " " + newSlot);
                this.EJS.frontend.changeSettingOption("save-state-slot", newSlot.toString());
            }
            if (index === 27) {
                this.functions.toggleFastForward(this.EJS.isFastForward ? !value : value);
            }
            if (index === 29 && !(value && this.EJS.hardcoreBlocks("slowMotion"))) {
                this.functions.toggleSlowMotion(this.EJS.isSlowMotion ? !value : value);
            }
            if (index === 28 && !(value && this.EJS.hardcoreBlocks("rewind"))) {
                if (this.EJS.rewindEnabled) {
                    this.functions.toggleRewind(value);
                }
            }
            return;
        }
        this.functions.simulateInput(player, index, value);
    }
    getFileNames() {
        if (this.EJS.getCore() === "picodrive") {
            return ["bin", "gen", "smd", "md", "32x", "cue", "iso", "sms", "68k", "chd"];
        } else {
            return ["toc", "ccd", "exe", "pbp", "chd", "img", "bin", "iso"];
        }
    }
    createCueFile(fileNames) {
        try {
            if (fileNames.length > 1) {
                fileNames = fileNames.filter((item) => {
                    return this.getFileNames().includes(item.split(".").pop().toLowerCase());
                })
                fileNames = fileNames.sort((a, b) => {
                    if (isNaN(a.charAt()) || isNaN(b.charAt())) throw new Error("Incorrect file name format");
                    return (parseInt(a.charAt()) > parseInt(b.charAt())) ? 1 : -1;
                })
            }
        } catch(e) {
            if (fileNames.length > 1) {
                console.warn("Could not auto-create cue file(s).");
                return null;
            }
        }
        for (let i = 0; i < fileNames.length; i++) {
            if (fileNames[i].split(".").pop().toLowerCase() === "ccd") {
                console.warn("Did not auto-create cue file(s). Found a ccd.");
                return null;
            }
        }
        if (fileNames.length === 0) {
            console.warn("Could not auto-create cue file(s).");
            return null;
        }
        let baseFileName = fileNames[0].split("/").pop();
        if (baseFileName.includes(".")) {
            baseFileName = baseFileName.substring(0, baseFileName.length - baseFileName.split(".").pop().length - 1);
        }
        for (let i = 0; i < fileNames.length; i++) {
            const contents = " FILE \"" + fileNames[i] + "\" BINARY\n  TRACK 01 MODE1/2352\n   INDEX 01 00:00:00";
            this.FS.writeFile("/" + baseFileName + "-" + i + ".cue", contents);
        }
        if (fileNames.length > 1) {
            let contents = "";
            for (let i = 0; i < fileNames.length; i++) {
                contents += "/" + baseFileName + "-" + i + ".cue\n";
            }
            this.FS.writeFile("/" + baseFileName + ".m3u", contents);
        }
        return (fileNames.length === 1) ? baseFileName + "-0.cue" : baseFileName + ".m3u";
    }
    // A core's data files (cores/<zipName>), unpacked into dir in the system folder
    loadCoreAssets(zipName, dir) {
        return new Promise(async (resolve, reject) => {
            try {
                const res = await this.EJS.downloadFile("cores/" + zipName, this.EJS.downloadType.core.name, null, false, { responseType: "arraybuffer", method: "GET" }, true, this.EJS.downloadType.core.dontCache);
                if (res === -1) {
                    throw new Error("Failed to download " + zipName);
                }
                const cacheItem = res.data;

                this.mkdir(dir);

                for (let i = 0; i < cacheItem.files.length; i++) {
                    const file = cacheItem.files[i];
                    const path = dir + "/" + file.filename;
                    const paths = path.split("/");
                    let cp = "";
                    for (let j = 0; j < paths.length - 1; j++) {
                        if (paths[j] === "") continue;
                        cp += "/" + paths[j];
                        if (!this.FS.analyzePath(cp).exists) {
                            this.FS.mkdir(cp);
                        }
                    }
                    if (!path.endsWith("/")) {
                        this.FS.writeFile(path, file.bytes);
                    }
                }
                resolve();
            } catch (error) {
                this.EJS.frontend.setLoadingText("Network Error");
                this.EJS.frontend.textElem.style.color = "red";
                reject(error);
            }
        })
    }
    setVSync(enabled) {
        this.functions.setVSync(enabled);
    }
    toggleMainLoop(playing) {
        this.functions.toggleMainLoop(playing);
    }
    getCoreOptions() {
        return this.functions.getCoreOptions();
    }
    // Core options with the data the libretro core options v2 interface provides:
    // human readable descriptions, value labels, info text and visibility.
    // Returns null on cores built before get_core_options_json was exported.
    getCoreOptionsJSON() {
        if (!this.Module["_get_core_options_json"]) return null;
        try {
            const data = JSON.parse(this.functions.getCoreOptionsJSON());
            return (data && Array.isArray(data.options) && data.options.length) ? data : null;
        } catch(e) {
            if (this.EJS.debug) console.warn("Failed to read core options:", e);
            return null;
        }
    }
    setVariable(option, value) {
        this.functions.setVariable(option, value);
    }
    setCheat(index, enabled, code) {
        if (enabled && this.EJS.hardcoreBlocks("cheats", true)) return;
        this.functions.setCheat(index, enabled, code);
    }
    resetCheat() {
        this.functions.resetCheat();
    }
    toggleShader(active) {
        this.functions.toggleShader(active);
    }
    getDiskCount() {
        return this.functions.getDiskCount();
    }
    getCurrentDisk() {
        return this.functions.getCurrentDisk();
    }
    setCurrentDisk(disk) {
        this.functions.setCurrentDisk(disk);
    }
    getSaveFilePath() {
        return this.functions.getSaveFilePath();
    }
    // Hosts that sync one save file get DOSBox Pure's .pure.zip through the .srm (hostprofile.js)
    syncPureSave(direction) {
        const host = this.EJS.hostProfile;
        if (!host || !host.singleSaveFile || this.EJS.getCore() !== "dosbox_pure") return false;
        try {
            return syncPureSave(this.FS, this.getSaveFilePath(), direction, (path, data) => this.writeFile(path, data));
        } catch (e) {
            console.warn("[EJS SAVES] DOSBox Pure save copy failed", e);
            return false;
        }
    }
    // Hosts that sync one save file get the Doom cores' savegame files (.dsg / .zds) through it (hostprofile.js)
    syncDsgSaves(direction) {
        const host = this.EJS.hostProfile;
        const core = this.EJS.getCore();
        if (!host || !host.singleSaveFile || (core !== "prboom" && core !== "uzdoom")) return false;
        try {
            return syncDsgSaves(this.FS, this.getSaveFilePath(), direction, (path, data) => this.writeFile(path, data), core);
        } catch (e) {
            console.warn("[EJS SAVES] Doom save copy failed", e);
            return false;
        }
    }
    saveSaveFiles() {
        // Hosts may call this on a timer while the game is still loading; the core can't save before it runs
        if (!this.EJS.started || this.EJS.failedToStart) return;
        this.functions.saveSaveFiles();
        this.syncPureSave("out");
        this.syncDsgSaves("out");
        this.EJS.callEvent("saveSaveFiles", this.getSaveFile(false));
        this.EJS.storeSaves();
    }
    supportsStates() {
        if (noStateCores.includes(this.EJS.getCore())) return false;
        return !!this.functions.supportsStates();
    }
    setControllerPortDevice(port, device) {
        this.functions.setControllerPortDevice(port, device);
    }
    getControllerPortInfo() {
        return this.functions.getControllerPortInfo();
    }
    getSaveFile(save) {
        if (!this.EJS.started || this.EJS.failedToStart) return null;
        if (save !== false) {
            this.saveSaveFiles();
        }
        const path = this.getSaveFilePath();
        if (!path) return null;
        // Cores without a save file (e.g. prboom outside single-save hosts) report the save folder itself
        const found = this.FS.analyzePath(path);
        return found.exists && !this.FS.isDir(found.object.mode) ? this.FS.readFile(path) : null;
    }
    // Hosts that restore by path write into SAVE_ROOT/<core folder> (the shared layout) without creating it
    prepareHostRestoreFolder() {
        const host = this.EJS.hostProfile;
        if (!host || !host.restoresByPath) return null;
        try {
            const parts = String(this.getSaveFilePath() || "").split("/");
            const folder = parts.length > 2 ? parts[parts.length - 2] : "";
            if (!folder || !isSharedSaveFolder(folder)) return null;
            this.mkdir(SAVE_ROOT + "/" + folder);
            return SAVE_ROOT + "/" + folder;
        } catch (e) {
            console.warn("[EJS SAVES] Could not create the shared save folder", e);
            return null;
        }
    }
    // Hosts that restore a save to the path they stored it under (an older player's layout): copy it to where the core looks
    adoptHostSave() {
        const host = this.EJS.hostProfile;
        if (!host || !host.restoresByPath) return null;
        try {
            const target = this.getSaveFilePath();
            if (!target) return null;
            const files = [];
            const walk = (dir) => {
                let names;
                try {
                    names = this.FS.readdir(dir);
                } catch (e) {
                    return;
                }
                for (const n of names) {
                    if (n === "." || n === "..") continue;
                    const full = dir + "/" + n;
                    const st = this.FS.stat(full);
                    if (this.FS.isDir(st.mode)) walk(full);
                    else if (this.FS.isFile(st.mode)) files.push({ path: full, mtime: new Date(st.mtime).getTime() });
                }
            };
            walk(SAVE_ROOT);
            const cwd = this.FS.cwd();
            if (cwd && cwd !== "/") walk(cwd.replace(/\/$/, "") + SAVE_ROOT);
            const own = this.FS.analyzePath(target).exists ? new Date(this.FS.stat(target).mtime).getTime() : -Infinity;
            const from = pickHostRestoredSave(files, target, this.saveSessionStart || 0, own);
            if (!from) return null;
            this.writeFile(target, this.FS.readFile(from));
            if (this.EJS.debug) console.log("[EJS SAVES] Host save " + from + " -> " + target);
            return from;
        } catch (e) {
            console.warn("[EJS SAVES] Could not take the host's save", e);
            return null;
        }
    }
    loadSaveFiles() {
        this.clearEJSResetTimer();
        this.adoptHostSave();
        this.syncDsgSaves("in");
        // DOSBox Pure reads its save only when it mounts C:, so a running game needs a reset (once, unless the host resets)
        if (this.syncPureSave("in") && this.EJS.started) {
            this.pureRestartPending = true;
            setTimeout(() => {
                if (this.pureRestartPending) this.restart();
            }, 0);
        }
        this.functions.loadSaveFiles();
    }
    setFastForwardRatio(ratio) {
        this.functions.setFastForwardRatio(ratio);
    }
    toggleFastForward(active) {
        this.functions.toggleFastForward(active);
    }
    setSlowMotionRatio(ratio) {
        this.functions.setSlowMotionRatio(ratio);
    }
    toggleSlowMotion(active) {
        this.functions.toggleSlowMotion(active);
    }
    setRewindGranularity(value) {
        this.functions.setRewindGranularity(value);
    }
    getFrameNum() {
        return this.functions.getFrameNum();
    }
    setVideoRotation(rotation) {
        this.functions.setVideoRoation(rotation);
    }
    getVideoDimensions(type) {
        try {
            return this.functions.getVideoDimensions(type);
        } catch(e) {
            console.warn(e);
        }
    }
    setKeyboardEnabled(enabled) {
        this.functions.setKeyboardEnabled(enabled === true ? 1 : 0);
    }
    setAltKeyEnabled(enabled) {
        this.functions.setKeyboardEnabled(enabled === true ? 3 : 2);
    }
    listDir(path, indent = "") {
        const skipPaths = ["/dev", "/proc", "/sys"];
        if (skipPaths.includes(path)) {
            console.warn(`Skipping directory listing for ${path}`);
            return;
        }
        try {
            const entries = this.FS.readdir(path);
            for (const entry of entries) {
                if (entry === "." || entry === "..") continue;
                const fullPath = path === "/" ? `/${entry}` : `${path}/${entry}`;
                if (skipPaths.some(skip => fullPath.startsWith(skip))) continue;
                const stat = this.FS.stat(fullPath);
                if (this.FS.isDir(stat.mode)) {
                    console.log(`${indent}[DIR] ${fullPath}`);
                    this.listDir(fullPath, indent + "  ");
                } else {
                    console.log(`${indent}${fullPath}`);
                }
            }
        } catch (e) {
            console.warn("Error reading directory:", path, e);
        }
    }
}

export { EJS_GameManager };
