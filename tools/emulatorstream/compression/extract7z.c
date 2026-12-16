/* EmulatorStream.js 7z extractor (worker), built on the LZMA SDK 7z decoder (public domain).
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The archive stays in a JS Uint8Array (Module.esInput); the decoder reads it through js_read().
 * Each extracted file is handed to js_file(), progress to js_progress(), the result to js_done().
 */
#include <emscripten.h>
#include <string.h>

#include "7z.h"
#include "7zAlloc.h"
#include "7zCrc.h"
#include "Alloc.h"

#define kInputBufSize ((size_t)1 << 18)

EM_JS(void, js_read, (double pos, void *buf, size_t n), {
    buf >>>= 0; n >>>= 0;
    HEAPU8.set(Module.esInput.subarray(pos, pos + n), buf);
});

EM_JS(void, js_file, (const UInt16 *name, size_t nameLen, const Byte *data, size_t size), {
    name >>>= 0; nameLen >>>= 0; data >>>= 0; size >>>= 0;
    let s = "";
    for (let i = 0; i < nameLen; i++) s += String.fromCharCode(HEAPU16[(name >>> 1) + i]);
    const bytes = HEAPU8.slice(data, data + size);
    postMessage({ t: 2, file: s, size: size, data: bytes }, [bytes.buffer]);
});

EM_JS(void, js_progress, (double current, double total), {
    postMessage({ t: 4, current: current, total: total, name: "" });
});

EM_JS(void, js_done, (int res), {
    if (res !== 0) console.error("extract7z: archive could not be extracted, error " + res);
    postMessage({ t: 1 });
});

typedef struct {
    ISeekInStream vt;
    UInt64 pos;
    UInt64 size;
} CJsInStream;

static SRes JsInStream_Read(ISeekInStreamPtr pp, void *buf, size_t *size) {
    CJsInStream *p = (CJsInStream *)(void *)pp;
    UInt64 rem = p->size - p->pos;
    size_t n = *size;
    if (n > rem) n = (size_t)rem;
    if (n) js_read((double)p->pos, buf, n);
    p->pos += n;
    *size = n;
    return SZ_OK;
}

static SRes JsInStream_Seek(ISeekInStreamPtr pp, Int64 *pos, ESzSeek origin) {
    CJsInStream *p = (CJsInStream *)(void *)pp;
    Int64 base;
    switch (origin) {
        case SZ_SEEK_SET: base = 0; break;
        case SZ_SEEK_CUR: base = (Int64)p->pos; break;
        case SZ_SEEK_END: base = (Int64)p->size; break;
        default: return SZ_ERROR_PARAM;
    }
    base += *pos;
    if (base < 0) return SZ_ERROR_PARAM;
    p->pos = (UInt64)base;
    *pos = base;
    return SZ_OK;
}

EMSCRIPTEN_KEEPALIVE
int es_extract(double archiveSize) {
    ISzAlloc allocImp = g_Alloc;
    ISzAlloc allocTempImp = g_Alloc;
    CJsInStream inStream;
    CLookToRead2 lookStream;
    CSzArEx db;
    SRes res;
    UInt16 *name = NULL;
    size_t nameCap = 0;
    UInt32 blockIndex = 0xFFFFFFFF;
    Byte *outBuffer = NULL;
    size_t outBufferSize = 0;
    double total = 0, done = 0;
    UInt32 i;

    inStream.vt.Read = JsInStream_Read;
    inStream.vt.Seek = JsInStream_Seek;
    inStream.pos = 0;
    inStream.size = (UInt64)archiveSize;

    LookToRead2_CreateVTable(&lookStream, False);
    lookStream.buf = (Byte *)ISzAlloc_Alloc(&allocImp, kInputBufSize);
    if (!lookStream.buf) { js_done(SZ_ERROR_MEM); return SZ_ERROR_MEM; }
    lookStream.bufSize = kInputBufSize;
    lookStream.realStream = &inStream.vt;
    LookToRead2_INIT(&lookStream)

    CrcGenerateTable();
    SzArEx_Init(&db);
    res = SzArEx_Open(&db, &lookStream.vt, &allocImp, &allocTempImp);

    if (res == SZ_OK) {
        for (i = 0; i < db.NumFiles; i++)
            if (!SzArEx_IsDir(&db, i)) total += (double)SzArEx_GetFileSize(&db, i);

        for (i = 0; i < db.NumFiles && res == SZ_OK; i++) {
            size_t offset = 0, outSizeProcessed = 0, len;
            if (SzArEx_IsDir(&db, i)) continue;

            len = SzArEx_GetFileNameUtf16(&db, i, NULL);
            if (len > nameCap) {
                ISzAlloc_Free(&allocImp, name);
                nameCap = len;
                name = (UInt16 *)ISzAlloc_Alloc(&allocImp, nameCap * sizeof(UInt16));
                if (!name) { res = SZ_ERROR_MEM; break; }
            }
            SzArEx_GetFileNameUtf16(&db, i, name);
            {
                size_t k;
                for (k = 0; k < len; k++)
                    if (name[k] == '\\') name[k] = '/';
            }

            res = SzArEx_Extract(&db, &lookStream.vt, i, &blockIndex, &outBuffer, &outBufferSize,
                                 &offset, &outSizeProcessed, &allocImp, &allocTempImp);
            if (res != SZ_OK) break;

            /* len includes the terminating zero */
            js_file(name, len ? len - 1 : 0, outBuffer + offset, outSizeProcessed);
            done += (double)outSizeProcessed;
            js_progress(done, total);
        }
    }

    ISzAlloc_Free(&allocImp, name);
    ISzAlloc_Free(&allocImp, outBuffer);
    SzArEx_Free(&db, &allocImp);
    ISzAlloc_Free(&allocImp, lookStream.buf);
    js_done(res);
    return res;
}
