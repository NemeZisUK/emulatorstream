// EmulatorStream.js auto-indexer for game servers: answers "<zip>.esidx" requests with a ready index or with build
// progress, building missing indexes one at a time in a worker thread into its own folder. The game folder is only
// read. Used by dev-server.mjs (--index-dir, --auto-index); protocol in docs/streaming-protocol.md §2.5.2.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import fs from "node:fs";
import path from "node:path";
import { buildOrMark, indexState, indexableMembers, DEFAULT_MIN_SIZE_MIB } from "./seekindex.mjs";

if (!isMainThread && workerData && workerData.esIndexer) {
    parentPort.on("message", ({ zip, idx, opts }) => {
        try {
            const r = buildOrMark(zip, idx, { ...opts, quiet: true, onProgress: (done, total) => parentPort.postMessage({ type: "progress", done, total }) });
            parentPort.postMessage({ type: "done", size: r ? r.size : 0 });
        } catch (e) {
            fs.rmSync(idx + ".tmp", { force: true });
            parentPort.postMessage({ type: "error", message: e.message });
        }
    });
}

const stampOf = (file) => { const st = fs.statSync(file); return st.size + "-" + Math.floor(st.mtimeMs); };

export class AutoIndexer {
    /**
     * @param {object} o gamesDir (read only), indexDir (written), auto (build missing ones, default true),
     *   stepKiB, minSizeMiB, log(line)
     */
    constructor(o) {
        this.gamesDir = path.resolve(o.gamesDir);
        this.indexDir = path.resolve(o.indexDir);
        this.auto = o.auto !== false;
        this.opts = { stepKiB: o.stepKiB, minSizeMiB: o.minSizeMiB ?? DEFAULT_MIN_SIZE_MIB };
        this.log = o.log || console.log;
        this.jobs = new Map();
        this.queue = [];
        this.failed = new Map();
        this.worker = null;
        this.current = null;
        fs.mkdirSync(this.indexDir, { recursive: true });
    }

    /**
     * What to answer for a request of `<zipFile>.esidx` (zipFile = absolute path inside gamesDir):
     * { file } = serve this index, { job } = being built (202 + progress), null = 404 (nothing to index, failed, off)
     */
    status(zipFile) {
        const rel = path.relative(this.gamesDir, zipFile);
        if (rel.startsWith("..") || path.isAbsolute(rel) || !/\.zip$/i.test(zipFile)) return null;
        const beside = zipFile + ".esidx", own = path.join(this.indexDir, rel + ".esidx");
        // Running job first: a stat of the zip can wait seconds behind the worker's reads on a slow share
        const job = this.jobs.get(own);
        if (job) return { job: this.view(job) };
        if (indexState(zipFile, beside) === "fresh") return { file: beside };
        const state = indexState(zipFile, own);
        if (state === "fresh") return { file: own };
        if (state !== "missing" || !this.auto) return null;
        try {
            const stamp = stampOf(zipFile);
            if (this.failed.get(own) === stamp) return null;
            // Central directory only: zips with no big Deflate member get the "nothing to index" marker straight away
            const members = indexableMembers(zipFile, this.opts.minSizeMiB);
            if (!members.length) { buildOrMark(zipFile, own, this.opts); return null; }
            const j = { rel, zip: zipFile, idx: own, stamp, done: 0, total: members.reduce((n, m) => n + m.size, 0), started: 0 };
            this.jobs.set(own, j);
            this.queue.push(j);
            this.log(`[indexer] queued ${rel} (${(j.total / 1048576).toFixed(0)} MB to index)`);
            this.next();
            return { job: this.view(j) };
        } catch (e) {
            this.log(`[indexer] ${rel}: ${e.message}`);
            return null;
        }
    }

    view(j) {
        const elapsed = j.started ? (Date.now() - j.started) / 1000 : 0;
        // No estimate until the read speed has settled
        const rate = elapsed >= 5 && j.done >= j.total * 0.03 ? j.done / elapsed : 0;
        const ahead = this.queue.indexOf(j);
        return {
            done: j.done, total: j.total, queued: ahead < 0 ? 0 : ahead + (this.current ? 1 : 0),
            etaSeconds: rate ? Math.ceil((j.total - j.done) / rate) : null
        };
    }

    next() {
        if (this.current || !this.queue.length) return;
        const j = this.current = this.queue.shift();
        j.started = Date.now();
        if (!this.worker) {
            this.worker = new Worker(new URL(import.meta.url), { workerData: { esIndexer: true } });
            this.worker.unref();
            this.worker.on("message", (m) => this.onMessage(m));
            this.worker.on("error", (e) => this.onMessage({ type: "error", message: e.message }));
            this.worker.on("exit", () => { this.worker = null; });
        }
        this.worker.postMessage({ zip: j.zip, idx: j.idx, opts: this.opts });
    }

    onMessage(m) {
        const j = this.current;
        if (!j) return;
        if (m.type === "progress") { j.done = m.done; return; }
        const secs = ((Date.now() - j.started) / 1000).toFixed(0);
        if (m.type === "done") this.log(`[indexer] built ${j.rel}: ${(m.size / 1048576).toFixed(1)} MB in ${secs} s`);
        else { this.failed.set(j.idx, j.stamp); this.log(`[indexer] FAILED ${j.rel}: ${m.message}`); }
        this.jobs.delete(j.idx);
        this.current = null;
        this.next();
    }
}
