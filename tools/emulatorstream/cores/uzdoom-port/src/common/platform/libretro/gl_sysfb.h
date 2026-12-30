/*
** gl_sysfb.h
** System framebuffer classes for the libretro platform layer: the GL context
** and the window belong to the frontend.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#ifndef __LIBRETRO_GL_SYSFB_H__
#define __LIBRETRO_GL_SYSFB_H__

#include "gl_system.h"
#include "v_video.h"

class SystemBaseFrameBuffer : public DFrameBuffer
{
	typedef DFrameBuffer Super;

public:
	// this must have the same parameters as the Windows version, even if they are not used!
	SystemBaseFrameBuffer (void *hMonitor, bool fullscreen);

	bool IsFullscreen() override;

	int GetClientWidth() override;
	int GetClientHeight() override;

	void ToggleFullscreen(bool yes) override;
	void SetWindowSize(int client_w, int client_h) override;

protected:
	SystemBaseFrameBuffer () {}
};

class SystemGLFrameBuffer : public SystemBaseFrameBuffer
{
	typedef SystemBaseFrameBuffer Super;

public:
	SystemGLFrameBuffer(void *hMonitor, bool fullscreen);
	~SystemGLFrameBuffer();

	int GetClientWidth() override;
	int GetClientHeight() override;

	virtual void SetVSync(bool vsync) override;
	void SwapBuffers();

protected:
	SystemGLFrameBuffer() {}
};

#endif // __LIBRETRO_GL_SYSFB_H__
