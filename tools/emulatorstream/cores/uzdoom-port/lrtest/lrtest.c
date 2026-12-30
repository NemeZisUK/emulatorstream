/*
 * lrtest.c - headless libretro test frontend for HW-rendered (GLES3) cores.
 * EGL surfaceless context (Mesa llvmpipe), renders into an FBO, saves PPM shots.
 *
 * usage: lrtest <core.so> <content> <frames> [shot-frame ...]
 * env:   LRTEST_SYSTEM, LRTEST_SAVE (dirs), LRTEST_OUT (shot prefix)
 *        LRTEST_INPUT="from-to:kind:id:value;..."  scripted input, frames inclusive
 *          kind j = joypad button id held, a = analog (id 0 lx 1 ly 2 rx 3 ry), value -32767..32767
 *               mx / my = mouse delta per frame, mb = mouse button id held,
 *               k = keyboard (id = RETROK code): down at 'from', up after 'to'
 *        LRTEST_OPT="frame:key=value;..."  core option changes (frame 0 = before load)
 *        LRTEST_RESET="frame,frame"  call retro_reset before those frames
 *        LRTEST_NOUNLOAD=1  stop without retro_unload_game (like a closed browser tab)
 *
 * Copyright 2026 EmulatorStream contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <unistd.h>
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include "libretro.h"

static struct retro_hw_render_callback hw;
static GLuint fbo, rb_color, rb_depth;
static const unsigned FBW = 1920, FBH = 1080;
static unsigned last_w, last_h;
static int presented, dupes, shutdown_req;
static const char *sysdir, *savedir;

static void core_log(enum retro_log_level level, const char *fmt, ...)
{
	static const char *lv[] = { "DEBUG", "INFO", "WARN", "ERROR" };
	va_list ap;
	fprintf(stdout, "[%s] ", lv[level & 3]);
	va_start(ap, fmt);
	vfprintf(stdout, fmt, ap);
	va_end(ap);
	fflush(stdout);
}

/* scripted input + options */
struct inp { int from, to; char kind[4]; int id, value; };
static struct inp inputs[256];
static int ninputs, cur_frame;
static retro_keyboard_event_t kb_cb;

struct opt { int frame; char key[64], value[64]; };
static struct opt opts[32];
static int nopts;
static char optkeys[32][64], optvals[32][64];
static int noptvals, opt_updated;

static void parse_inputs(const char *s)
{
	while (s && *s && ninputs < 256)
	{
		struct inp *p = &inputs[ninputs];
		if (sscanf(s, "%d-%d:%3[^:]:%d:%d", &p->from, &p->to, p->kind, &p->id, &p->value) == 5) ninputs++;
		s = strchr(s, ';');
		if (s) s++;
	}
}

static void parse_opts(const char *s)
{
	while (s && *s && nopts < 32)
	{
		struct opt *o = &opts[nopts];
		if (sscanf(s, "%d:%63[^=]=%63[^;]", &o->frame, o->key, o->value) == 3) nopts++;
		s = strchr(s, ';');
		if (s) s++;
	}
}

static void set_opt(const char *key, const char *value)
{
	for (int i = 0; i < noptvals; i++)
		if (!strcmp(optkeys[i], key)) { snprintf(optvals[i], 64, "%s", value); opt_updated = 1; return; }
	if (noptvals < 32)
	{
		snprintf(optkeys[noptvals], 64, "%s", key);
		snprintf(optvals[noptvals], 64, "%s", value);
		noptvals++;
		opt_updated = 1;
	}
}

static void apply_opts(int frame)
{
	for (int i = 0; i < nopts; i++)
		if (opts[i].frame == frame)
		{
			printf("[OPT] frame %d %s=%s\n", frame, opts[i].key, opts[i].value);
			set_opt(opts[i].key, opts[i].value);
		}
}

static void send_keys(int frame)
{
	if (!kb_cb) return;
	for (int i = 0; i < ninputs; i++)
	{
		struct inp *p = &inputs[i];
		if (strcmp(p->kind, "k")) continue;
		uint32_t ch = (p->id >= 32 && p->id < 127) ? (uint32_t)p->id : 0;
		if (frame == p->from) kb_cb(true, (unsigned)p->id, ch, 0);
		if (frame == p->to + 1) kb_cb(false, (unsigned)p->id, 0, 0);
	}
}

static uintptr_t get_fb(void) { return fbo; }
static retro_proc_address_t get_proc(const char *sym) { return (retro_proc_address_t)eglGetProcAddress(sym); }

static bool environ_cb(unsigned cmd, void *data)
{
	switch (cmd)
	{
	case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
		((struct retro_log_callback *)data)->log = core_log; return true;
	case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
		*(const char **)data = sysdir; return true;
	case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
		*(const char **)data = savedir; return true;
	case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT:
		return *(enum retro_pixel_format *)data == RETRO_PIXEL_FORMAT_XRGB8888;
	case RETRO_ENVIRONMENT_SET_HW_RENDER: {
		struct retro_hw_render_callback *h = data;
		if (h->context_type != RETRO_HW_CONTEXT_OPENGLES3) return false;
		h->get_current_framebuffer = get_fb;
		h->get_proc_address = get_proc;
		hw = *h;
		return true;
	}
	case RETRO_ENVIRONMENT_SET_MESSAGE:
		printf("[MSG] %s\n", ((struct retro_message *)data)->msg); return true;
	case RETRO_ENVIRONMENT_SHUTDOWN:
		shutdown_req = 1; return true;
	case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
		*(unsigned *)data = 2; return true;
	case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2: {
		const struct retro_core_options_v2 *o = data;
		for (const struct retro_core_option_v2_definition *d = o->definitions; d->key; d++)
		{
			int known = 0;
			for (int i = 0; i < noptvals; i++) if (!strcmp(optkeys[i], d->key)) known = 1;
			if (!known && d->default_value) set_opt(d->key, d->default_value);
			printf("[OPTDEF] %s default=%s\n", d->key, d->default_value ? d->default_value : "-");
		}
		return true;
	}
	case RETRO_ENVIRONMENT_GET_VARIABLE: {
		struct retro_variable *v = data;
		for (int i = 0; i < noptvals; i++)
			if (!strcmp(optkeys[i], v->key)) { v->value = optvals[i]; return true; }
		v->value = NULL;
		return false;
	}
	case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
		*(bool *)data = opt_updated; opt_updated = 0; return true;
	case RETRO_ENVIRONMENT_SET_GEOMETRY: {
		const struct retro_game_geometry *g = data;
		printf("[GEOM] %ux%u aspect=%.3f\n", g->base_width, g->base_height, g->aspect_ratio);
		return true;
	}
	case RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK:
		kb_cb = ((const struct retro_keyboard_callback *)data)->callback; return true;
	default:
		return false;
	}
}

static void video_cb(const void *data, unsigned w, unsigned h, size_t pitch)
{
	(void)pitch;
	last_w = w; last_h = h;
	if (data == RETRO_HW_FRAME_BUFFER_VALID) presented++;
	else dupes++;
}

/* audio: optional WAV dump (LRTEST_WAV) + per-second peak/RMS lines */
static FILE *wav;
static unsigned long wav_frames, sec_frames, audio_rate = 48000;
static double sec_sum;
static int sec_peak, sec_no;
static void audio_stats(const int16_t *d, size_t frames)
{
	for (size_t i = 0; i < frames * 2; i++)
	{
		int v = d[i] < 0 ? -d[i] : d[i];
		if (v > sec_peak) sec_peak = v;
		sec_sum += (double)d[i] * d[i];
	}
	sec_frames += frames;
	if (sec_frames >= audio_rate)
	{
		printf("[AUDIO] sec=%d peak=%d rms=%.0f\n", ++sec_no, sec_peak, sqrt(sec_sum / (sec_frames * 2)));
		sec_frames = 0; sec_sum = 0; sec_peak = 0;
	}
}
static void wav_header(void)
{
	unsigned data = wav_frames * 4, riff = 36 + data, fmt = 16, rate = audio_rate, br = audio_rate * 4;
	unsigned short pcm = 1, ch = 2, ba = 4, bits = 16;
	fseek(wav, 0, SEEK_SET);
	fwrite("RIFF", 1, 4, wav); fwrite(&riff, 4, 1, wav); fwrite("WAVEfmt ", 1, 8, wav);
	fwrite(&fmt, 4, 1, wav); fwrite(&pcm, 2, 1, wav); fwrite(&ch, 2, 1, wav); fwrite(&rate, 4, 1, wav);
	fwrite(&br, 4, 1, wav); fwrite(&ba, 2, 1, wav); fwrite(&bits, 2, 1, wav);
	fwrite("data", 1, 4, wav); fwrite(&data, 4, 1, wav);
}
static void audio_cb(int16_t l, int16_t r) { int16_t d[2] = { l, r }; audio_stats(d, 1); if (wav) { fwrite(d, 4, 1, wav); wav_frames++; } }
static size_t audio_batch_cb(const int16_t *d, size_t frames)
{
	audio_stats(d, frames);
	if (wav) { fwrite(d, 4, frames, wav); wav_frames += frames; }
	return frames;
}
static void input_poll_cb(void) {}
static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id)
{
	if (port != 0) return 0;
	int sum = 0;
	for (int i = 0; i < ninputs; i++)
	{
		struct inp *p = &inputs[i];
		if (cur_frame < p->from || cur_frame > p->to) continue;
		if (device == RETRO_DEVICE_JOYPAD && !strcmp(p->kind, "j") && (unsigned)p->id == id) return 1;
		if (device == RETRO_DEVICE_ANALOG && !strcmp(p->kind, "a") && index < 2 && (unsigned)p->id == index * 2 + id) return (int16_t)p->value;
		if (device == RETRO_DEVICE_MOUSE)
		{
			if (!strcmp(p->kind, "mx") && id == RETRO_DEVICE_ID_MOUSE_X) sum += p->value;
			if (!strcmp(p->kind, "my") && id == RETRO_DEVICE_ID_MOUSE_Y) sum += p->value;
			if (!strcmp(p->kind, "mb") && (unsigned)p->id == id) return 1;
		}
	}
	return (int16_t)sum;
}

static void save_shot(const char *prefix, int frame)
{
	unsigned w = last_w, h = last_h;
	if (!w || !h) return;
	unsigned char *px = malloc((size_t)w * h * 4);
	glBindFramebuffer(GL_FRAMEBUFFER, fbo);
	glPixelStorei(GL_PACK_ALIGNMENT, 1);
	glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
	char name[512];
	snprintf(name, sizeof name, "%s%05d.ppm", prefix, frame);
	FILE *f = fopen(name, "wb");
	fprintf(f, "P6\n%u %u\n255\n", w, h);
	long sum = 0;
	for (int y = (int)h - 1; y >= 0; y--)          /* bottom-left origin -> flip */
		for (unsigned x = 0; x < w; x++)
		{
			unsigned char *p = px + ((size_t)y * w + x) * 4;
			fwrite(p, 1, 3, f);
			sum += p[0] + p[1] + p[2];
		}
	fclose(f);
	printf("[SHOT] %s %ux%u mean=%.1f\n", name, w, h, sum / (3.0 * w * h));
	free(px);
}

#define LOAD(sym) do { *(void **)&p_##sym = dlsym(core, #sym); if (!p_##sym) { fprintf(stderr, "missing %s\n", #sym); return 1; } } while (0)

int main(int argc, char **argv)
{
	if (argc < 4) { fprintf(stderr, "usage: %s core.so content frames [shot...]\n", argv[0]); return 2; }
	sysdir = getenv("LRTEST_SYSTEM") ? getenv("LRTEST_SYSTEM") : ".";
	savedir = getenv("LRTEST_SAVE") ? getenv("LRTEST_SAVE") : ".";
	const char *out = getenv("LRTEST_OUT") ? getenv("LRTEST_OUT") : "shot_";
	int frames = atoi(argv[3]);
	parse_inputs(getenv("LRTEST_INPUT"));
	parse_opts(getenv("LRTEST_OPT"));
	apply_opts(0);
	static char resetbuf[512];
	const char *resets = NULL;
	if (getenv("LRTEST_RESET"))
	{
		snprintf(resetbuf, sizeof resetbuf, ",%s,", getenv("LRTEST_RESET"));
		resets = resetbuf;
	}

	/* EGL surfaceless GLES3 context */
	PFNEGLGETPLATFORMDISPLAYEXTPROC getdpy = (void *)eglGetProcAddress("eglGetPlatformDisplayEXT");
	EGLDisplay dpy = getdpy ? getdpy(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL) : eglGetDisplay(EGL_DEFAULT_DISPLAY);
	if (!eglInitialize(dpy, NULL, NULL)) { fprintf(stderr, "eglInitialize failed\n"); return 1; }
	eglBindAPI(EGL_OPENGL_ES_API);
	EGLint cfg_attr[] = { EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE };
	EGLConfig cfg; EGLint ncfg = 0;
	eglChooseConfig(dpy, cfg_attr, &cfg, 1, &ncfg);
	EGLint ctx_attr[] = { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 0, EGL_NONE };
	EGLContext ctx = eglCreateContext(dpy, ncfg ? cfg : EGL_NO_CONFIG_KHR, EGL_NO_CONTEXT, ctx_attr);
	if (ctx == EGL_NO_CONTEXT || !eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx))
	{ fprintf(stderr, "EGL context failed 0x%x\n", eglGetError()); return 1; }
	printf("[EGL] %s | %s\n", glGetString(GL_RENDERER), glGetString(GL_VERSION));

	glGenFramebuffers(1, &fbo);
	glBindFramebuffer(GL_FRAMEBUFFER, fbo);
	glGenRenderbuffers(1, &rb_color);
	glBindRenderbuffer(GL_RENDERBUFFER, rb_color);
	glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, FBW, FBH);
	glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rb_color);
	glGenRenderbuffers(1, &rb_depth);
	glBindRenderbuffer(GL_RENDERBUFFER, rb_depth);
	glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH24_STENCIL8, FBW, FBH);
	glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, rb_depth);
	if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) { fprintf(stderr, "FBO incomplete\n"); return 1; }

	void *core = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
	if (!core) { fprintf(stderr, "dlopen: %s\n", dlerror()); return 1; }
	void (*p_retro_set_environment)(retro_environment_t);
	void (*p_retro_set_video_refresh)(retro_video_refresh_t);
	void (*p_retro_set_audio_sample)(retro_audio_sample_t);
	void (*p_retro_set_audio_sample_batch)(retro_audio_sample_batch_t);
	void (*p_retro_set_input_poll)(retro_input_poll_t);
	void (*p_retro_set_input_state)(retro_input_state_t);
	void (*p_retro_init)(void);
	void (*p_retro_deinit)(void);
	bool (*p_retro_load_game)(const struct retro_game_info *);
	void (*p_retro_unload_game)(void);
	void (*p_retro_run)(void);
	void (*p_retro_get_system_av_info)(struct retro_system_av_info *);
	void (*p_retro_reset)(void);
	LOAD(retro_reset);
	LOAD(retro_set_environment); LOAD(retro_set_video_refresh); LOAD(retro_set_audio_sample);
	LOAD(retro_set_audio_sample_batch); LOAD(retro_set_input_poll); LOAD(retro_set_input_state);
	LOAD(retro_init); LOAD(retro_deinit); LOAD(retro_load_game); LOAD(retro_unload_game);
	LOAD(retro_run); LOAD(retro_get_system_av_info);

	p_retro_set_environment(environ_cb);
	p_retro_set_video_refresh(video_cb);
	p_retro_set_audio_sample(audio_cb);
	p_retro_set_audio_sample_batch(audio_batch_cb);
	p_retro_set_input_poll(input_poll_cb);
	p_retro_set_input_state(input_state_cb);
	p_retro_init();

	struct retro_game_info gi = { argv[2], NULL, 0, NULL };
	if (!p_retro_load_game(&gi)) { fprintf(stderr, "retro_load_game failed\n"); return 1; }
	struct retro_system_av_info av;
	p_retro_get_system_av_info(&av);
	printf("[AV] %ux%u fps=%.2f rate=%.0f\n", av.geometry.base_width, av.geometry.base_height, av.timing.fps, av.timing.sample_rate);
	audio_rate = (unsigned long)av.timing.sample_rate;
	if (getenv("LRTEST_WAV") && (wav = fopen(getenv("LRTEST_WAV"), "wb"))) wav_header();
	if (hw.context_reset) hw.context_reset();

	struct timespec t0, t1;
	clock_gettime(CLOCK_MONOTONIC, &t0);
	double first_ms = 0;
	int f;
	for (f = 1; f <= frames && !shutdown_req; f++)
	{
		struct timespec a, b;
		cur_frame = f;
		apply_opts(f);
		send_keys(f);
		if (resets)
		{
			char key[16];
			snprintf(key, sizeof key, ",%d,", f);
			if (strstr(resets, key)) { printf("[RESET] frame %d\n", f); p_retro_reset(); }
		}
		clock_gettime(CLOCK_MONOTONIC, &a);
		p_retro_run();
		clock_gettime(CLOCK_MONOTONIC, &b);
		if (f == 1) first_ms = (b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6;
		for (int i = 4; i < argc; i++)
			if (atoi(argv[i]) == f) save_shot(out, f);
	}
	clock_gettime(CLOCK_MONOTONIC, &t1);
	double ms = (t1.tv_sec - t0.tv_sec) * 1e3 + (t1.tv_nsec - t0.tv_nsec) / 1e6;
	printf("[RUN] frames=%d presented=%d dupes=%d first=%.0fms rest=%.2fms/frame shutdown=%d\n",
		f - 1, presented, dupes, first_ms, (f > 2) ? (ms - first_ms) / (f - 2) : 0.0, shutdown_req);

	if (wav) { wav_header(); fclose(wav); printf("[WAV] frames=%lu\n", wav_frames); }
	if (getenv("LRTEST_NOUNLOAD")) { printf("[DONE] no unload\n"); fflush(stdout); _exit(0); }
	p_retro_unload_game();
	if (hw.context_destroy) hw.context_destroy();
	p_retro_deinit();
	printf("[DONE]\n");
	return 0;
}
