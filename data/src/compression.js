/**
 * Thrown for archives that can't be unpacked (damaged, password protected, ...); the message is meant for the player.
 */
class EJS_ArchiveError extends Error {
    constructor(message) {
        super(message);
        this.name = "EJS_ArchiveError";
    }
}

const WORKERS = {
    "7z": "compression/extract7z.js",
    "zip": "compression/extractzip.js",
    "rar": "compression/extractlibarchive.js",
    "libarchive": "compression/extractlibarchive.js"
};

/**
 * Handles decompression of ZIP, 7Z and RAR archives for the EmulatorJS system.
 * 7z uses the LZMA SDK worker; RAR, and 7z methods that worker lacks, use the libarchive worker.
 *
 * This class provides functionality to detect compressed file formats and extract
 * their contents using web workers for better performance.
 */
class EJS_COMPRESSION {
    /**
     * Creates a new compression handler instance.
     *
     * @param {Object} EJS - The main EmulatorJS instance
     */
    constructor(EJS) {
        this.EJS = EJS;
    }

    /**
     * Detects if the given data represents a compressed archive format.
     *
     * @param {Uint8Array|ArrayBuffer} data - The binary data to analyze
     * @returns {string|null} The detected compression format ('zip', '7z', 'rar') or null if not compressed
     *
     * @description
     * Checks the file signature (magic bytes) at the beginning of the data to identify
     * the compression format. Supports ZIP, 7Z, and RAR formats.
     *
     * @see {@link https://www.garykessler.net/library/file_sigs.html|File Signature Database}
     */
    isCompressed(data) {
            if ((data[0] === 0x50 && data[1] === 0x4B) && ((data[2] === 0x03 && data[3] === 0x04) || (data[2] === 0x05 && data[3] === 0x06) || (data[2] === 0x07 && data[3] === 0x08))) {
                return "zip";
            } else if (data[0] === 0x37 && data[1] === 0x7A && data[2] === 0xBC && data[3] === 0xAF && data[4] === 0x27 && data[5] === 0x1C) {
                return "7z";
            } else if ((data[0] === 0x52 && data[1] === 0x61 && data[2] === 0x72 && data[3] === 0x21 && data[4] === 0x1A && data[5] === 0x07) && ((data[6] === 0x00) || (data[6] === 0x01 && data[7] === 0x00))) {
                return "rar";
            }
            return null;
        }

    /**
     * Decompresses the given data and extracts all files.
     *
     * @param {Uint8Array|ArrayBuffer} data - The compressed data to extract
     * @param {Function} updateMsg - Callback function for progress updates (message, isProgress)
     * @param {Function} fileCbFunc - Callback function called for each extracted file (filename, fileData)
     * @returns {Promise<Object>} Promise that resolves to an object mapping filenames to file data
     *
     * @description
     * Automatically detects the compression format and delegates to the appropriate
     * decompression method. If the data is not compressed, returns it as-is.
     * An archive's buffer is moved to the worker, so `data` is empty afterwards.
     * An archive that can't be unpacked rejects with an EJS_ArchiveError.
     */
    decompress(data, updateMsg, fileCbFunc) {
        const compressed = this.isCompressed(data.slice(0, 10));
        if (compressed === null) {
            if (typeof fileCbFunc === "function") {
                fileCbFunc("!!notCompressedData", data);
            }
            return new Promise(resolve => resolve({ "!!notCompressedData": data }));
        }
        return this.decompressFile(compressed, data, updateMsg, fileCbFunc);
    }

    /**
     * Retrieves the appropriate worker script for the specified compression method.
     *
     * @param {string} method - The compression method ('7z', 'zip', 'rar', or 'libarchive' for 7z the LZMA SDK worker can't decode)
     * @returns {Promise<Blob>} Promise that resolves to a Blob containing the worker script
     *
     * @throws {Error} When network errors occur during file downloads
     */
    getWorkerFile(method) {
        return new Promise(async (resolve, reject) => {
            const path = WORKERS[method] || WORKERS.zip;
            const res = await this.EJS.downloadFile(path, this.EJS.downloadType.support.name, null, false, { responseType: "text", method: "GET" }, false, this.EJS.downloadType.support.dontCache);
            if (res === -1) {
                this.EJS.startGameError("Network Error");
                return;
            }
            const blob = new Blob([res.data.files[0].bytes], {
                type: "application/javascript"
            })
            resolve(blob);
        })
    }

    /**
     * Decompresses a file using the specified compression method.
     *
     * @param {string} method - The compression method ('7z' or 'zip')
     * @param {Uint8Array|ArrayBuffer} data - The compressed data to extract (its buffer is transferred)
     * @param {Function} updateMsg - Callback function for progress updates (message, isProgress)
     * @param {Function} fileCbFunc - Callback function called for each extracted file (filename, fileData)
     * @returns {Promise<Object>} Promise that resolves to an object mapping filenames to file data
     *
     * @description
     * Creates a web worker to handle the decompression process asynchronously.
     * The worker communicates progress updates and extracted files back to the main thread.
     *
     * @example
     * // Message types from worker:
     * // t: 4 - Progress update (current, total, name)
     * // t: 2 - File extracted (file, size, data)
     * // t: 1 - Extraction complete
     */
    decompressFile(method, data, updateMsg, fileCbFunc) {
        return new Promise(async (callback, reject) => {
            const file = await this.getWorkerFile(method);
            const url = URL.createObjectURL(file);
            const worker = new Worker(url);
            const files = {};
            worker.onerror = (e) => {
                URL.revokeObjectURL(url);
                reject(new EJS_ArchiveError("Couldn't unpack the archive: " + (e.message || "worker failed")));
            };
            worker.onmessage = (data) => {
                if (!data.data) return;
                //data.data.t/ 4=progress, 2 is file, 1 is zip done
                if (data.data.t === 4) {
                    const pg = data.data;
                    const num = Math.floor(pg.current / pg.total * 100);
                    if (isNaN(num)) return;
                    const progress = " " + num.toString() + "%";
                    updateMsg(progress, true);
                }
                if (data.data.t === 2) {
                    if (typeof fileCbFunc === "function") {
                        fileCbFunc(data.data.file, data.data.data);
                        files[data.data.file] = true;
                    } else {
                        files[data.data.file] = data.data.data;
                    }
                }
                if (data.data.t === 1) {
                    URL.revokeObjectURL(url);
                    if (data.data.unsupported && method === "7z") {
                        console.log("[EJS] 7z uses a method extract7z.js lacks, unpacking with libarchive");
                        this.decompressFile("libarchive", new Uint8Array(data.data.data), updateMsg, fileCbFunc).then(callback, reject);
                    } else if (data.data.error) {
                        reject(new EJS_ArchiveError("Couldn't unpack the " + (method === "rar" ? "RAR" : method === "zip" ? "zip" : "7z") + " archive: " + data.data.error));
                    } else {
                        callback(files);
                    }
                }
            }
            worker.postMessage(...EJS_COMPRESSION.transferable(data));
        });
    }


    /**
     * postMessage arguments that move the bytes to the worker instead of copying them.
     * A view of part of a larger buffer is copied first, so the rest of that buffer stays usable.
     */
    static transferable(data) {
        let buf;
        if (data instanceof ArrayBuffer) {
            buf = data;
        } else if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength && !(typeof SharedArrayBuffer !== "undefined" && data.buffer instanceof SharedArrayBuffer)) {
            buf = data.buffer;
        } else {
            buf = data.slice().buffer;
        }
        return [buf, [buf]];
    }
}

export { EJS_COMPRESSION, EJS_ArchiveError };
