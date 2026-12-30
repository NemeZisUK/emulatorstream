/*
** lr_video.cpp
** Video for the libretro platform layer: the engine renders with its GL/GLES
** backend into the frontend's framebuffer (see Libretro_GetProcAddress).
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include "lr_core.h"

#include "basics.h"
#include "c_cvars.h"
#include "c_dispatch.h"
#include "gl_framebuffer.h"
#include "gl_sysfb.h"
#include "i_video.h"
#include "printf.h"
#include "v_video.h"
#include "version.h"

#ifdef HAVE_GLES2
#include "gles_framebuffer.h"
#endif

extern IVideo *Video;

// Same cvars as the other platforms so ini files and menus keep working.
CUSTOM_CVAR(Bool, gl_debug, false, CVAR_ARCHIVE | CVAR_GLOBALCONFIG | CVAR_NOINITCALL)
{
	Printf("This won't take effect until " GAMENAME " is restarted.\n");
}
CUSTOM_CVAR(Bool, gl_es, false, CVAR_ARCHIVE | CVAR_GLOBALCONFIG | CVAR_NOINITCALL)
{
	Printf("This won't take effect until " GAMENAME " is restarted.\n");
}
CVAR(Int, vid_adapter, 0, CVAR_ARCHIVE | CVAR_GLOBALCONFIG | CVAR_NOINITCALL)

class LibretroVideo : public IVideo
{
public:
	DFrameBuffer *CreateFrameBuffer() override
	{
		SystemBaseFrameBuffer *fb;
#ifdef HAVE_GLES2
		if (LR::use_gles)
			fb = new OpenGLESRenderer::OpenGLFrameBuffer(0, true);
		else
#endif
			fb = new OpenGLRenderer::OpenGLFrameBuffer(0, true);
		return fb;
	}

	void DumpAdapters() override
	{
		Printf("libretro frontend framebuffer %ux%u\n", LR::width, LR::height);
	}
};

IVideo *gl_CreateVideo()
{
	return new LibretroVideo();
}

// FrameBuffer Implementation -----------------------------------------------

SystemBaseFrameBuffer::SystemBaseFrameBuffer (void *, bool)
: DFrameBuffer (LR::width, LR::height)
{
}

int SystemBaseFrameBuffer::GetClientWidth() { return (int)LR::width; }
int SystemBaseFrameBuffer::GetClientHeight() { return (int)LR::height; }
bool SystemBaseFrameBuffer::IsFullscreen() { return true; }
void SystemBaseFrameBuffer::ToggleFullscreen(bool) {}
void SystemBaseFrameBuffer::SetWindowSize(int, int) {}

SystemGLFrameBuffer::SystemGLFrameBuffer(void *hMonitor, bool fullscreen)
: SystemBaseFrameBuffer(hMonitor, fullscreen)
{
	// The frontend created and made current the GL context before retro_run.
}

SystemGLFrameBuffer::~SystemGLFrameBuffer() {}

int SystemGLFrameBuffer::GetClientWidth() { return (int)LR::width; }
int SystemGLFrameBuffer::GetClientHeight() { return (int)LR::height; }

void SystemGLFrameBuffer::SetVSync(bool) {}

void SystemGLFrameBuffer::SwapBuffers()
{
	// Nothing to swap: retro_run hands the frontend FBO over after this frame.
	LR::frame_presented = true;
}

void I_SetWindowTitle(const char *) {}
