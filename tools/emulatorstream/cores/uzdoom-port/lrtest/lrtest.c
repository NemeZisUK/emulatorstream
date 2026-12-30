/*
 * lrtest.c - headless libretro test frontend for HW-rendered (GLES3) cores.
 * EGL surfaceless context (Mesa llvmpipe), renders into an FBO, saves PPM shots.
 *
 * usage: lrtest <core.so> <content> <frames> [shot-frame ...]
 * env:   LRTEST_SYSTEM, LRTEST_SAVE (dirs), LRTEST_OUT (shot prefix)
 *        LRTEST_KEYS="frame:key:down,..."  (cp3, keyboard events)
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
#include <time.h>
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

static void audio_cb(int16_t l, int16_t r) { (void)l; (void)r; }
static size_t audio_batch_cb(const int16_t *d, size_t frames) { (void)d; return frames; }
static void input_poll_cb(void) {}
static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id)
{ (void)port; (void)device; (void)index; (void)id; return 0; }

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
	if (hw.context_reset) hw.context_reset();

	struct timespec t0, t1;
	clock_gettime(CLOCK_MONOTONIC, &t0);
	double first_ms = 0;
	int f;
	for (f = 1; f <= frames && !shutdown_req; f++)
	{
		struct timespec a, b;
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

	p_retro_unload_game();
	if (hw.context_destroy) hw.context_destroy();
	p_retro_deinit();
	printf("[DONE]\n");
	return 0;
}
