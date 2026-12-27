// EmulatorStream.js 7z extractor worker glue. SPDX-License-Identifier: GPL-3.0-or-later
// In: one message with the archive (ArrayBuffer or typed array). Out: {t:4} progress, {t:2} file, {t:1} done
// ({t:1, error} on failure, {t:1, unsupported, data} hands the archive back for extractlibarchive.js).
var esPending = null;
var esReady = false;

function esRun(d) {
    Module.esInput = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    try {
        _es_extract(Module.esInput.length);
    } catch (e) {
        console.error("extract7z:", e);
        postMessage({ t: 1, error: String(e && e.message || e) });
    }
    Module.esInput = null;
    close();
}

Module.onRuntimeInitialized = function() {
    esReady = true;
    if (esPending) esRun(esPending);
};

onmessage = function(e) {
    if (esReady) esRun(e.data);
    else esPending = e.data;
};
