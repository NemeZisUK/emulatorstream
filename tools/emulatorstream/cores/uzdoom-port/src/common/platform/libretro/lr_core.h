/*
** lr_core.h
** Shared state of the EmulatorStream libretro platform layer.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#pragma once

#include <stdint.h>
#include <string>
#include <vector>

#include "libretro.h"

namespace LR
{
	extern retro_environment_t environ_cb;
	extern retro_hw_render_callback hw_render;

	// Size of the frontend framebuffer the engine renders into.
	extern unsigned width, height;
	// True when the GLES backend is used (GLES3 / WebGL2 context).
	extern bool use_gles;
	// Set by SwapBuffers when the engine presented a frame this retro_run.
	extern bool frame_presented;

	extern std::string system_dir;   // frontend system dir
	extern std::string save_dir;     // frontend save dir
	extern std::string data_dir;     // <system>/uzdoom : engine pk3s
	extern std::string user_dir;     // <save>/uzdoom   : ini, saves, screenshots

	void Log(retro_log_level level, const char *fmt, ...);

	// lr_input.cpp
	void InputInit(retro_environment_t env, retro_input_state_t state);
	void InputSetState(retro_input_state_t state);
	void InputPoll();   // once per retro_run, after the frontend's input poll

	// lr_sound.cpp: mix 'frames' stereo frames at the output rate
	void SoundMix(int16_t *out, int frames);

	// lr_system.cpp
	void ConfigTick();                          // saves the ini when a menu or the console closes
	void SetCVar(const char *name, const char *value);
}

class SoundRenderer;
SoundRenderer *Libretro_CreateSoundRenderer();

extern "C"
{
	// Virtual clock driven by retro_run (replaces the steady clock).
	uint64_t Libretro_GetTimeNS(void);
	void Libretro_AdvanceTimeNS(uint64_t ns);
	// GL entry points from the frontend, with framebuffer 0 mapped to the frontend FBO.
	void *Libretro_GetProcAddress(const char *name);
}

// GLES backend state reset for the start of a frame (gles_renderstate.cpp).
void Libretro_ResetGLESState();

// Stackless engine entry points (d_main.cpp).
// Each returns true while the engine keeps running; on false, exitcode is set.
bool D_Libretro_Start(int &exitcode);
bool D_Libretro_Frame(int &exitcode);
void D_Libretro_Shutdown(int exitcode);
