/*
** lr_input.cpp
** Input for the libretro platform layer.
** cp2 skeleton: engine hooks only; RetroPad / keyboard / mouse arrive in cp3.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include "lr_core.h"

#include "basics.h"
#include "c_buttons.h"
#include "c_cvars.h"
#include "d_eventbase.h"
#include "i_interface.h"
#include "keydef.h"
#include "m_joy.h"
#include "tarray.h"

bool GUICapture;

CVAR (Bool, use_mouse, true, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Int, joykey_stop_conflict, 0, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)

static void I_CheckGUICapture()
{
	bool wantCapt = sysCallbacks.WantGuiCapture && sysCallbacks.WantGuiCapture();

	if (wantCapt != GUICapture)
	{
		GUICapture = wantCapt;
		if (wantCapt)
		{
			buttonMap.ResetButtonStates();
		}
	}
}

void I_SetMouseCapture() {}
void I_ReleaseMouseCapture() {}

void I_GetEvent() {}
void I_GetWindowEvent() {}

void I_StartTic()
{
	I_CheckGUICapture();
	I_GetEvent();
}

void I_StartFrame() {}

// joysticks ---------------------------------------------------------------

void I_StartupJoysticks() {}
void I_ShutdownInput() {}

void I_GetJoysticks(TArray<IJoystickConfig *> &sticks)
{
	sticks.Clear();
}

void I_GetAxes(float axes[NUM_AXIS_CODES])
{
	for (int i = 0; i < NUM_AXIS_CODES; ++i)
		axes[i] = 0.0f;
}

void I_Rumble(double, double, double, double) {}
void I_ProcessJoysticks() {}

void I_JoyConsumeEvent(int, event_t *event)
{
	D_PostEvent(event);
}

IJoystickConfig *I_UpdateDeviceList()
{
	return nullptr;
}
