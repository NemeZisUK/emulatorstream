/* EmulatorStream.js RAR / 7z extractor (worker), built on libarchive (BSD-2-Clause).
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Handles RAR 1.5-4.x, RAR5 and the 7z archives extract7z.js can't decode (Deflate, BZip2, ...).
 * The archive stays in a JS Uint8Array (Module.esInput); libarchive reads it in chunks through js_read().
 * Each extracted file is handed to js_file(), progress to js_progress(), the result to js_done().
 */
#include <emscripten.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <archive.h>
#include <archive_entry.h>

#define kChunk ((size_t)1 << 20)

EM_JS(void, js_read, (double pos, void *buf, size_t n), {
    buf >>>= 0; n >>>= 0;
    HEAPU8.set(Module.esInput.subarray(pos, pos + n), buf);
});

EM_JS(void, js_file, (const char *name, const unsigned char *data, size_t size), {
    name >>>= 0; data >>>= 0; size >>>= 0;
    const bytes = HEAPU8.slice(data, data + size);
    postMessage({ t: 2, file: UTF8ToString(name), size: size, data: bytes }, [bytes.buffer]);
});

EM_JS(void, js_progress, (double current, double total), {
    postMessage({ t: 4, current: current, total: total, name: "" });
});

EM_JS(void, js_done, (const char *error), {
    error >>>= 0;
    if (error) {
        const msg = UTF8ToString(error);
        console.error("extractlibarchive: " + msg);
        postMessage({ t: 1, error: msg });
    } else {
        postMessage({ t: 1 });
    }
});

typedef struct {
    la_int64_t pos;
    la_int64_t size;
    unsigned char *buf;
} JsInput;

static la_ssize_t in_read(struct archive *a, void *data, const void **out) {
    JsInput *in = (JsInput *)data;
    la_int64_t rem = in->size - in->pos;
    size_t n = rem < (la_int64_t)kChunk ? (size_t)rem : kChunk;
    (void)a;
    if (n) js_read((double)in->pos, in->buf, n);
    in->pos += (la_int64_t)n;
    *out = in->buf;
    return (la_ssize_t)n;
}

static la_int64_t in_skip(struct archive *a, void *data, la_int64_t request) {
    JsInput *in = (JsInput *)data;
    la_int64_t rem = in->size - in->pos;
    (void)a;
    if (request > rem) request = rem;
    if (request < 0) request = 0;
    in->pos += request;
    return request;
}

static la_int64_t in_seek(struct archive *a, void *data, la_int64_t offset, int whence) {
    JsInput *in = (JsInput *)data;
    la_int64_t base;
    (void)a;
    switch (whence) {
        case SEEK_SET: base = 0; break;
        case SEEK_CUR: base = in->pos; break;
        case SEEK_END: base = in->size; break;
        default: return ARCHIVE_FATAL;
    }
    base += offset;
    if (base < 0 || base > in->size) return ARCHIVE_FATAL;
    in->pos = base;
    return base;
}

static char g_error[512];

static const char *set_error(const char *what, struct archive *a) {
    const char *detail = a ? archive_error_string(a) : NULL;
    if (detail && *detail)
        snprintf(g_error, sizeof g_error, "%s (%s)", what, detail);
    else
        snprintf(g_error, sizeof g_error, "%s", what);
    return g_error;
}

/* Picks the player-facing reason from libarchive's error text. */
static const char *read_error(struct archive *a) {
    const char *d = archive_error_string(a);
    if (d && (strstr(d, "ncrypt") || strstr(d, "assword") || strstr(d, "ecrypt")))
        return set_error("the archive is password protected", a);
    if (d && (strstr(d, "codec") || strstr(d, "nsupported") || strstr(d, "not supported")))
        return set_error("the archive uses an unsupported compression method", a);
    return set_error("the archive is damaged or incomplete", a);
}

static unsigned long long vint(const unsigned char *p, size_t n, size_t *at) {
    unsigned long long v = 0;
    int shift = 0;
    while (*at < n && shift < 64) {
        unsigned char b = p[(*at)++];
        v |= (unsigned long long)(b & 0x7f) << shift;
        if (!(b & 0x80)) return v;
        shift += 7;
    }
    return 0;
}

/* True if the main header says this is one part of a multi-volume RAR (RAR 1.5-4: MHD_VOLUME, RAR5: volume flag). */
static int rar_is_volume(JsInput *in) {
    unsigned char h[64];
    size_t n = in->size < (la_int64_t)sizeof h ? (size_t)in->size : sizeof h;
    static const unsigned char sig[6] = { 'R', 'a', 'r', '!', 0x1a, 0x07 };
    if (n < 14) return 0;
    js_read(0, h, n);
    if (memcmp(h, sig, 6)) return 0;
    if (h[6] == 0x00)
        return h[9] == 0x73 && (h[10] & 0x01);
    if (h[6] == 0x01 && h[7] == 0x00) {
        size_t at = 8 + 4;
        unsigned long long type, flags;
        vint(h, n, &at);
        type = vint(h, n, &at);
        flags = vint(h, n, &at);
        if (type != 1) return 0;
        if (flags & 0x0001) vint(h, n, &at);
        if (flags & 0x0002) vint(h, n, &at);
        return (vint(h, n, &at) & 0x0001) != 0;
    }
    return 0;
}

/* Reads the current entry's data into a new zero-filled buffer (sparse gaps stay zero). */
static int read_entry(struct archive *a, struct archive_entry *e, unsigned char **outData, size_t *outSize) {
    size_t cap = archive_entry_size_is_set(e) && archive_entry_size(e) > 0 ? (size_t)archive_entry_size(e) : 0;
    size_t used = 0;
    unsigned char *out = cap ? (unsigned char *)calloc(cap, 1) : NULL;
    const void *blk;
    size_t len;
    la_int64_t off;
    int r;

    if (cap && !out) return ARCHIVE_FATAL;
    /* Don't read empty entries: libarchive's solid RAR5 reader fails on them */
    if (archive_entry_size_is_set(e) && archive_entry_size(e) == 0) {
        *outData = NULL;
        *outSize = 0;
        return ARCHIVE_OK;
    }
    while ((r = archive_read_data_block(a, &blk, &len, &off)) == ARCHIVE_OK || r == ARCHIVE_WARN) {
        size_t end = (size_t)off + len;
        if (!len) continue;
        if (end > cap) {
            size_t ncap = cap ? cap : kChunk;
            unsigned char *n;
            while (ncap < end) ncap *= 2;
            n = (unsigned char *)realloc(out, ncap);
            if (!n) { free(out); return ARCHIVE_FATAL; }
            memset(n + cap, 0, ncap - cap);
            out = n;
            cap = ncap;
        }
        memcpy(out + off, blk, len);
        if (end > used) used = end;
    }
    if (r != ARCHIVE_EOF) { free(out); return r; }
    if (archive_entry_size_is_set(e) && (size_t)archive_entry_size(e) > used) used = (size_t)archive_entry_size(e);
    *outData = out;
    *outSize = used;
    return ARCHIVE_OK;
}

EMSCRIPTEN_KEEPALIVE
int es_extract(double archiveSize) {
    JsInput in;
    struct archive *a;
    struct archive_entry *e;
    const char *error = NULL;
    int r, files = 0;

    /* libarchive converts 7z/RAR5 UTF-16 names to the locale's charset */
    setlocale(LC_ALL, "C.UTF-8");
    in.pos = 0;
    in.size = (la_int64_t)archiveSize;
    in.buf = (unsigned char *)malloc(kChunk);
    a = archive_read_new();
    if (!in.buf || !a) { js_done("out of memory"); free(in.buf); return 1; }

    archive_read_support_format_rar(a);
    archive_read_support_format_rar5(a);
    archive_read_support_format_7zip(a);
    archive_read_set_read_callback(a, in_read);
    archive_read_set_skip_callback(a, in_skip);
    archive_read_set_seek_callback(a, in_seek);
    archive_read_set_callback_data(a, &in);

    if (rar_is_volume(&in)) {
        error = set_error("multi-part RAR archives (.part1.rar, .part2.rar, ...) are not supported, use one archive", NULL);
    } else if (archive_read_open1(a) != ARCHIVE_OK) {
        error = read_error(a);
    } else {
        while ((r = archive_read_next_header(a, &e)) == ARCHIVE_OK || r == ARCHIVE_WARN) {
            const char *name;
            char *path;
            unsigned char *data = NULL;
            size_t size = 0, k;

            /* Some Unix-made RARs store no file type bits: treat those as files too */
            if (archive_entry_filetype(e) != AE_IFREG && archive_entry_filetype(e) != 0) continue;
            if (archive_entry_is_encrypted(e)) { error = set_error("the archive is password protected", NULL); break; }
            name = archive_entry_pathname_utf8(e);
            if (!name) name = archive_entry_pathname(e);
            if (!name) name = "";
            if (read_entry(a, e, &data, &size) != ARCHIVE_OK) { error = read_error(a); break; }

            path = strdup(name);
            if (!path) { free(data); error = set_error("out of memory", NULL); break; }
            for (k = 0; path[k]; k++)
                if (path[k] == '\\') path[k] = '/';
            js_file(path, data ? data : (const unsigned char *)"", size);
            free(path);
            free(data);
            files++;
            js_progress((double)in.pos, (double)in.size);
        }
        if (!error && r != ARCHIVE_EOF) error = read_error(a);
        if (!error && !files) error = set_error("the archive has no files", NULL);
    }

    archive_read_free(a);
    free(in.buf);
    js_done(error);
    return error ? 1 : 0;
}
