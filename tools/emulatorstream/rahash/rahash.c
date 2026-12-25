/* EmulatorStream.js rahash: RetroAchievements game hash of a file, including CHD discs.
 * Hashing is rcheevos' own rhash; this file adds a CHD track reader (libchdr) and a CLI.
 *
 * Usage: rahash <console id> <file>     prints the 32 hex hash, exit 0
 *        rahash --tracks <file.chd>     prints the CHD track list (debug)
 * Exit 1 = no hash (unsupported/unknown image), 2 = usage.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "rc_hash.h"
#include "rc_consoles.h"
#include <libchdr/chd.h>
#include <libchdr/cdrom.h>

#ifndef DVD_METADATA_TAG
#define DVD_METADATA_TAG CHD_MAKE_TAG('D', 'V', 'D', ' ')
#endif
#define FRAME_SIZE (CD_MAX_SECTOR_DATA + CD_MAX_SUBCODE_DATA) /* 2448 */
#define MAX_TRACKS 99

typedef struct {
    int number, audio, data_size, header; /* data_size = user bytes per sector, header = offset of user data */
    uint32_t chd_frame;                   /* first frame of index 1 inside the CHD */
    uint32_t frames;                      /* sectors from index 1 */
    uint32_t lba;                         /* absolute disc LBA of index 1 */
    uint32_t stored;                      /* bytes stored per sector in the CHD frame */
} track_t;

typedef struct {
    chd_file* chd;
    int dvd, ntracks;
    uint32_t hunk_bytes, frames_per_hunk, frame_bytes;
    uint8_t* hunk;
    int hunk_no;
    track_t tracks[MAX_TRACKS];
    track_t* cur;
} disc_t;

static int verbose = 0;

static void msg(const char* m, const rc_hash_iterator_t* it) { (void)it; if (verbose) fprintf(stderr, "rhash: %s\n", m); }
static void err_msg(const char* m, const rc_hash_iterator_t* it) { (void)it; fprintf(stderr, "rhash: %s\n", m); }

static void type_info(const char* type, track_t* t) {
    t->audio = 0; t->header = 0; t->stored = 2352;
    if (!strcmp(type, "MODE1/2048") || !strcmp(type, "MODE1")) { t->data_size = 2048; t->stored = 2048; }
    else if (!strcmp(type, "MODE1/2352") || !strcmp(type, "MODE1_RAW")) { t->data_size = 2048; t->header = 16; }
    else if (!strcmp(type, "MODE2/2336") || !strcmp(type, "MODE2") || !strcmp(type, "MODE2_FORM_MIX")) { t->data_size = 2048; t->header = 8; t->stored = 2336; }
    else if (!strcmp(type, "MODE2/2048") || !strcmp(type, "MODE2_FORM1")) { t->data_size = 2048; t->stored = 2048; }
    else if (!strcmp(type, "MODE2/2324") || !strcmp(type, "MODE2_FORM2")) { t->data_size = 2324; t->stored = 2324; }
    else if (!strcmp(type, "MODE2/2352") || !strcmp(type, "MODE2_RAW") || !strcmp(type, "CDI/2352")) { t->data_size = 2048; t->header = 24; }
    else { t->audio = 1; t->data_size = 2352; }
}

static const uint8_t* read_frame(disc_t* d, uint32_t frame) {
    uint32_t hunk = frame / d->frames_per_hunk;
    if ((int)hunk != d->hunk_no) {
        if (chd_read(d->chd, hunk, d->hunk) != CHDERR_NONE) return NULL;
        d->hunk_no = (int)hunk;
    }
    return d->hunk + (frame % d->frames_per_hunk) * d->frame_bytes;
}

static int bcd(uint8_t v) { return (v >> 4) * 10 + (v & 15); }

static disc_t* disc_open(const char* path) {
    disc_t* d = calloc(1, sizeof *d);
    char meta[256];
    uint32_t len, tag, chd_frame = 0, lba = 0;
    if (!d) return NULL;
    if (chd_open(path, CHD_OPEN_READ, NULL, &d->chd) != CHDERR_NONE) { free(d); return NULL; }
    d->hunk_bytes = chd_get_header(d->chd)->hunkbytes;
    d->hunk = malloc(d->hunk_bytes);
    d->hunk_no = -1;

    if (chd_get_metadata(d->chd, DVD_METADATA_TAG, 0, meta, sizeof meta, &len, &tag, NULL) == CHDERR_NONE) {
        track_t* t = &d->tracks[0];
        d->dvd = 1; d->ntracks = 1;
        d->frame_bytes = 2048; d->frames_per_hunk = d->hunk_bytes / 2048;
        t->number = 1; t->data_size = 2048; t->stored = 2048;
        t->frames = (uint32_t)(chd_get_header(d->chd)->logicalbytes / 2048);
        return d;
    }

    d->frame_bytes = FRAME_SIZE; d->frames_per_hunk = d->hunk_bytes / FRAME_SIZE;
    for (int i = 0; i < MAX_TRACKS; i++) {
        char type[32] = "", sub[32] = "", pgtype[32] = "", pgsub[32] = "";
        int num = 0, frames = 0, pregap = 0, postgap = 0;
        track_t* t = &d->tracks[d->ntracks];
        if (chd_get_metadata(d->chd, CDROM_TRACK_METADATA2_TAG, i, meta, sizeof meta, &len, &tag, NULL) == CHDERR_NONE) {
            meta[len < sizeof meta ? len : sizeof meta - 1] = 0;
            if (sscanf(meta, CDROM_TRACK_METADATA2_FORMAT, &num, type, sub, &frames, &pregap, pgtype, pgsub, &postgap) < 4) break;
        } else if (chd_get_metadata(d->chd, CDROM_TRACK_METADATA_TAG, i, meta, sizeof meta, &len, &tag, NULL) == CHDERR_NONE) {
            meta[len < sizeof meta ? len : sizeof meta - 1] = 0;
            if (sscanf(meta, CDROM_TRACK_METADATA_FORMAT, &num, type, sub, &frames) < 4) break;
        } else break;

        type_info(type, t);
        t->number = num;
        /* Pregap frames are in the CHD only when PGTYPE starts with V */
        int stored_pregap = pgtype[0] == 'V' ? pregap : 0;
        lba += pregap;
        t->lba = lba;
        t->chd_frame = chd_frame + stored_pregap;
        t->frames = (uint32_t)(frames - stored_pregap);
        lba += t->frames + postgap;
        chd_frame += (uint32_t)((frames + 3) & ~3); /* tracks are padded to 4 frames */
        d->ntracks++;
    }
    if (!d->ntracks) { chd_close(d->chd); free(d->hunk); free(d); return NULL; }

    /* Track 1 starts at LBA 0 whatever its pregap says, like a cue sheet */
    {
        uint32_t shift = d->tracks[0].lba;
        for (int i = 0; i < d->ntracks; i++) d->tracks[i].lba -= shift;
    }
    /* Raw data tracks carry their own address in the sector header; prefer it, as rcheevos does for bin files */
    for (int i = 0; i < d->ntracks; i++) {
        track_t* t = &d->tracks[i];
        if (t->audio || t->stored != 2352 || t->frames <= 16) continue;
        const uint8_t* f = read_frame(d, t->chd_frame + 16);
        static const uint8_t sync[12] = {0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0};
        if (f && !memcmp(f, sync, 12)) {
            int abs = (bcd(f[12]) * 60 + bcd(f[13])) * 75 + bcd(f[14]) - 150;
            if (abs >= 16) t->lba = (uint32_t)(abs - 16);
        }
    }
    return d;
}

static void disc_close(disc_t* d) {
    if (!d) return;
    chd_close(d->chd);
    free(d->hunk);
    free(d);
}

static void* chd_open_track(const char* path, uint32_t track, const rc_hash_iterator_t* it) {
    (void)it;
    disc_t* d = disc_open(path);
    track_t* pick = NULL;
    if (!d) return NULL;
    if (track == RC_HASH_CDTRACK_FIRST_DATA) {
        for (int i = 0; i < d->ntracks && !pick; i++) if (!d->tracks[i].audio) pick = &d->tracks[i];
    } else if (track == RC_HASH_CDTRACK_LAST) {
        pick = &d->tracks[d->ntracks - 1];
    } else if (track == RC_HASH_CDTRACK_LARGEST) {
        for (int i = 0; i < d->ntracks; i++)
            if (!d->tracks[i].audio && (!pick || d->tracks[i].frames > pick->frames)) pick = &d->tracks[i];
    } else if (track == RC_HASH_CDTRACK_FIRST_OF_SECOND_SESSION) {
        pick = NULL; /* CHD keeps no session info */
    } else {
        for (int i = 0; i < d->ntracks && !pick; i++) if ((uint32_t)d->tracks[i].number == track) pick = &d->tracks[i];
    }
    if (!pick) { disc_close(d); return NULL; }
    d->cur = pick;
    return d;
}

static size_t chd_read_sector(void* handle, uint32_t sector, void* buffer, size_t bytes) {
    disc_t* d = handle;
    track_t* t = d->cur;
    uint8_t* out = buffer;
    size_t total = 0;
    if (sector < t->lba) return 0;
    for (uint32_t s = sector - t->lba; bytes > 0 && s < t->frames; s++) {
        const uint8_t* f = read_frame(d, t->chd_frame + s);
        size_t n = bytes < (size_t)t->data_size ? bytes : (size_t)t->data_size;
        if (!f) break;
        if (t->audio) {
            /* CHD stores CD audio big-endian; bin files are little-endian */
            for (size_t i = 0; i + 1 < n; i += 2) { out[i] = f[i + 1]; out[i + 1] = f[i]; }
            if (n & 1) out[n - 1] = f[n];
        } else memcpy(out, f + t->header, n);
        out += n; total += n; bytes -= n;
    }
    return total;
}

static void chd_close_track(void* handle) { disc_close(handle); }
static uint32_t chd_first_track_sector(void* handle) { return ((disc_t*)handle)->cur->lba; }

static int is_chd(const char* path) {
    const char* dot = strrchr(path, '.');
    return dot && !strcasecmp(dot, ".chd");
}

static void* any_open_track(const char* path, uint32_t track, const rc_hash_iterator_t* it) {
    rc_hash_callbacks_t* cb = (rc_hash_callbacks_t*)&it->callbacks;
    if (is_chd(path)) {
        cb->cdreader.read_sector = chd_read_sector;
        cb->cdreader.close_track = chd_close_track;
        cb->cdreader.first_track_sector = chd_first_track_sector;
        return chd_open_track(path, track, it);
    } else {
        struct rc_hash_cdreader def;
        rc_hash_get_default_cdreader(&def);
        cb->cdreader.read_sector = def.read_sector;
        cb->cdreader.close_track = def.close_track;
        cb->cdreader.first_track_sector = def.first_track_sector;
        return def.open_track_iterator(path, track, it);
    }
}

static int list_tracks(const char* path) {
    disc_t* d = disc_open(path);
    if (!d) { fprintf(stderr, "not a CHD disc: %s\n", path); return 1; }
    printf("%s, %d track(s)\n", d->dvd ? "DVD" : "CD", d->ntracks);
    for (int i = 0; i < d->ntracks; i++) {
        track_t* t = &d->tracks[i];
        printf("track %2d %-5s lba %7u frames %7u chd_frame %7u user %u+%d\n", t->number, t->audio ? "audio" : "data",
               t->lba, t->frames, t->chd_frame, t->data_size, t->header);
    }
    disc_close(d);
    return 0;
}

int main(int argc, char** argv) {
    rc_hash_iterator_t it;
    char hash[33] = "";
    int a = 1, ok;
    uint32_t console;
    if (a < argc && !strcmp(argv[a], "-v")) { verbose = 1; a++; }
    if (argc - a == 2 && !strcmp(argv[a], "--tracks")) return list_tracks(argv[a + 1]);
    if (argc - a != 2) { fprintf(stderr, "usage: rahash [-v] <console id> <file> | rahash --tracks <file.chd>\n"); return 2; }
    console = (uint32_t)strtoul(argv[a], NULL, 10);
    if (!console) { fprintf(stderr, "bad console id: %s\n", argv[a]); return 2; }

    rc_hash_initialize_iterator(&it, argv[a + 1], NULL, 0);
    it.callbacks.verbose_message = msg;
    it.callbacks.error_message = err_msg;
    it.callbacks.cdreader.open_track_iterator = any_open_track;
    {
        struct rc_hash_cdreader def;
        rc_hash_get_default_cdreader(&def);
        it.callbacks.cdreader.read_sector = def.read_sector;
        it.callbacks.cdreader.close_track = def.close_track;
        it.callbacks.cdreader.first_track_sector = def.first_track_sector;
    }
    ok = rc_hash_generate(hash, console, &it);
    rc_hash_destroy_iterator(&it);
    if (!ok) return 1;
    printf("%s\n", hash);
    return 0;
}
