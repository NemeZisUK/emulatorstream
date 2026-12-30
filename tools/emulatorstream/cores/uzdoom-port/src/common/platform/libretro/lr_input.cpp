/*
** lr_input.cpp
** Input for the libretro platform layer: RetroPad (as a gamepad with sticks
** and triggers), keyboard (frontend keyboard callback) and mouse.
**
** retro_run reads the frontend state once per frame (LR::InputPoll); the
** engine turns it into events when it asks for them (I_StartTic).
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include <math.h>
#include <stdlib.h>
#include <mutex>

#include "lr_core.h"

#include "basics.h"
#include "c_buttons.h"
#include "c_cvars.h"
#include "d_eventbase.h"
#include "d_gui.h"
#include "i_interface.h"
#include "keydef.h"
#include "m_joy.h"
#include "tarray.h"
#include "v_video.h"
#include "zstring.h"

bool GUICapture;

CVAR (Bool, use_mouse, true, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Int, joykey_stop_conflict, 0, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)

static retro_input_state_t input_state;

void I_ProcessJoysticks();
void I_StartupJoysticks();
static unsigned poll_count;

// ---------------------------------------------------------------------------
// frame snapshot (filled by LR::InputPoll)

struct PadSnapshot
{
	uint32_t buttons;          // RETRO_DEVICE_ID_JOYPAD_* bits
	int16_t lx, ly, rx, ry;    // analog sticks
	int16_t lt, rt;            // triggers, 0..32767
};

static PadSnapshot pad;
static int mouse_dx, mouse_dy;          // accumulated until the engine reads them
static uint32_t mouse_buttons;          // bit per KEY_MOUSE1..5
static int mouse_wheel;                 // +1 up / -1 down pulses not yet sent
static int pointer_x = -1, pointer_y = -1;
static bool pointer_moved;

struct KeyEvent { bool down; unsigned keycode; uint32_t character; uint16_t mods; };
static std::mutex key_lock;
static TArray<KeyEvent> key_queue;

// ---------------------------------------------------------------------------
// keyboard: libretro key -> DirectInput scan code used by the engine

static uint8_t RetroKeyToDIK(unsigned k)
{
	if (k >= RETROK_a && k <= RETROK_z)
	{
		static const uint8_t letters[26] = {
			0x1E,0x30,0x2E,0x20,0x12,0x21,0x22,0x23,0x17,0x24,0x25,0x26,0x32,
			0x31,0x18,0x19,0x10,0x13,0x1F,0x14,0x16,0x2F,0x11,0x2D,0x15,0x2C };
		return letters[k - RETROK_a];
	}
	if (k >= RETROK_1 && k <= RETROK_9) return (uint8_t)(0x02 + (k - RETROK_1));
	if (k >= RETROK_F1 && k <= RETROK_F10) return (uint8_t)(0x3B + (k - RETROK_F1));
	switch (k)
	{
	case RETROK_0: return 0x0B;
	case RETROK_ESCAPE: return 0x01;
	case RETROK_MINUS: return 0x0C;
	case RETROK_EQUALS: return 0x0D;
	case RETROK_BACKSPACE: return 0x0E;
	case RETROK_TAB: return 0x0F;
	case RETROK_LEFTBRACKET: return 0x1A;
	case RETROK_RIGHTBRACKET: return 0x1B;
	case RETROK_RETURN: return 0x1C;
	case RETROK_LCTRL: return 0x1D;
	case RETROK_SEMICOLON: return 0x27;
	case RETROK_QUOTE: return 0x28;
	case RETROK_BACKQUOTE: return 0x29;
	case RETROK_LSHIFT: return 0x2A;
	case RETROK_BACKSLASH: return 0x2B;
	case RETROK_COMMA: return 0x33;
	case RETROK_PERIOD: return 0x34;
	case RETROK_SLASH: return 0x35;
	case RETROK_RSHIFT: return 0x36;
	case RETROK_KP_MULTIPLY: return 0x37;
	case RETROK_LALT: return 0x38;
	case RETROK_SPACE: return 0x39;
	case RETROK_CAPSLOCK: return 0x3A;
	case RETROK_NUMLOCK: return 0x45;
	case RETROK_SCROLLOCK: return 0x46;
	case RETROK_KP7: return 0x47;
	case RETROK_KP8: return 0x48;
	case RETROK_KP9: return 0x49;
	case RETROK_KP_MINUS: return 0x4A;
	case RETROK_KP4: return 0x4B;
	case RETROK_KP5: return 0x4C;
	case RETROK_KP6: return 0x4D;
	case RETROK_KP_PLUS: return 0x4E;
	case RETROK_KP1: return 0x4F;
	case RETROK_KP2: return 0x50;
	case RETROK_KP3: return 0x51;
	case RETROK_KP0: return 0x52;
	case RETROK_KP_PERIOD: return 0x53;
	case RETROK_F11: return 0x57;
	case RETROK_F12: return 0x58;
	case RETROK_KP_EQUALS: return 0x8D;
	case RETROK_KP_ENTER: return 0x9C;
	case RETROK_RCTRL: return 0x9D;
	case RETROK_KP_DIVIDE: return 0xB5;
	case RETROK_PRINT:
	case RETROK_SYSREQ: return 0xB7;
	case RETROK_RALT: return 0xB8;
	case RETROK_PAUSE: return 0xC5;
	case RETROK_HOME: return 0xC7;
	case RETROK_UP: return 0xC8;
	case RETROK_PAGEUP: return 0xC9;
	case RETROK_LEFT: return 0xCB;
	case RETROK_RIGHT: return 0xCD;
	case RETROK_END: return 0xCF;
	case RETROK_DOWN: return 0xD0;
	case RETROK_PAGEDOWN: return 0xD1;
	case RETROK_INSERT: return 0xD2;
	case RETROK_DELETE: return 0xD3;
	default: return 0;
	}
}

// Menu/console key code: GK_* for special keys, upper-case ASCII otherwise.
static int RetroKeyToGUI(unsigned k)
{
	switch (k)
	{
	case RETROK_KP_ENTER: return GK_RETURN;
	case RETROK_PAGEUP: return GK_PGUP;
	case RETROK_PAGEDOWN: return GK_PGDN;
	case RETROK_END: return GK_END;
	case RETROK_HOME: return GK_HOME;
	case RETROK_LEFT: return GK_LEFT;
	case RETROK_RIGHT: return GK_RIGHT;
	case RETROK_UP: return GK_UP;
	case RETROK_DOWN: return GK_DOWN;
	case RETROK_DELETE: return GK_DEL;
	case RETROK_ESCAPE: return GK_ESCAPE;
	default: break;
	}
	if (k >= RETROK_F1 && k <= RETROK_F12) return GK_F1 + (int)(k - RETROK_F1);
	if (k < 128) return toupper((int)k);
	return 0;
}

static int GuiMods(uint16_t mods)
{
	return ((mods & RETROKMOD_SHIFT) ? GKM_SHIFT : 0) |
		((mods & RETROKMOD_CTRL) ? GKM_CTRL : 0) |
		((mods & RETROKMOD_ALT) ? GKM_ALT : 0);
}

static void RETRO_CALLCONV keyboard_cb(bool down, unsigned keycode, uint32_t character, uint16_t mods)
{
	std::lock_guard<std::mutex> lock(key_lock);
	key_queue.Push({ down, keycode, character, mods });
}

static bool keys_down[RETROK_LAST];

static void ProcessKeyboard()
{
	TArray<KeyEvent> q;
	{
		std::lock_guard<std::mutex> lock(key_lock);
		q = std::move(key_queue);
		key_queue.Clear();
	}
	for (auto &k : q)
	{
		bool repeat = false;
		if (k.keycode > 0 && k.keycode < RETROK_LAST)
		{
			repeat = k.down && keys_down[k.keycode];
			keys_down[k.keycode] = k.down;
		}

		event_t ev = {};
		if (!GUICapture)
		{
			if (repeat || k.keycode == RETROK_UNKNOWN) continue;
			ev.type = k.down ? EV_KeyDown : EV_KeyUp;
			ev.data1 = RetroKeyToDIK(k.keycode);
			if (!ev.data1) continue;
			if (k.keycode < 256) ev.data2 = (int16_t)k.keycode;
			ev.data3 = GuiMods(k.mods);
			D_PostEvent(&ev);
		}
		else
		{
			if (k.keycode != RETROK_UNKNOWN)
			{
				ev.type = EV_GUI_Event;
				ev.subtype = !k.down ? EV_GUI_KeyUp : repeat ? EV_GUI_KeyRepeat : EV_GUI_KeyDown;
				ev.data1 = RetroKeyToGUI(k.keycode);
				ev.data3 = GuiMods(k.mods);
				if (ev.data1 > 0 && ev.data1 < 128) D_PostEvent(&ev);
			}
			if (k.down && k.character >= 32 && k.character != 127 && k.character < 0x10000)
			{
				event_t ch = {};
				ch.type = EV_GUI_Event;
				ch.subtype = EV_GUI_Char;
				ch.data1 = (int16_t)k.character;
				ch.data2 = !!(k.mods & RETROKMOD_ALT);
				D_PostEvent(&ch);
			}
		}
	}
}

// ---------------------------------------------------------------------------
// RetroPad as an engine gamepad (port 1)

enum { AX_LX, AX_LY, AX_RX, AX_RY, AX_LT, AX_RT, NUM_PAD_AXES };

static const EAxisCodes PadAxisCodes[NUM_PAD_AXES][2] = {
	{ AXIS_CODE_PAD_LTHUMB_RIGHT, AXIS_CODE_PAD_LTHUMB_LEFT },
	{ AXIS_CODE_PAD_LTHUMB_DOWN, AXIS_CODE_PAD_LTHUMB_UP },
	{ AXIS_CODE_PAD_RTHUMB_RIGHT, AXIS_CODE_PAD_RTHUMB_LEFT },
	{ AXIS_CODE_PAD_RTHUMB_DOWN, AXIS_CODE_PAD_RTHUMB_UP },
	{ AXIS_CODE_PAD_LTRIGGER, AXIS_CODE_NULL },
	{ AXIS_CODE_PAD_RTRIGGER, AXIS_CODE_NULL },
};

static const char *PadAxisNames[NUM_PAD_AXES] = {
	"Left Stick X", "Left Stick Y", "Right Stick X", "Right Stick Y", "Left Trigger", "Right Trigger"
};

// Digital RetroPad buttons, named by position (B = bottom face button).
static const struct { unsigned id; EKeyCodes key; } PadButtons[] = {
	{ RETRO_DEVICE_ID_JOYPAD_B, KEY_PAD_A },
	{ RETRO_DEVICE_ID_JOYPAD_A, KEY_PAD_B },
	{ RETRO_DEVICE_ID_JOYPAD_Y, KEY_PAD_X },
	{ RETRO_DEVICE_ID_JOYPAD_X, KEY_PAD_Y },
	{ RETRO_DEVICE_ID_JOYPAD_START, KEY_PAD_START },
	{ RETRO_DEVICE_ID_JOYPAD_SELECT, KEY_PAD_BACK },
	{ RETRO_DEVICE_ID_JOYPAD_L, KEY_PAD_LSHOULDER },
	{ RETRO_DEVICE_ID_JOYPAD_R, KEY_PAD_RSHOULDER },
	{ RETRO_DEVICE_ID_JOYPAD_L3, KEY_PAD_LTHUMB },
	{ RETRO_DEVICE_ID_JOYPAD_R3, KEY_PAD_RTHUMB },
	{ RETRO_DEVICE_ID_JOYPAD_UP, KEY_PAD_DPAD_UP },
	{ RETRO_DEVICE_ID_JOYPAD_DOWN, KEY_PAD_DPAD_DOWN },
	{ RETRO_DEVICE_ID_JOYPAD_LEFT, KEY_PAD_DPAD_LEFT },
	{ RETRO_DEVICE_ID_JOYPAD_RIGHT, KEY_PAD_DPAD_RIGHT },
};

class LibretroPad : public IJoystickConfig
{
public:
	LibretroPad() { SetDefaultConfig(); }

	FString GetName() override { return "RetroPad"; }
	float GetSensitivity() override { return Multiplier; }
	void SetSensitivity(float scale) override { Multiplier = scale; }

	bool HasHaptics() override { return false; }
	float GetHapticsStrength() override { return 0; }
	void SetHapticsStrength(float) override {}

	int GetNumAxes() override { return NUM_PAD_AXES; }
	float GetAxisDeadZone(int axis) override { return Axes[axis].DeadZone; }
	const char *GetAxisName(int axis) override { return PadAxisNames[axis]; }
	float GetAxisScale(int axis) override { return Axes[axis].Multiplier; }
	float GetAxisDigitalThreshold(int axis) override { return Axes[axis].DigitalThreshold; }
	EJoyCurve GetAxisResponseCurve(int axis) override { return Axes[axis].CurvePreset; }
	float GetAxisResponseCurvePoint(int axis, int point) override
	{
		return (point >= 0 && point < 4) ? Axes[axis].Curve.pts[point] : 0.f;
	}

	void SetAxisDeadZone(int axis, float zone) override { Axes[axis].DeadZone = clamp(zone, 0.f, 1.f); }
	void SetAxisScale(int axis, float scale) override { Axes[axis].Multiplier = scale; }
	void SetAxisDigitalThreshold(int axis, float t) override { Axes[axis].DigitalThreshold = t; }
	void SetAxisResponseCurve(int axis, EJoyCurve preset) override
	{
		if (preset < JOYCURVE_DEFAULT || preset >= NUM_JOYCURVE) return;
		Axes[axis].CurvePreset = preset;
		Axes[axis].Curve = JOYCURVE[preset];
	}
	void SetAxisResponseCurvePoint(int axis, int point, float value) override
	{
		if (point < 0 || point >= 4) return;
		Axes[axis].CurvePreset = JOYCURVE_CUSTOM;
		Axes[axis].Curve.pts[point] = value;
	}

	bool GetEnabled() override { return Enabled; }
	void SetEnabled(bool enabled) override { Enabled = enabled; }
	bool AllowsEnabledInBackground() override { return false; }
	bool GetEnabledInBackground() override { return false; }
	void SetEnabledInBackground(bool) override {}

	bool IsSensitivityDefault() override { return Multiplier == JOYSENSITIVITY_DEFAULT; }
	bool IsHapticsStrengthDefault() override { return true; }
	bool IsAxisDeadZoneDefault(int axis) override { return Axes[axis].DeadZone == JOYDEADZONE_DEFAULT; }
	bool IsAxisScaleDefault(int axis) override { return Axes[axis].Multiplier == JOYSENSITIVITY_DEFAULT; }
	bool IsAxisDigitalThresholdDefault(int axis) override { return Axes[axis].DigitalThreshold == DefaultThreshold(axis); }
	bool IsAxisResponseCurveDefault(int axis) override { return Axes[axis].CurvePreset == JOYCURVE_DEFAULT; }

	void SetDefaultConfig() override
	{
		Multiplier = JOYSENSITIVITY_DEFAULT;
		for (int i = 0; i < NUM_PAD_AXES; i++)
		{
			Axes[i].DeadZone = JOYDEADZONE_DEFAULT;
			Axes[i].Multiplier = JOYSENSITIVITY_DEFAULT;
			Axes[i].DigitalThreshold = DefaultThreshold(i);
			Axes[i].CurvePreset = JOYCURVE_DEFAULT;
			Axes[i].Curve = JOYCURVE[JOYCURVE_DEFAULT];
		}
	}

	FString GetIdentifier() override { return "LR:RetroPad"; }

	// Called once per engine tic: stick/trigger values and their digital key events.
	void Process()
	{
		double x, y;
		uint8_t state;

		x = pad.lx / 32767.0; y = pad.ly / 32767.0;
		Joy_ManageThumbstick(&x, &y, Axes[AX_LX].DeadZone, Axes[AX_LY].DeadZone,
			Axes[AX_LX].DigitalThreshold, Axes[AX_LY].DigitalThreshold,
			Axes[AX_LX].Curve, Axes[AX_LY].Curve, &state);
		Axes[AX_LX].Value = x; Axes[AX_LY].Value = y;
		Joy_GenerateButtonEvents(Axes[AX_LX].Buttons, state, 4, KEY_PAD_LTHUMB_RIGHT);
		Axes[AX_LX].Buttons = state;

		x = pad.rx / 32767.0; y = pad.ry / 32767.0;
		Joy_ManageThumbstick(&x, &y, Axes[AX_RX].DeadZone, Axes[AX_RY].DeadZone,
			Axes[AX_RX].DigitalThreshold, Axes[AX_RY].DigitalThreshold,
			Axes[AX_RX].Curve, Axes[AX_RY].Curve, &state);
		Axes[AX_RX].Value = x; Axes[AX_RY].Value = y;
		Joy_GenerateButtonEvents(Axes[AX_RX].Buttons, state, 4, KEY_PAD_RTHUMB_RIGHT);
		Axes[AX_RX].Buttons = state;

		ProcessTrigger(AX_LT, pad.lt, KEY_PAD_LTRIGGER);
		ProcessTrigger(AX_RT, pad.rt, KEY_PAD_RTRIGGER);
	}

	void AddAxes(float joyaxes[NUM_AXIS_CODES])
	{
		for (int i = 0; i < NUM_PAD_AXES; i++)
		{
			float v = float(Axes[i].Value * Multiplier * Axes[i].Multiplier);
			int code = v > 0 ? PadAxisCodes[i][0] : v < 0 ? PadAxisCodes[i][1] : AXIS_CODE_NULL;
			if (code != AXIS_CODE_NULL) joyaxes[code] += fabsf(v);
		}
	}

	void ReleaseAll()
	{
		for (int i = 0; i < NUM_PAD_AXES; i++)
		{
			int n = (i == AX_LX || i == AX_RX) ? 4 : 1;
			int base = i == AX_LX ? KEY_PAD_LTHUMB_RIGHT : i == AX_RX ? KEY_PAD_RTHUMB_RIGHT :
				i == AX_LT ? KEY_PAD_LTRIGGER : KEY_PAD_RTRIGGER;
			if (Axes[i].Buttons) Joy_GenerateButtonEvents(Axes[i].Buttons, 0, n, base);
			Axes[i].Buttons = 0;
			Axes[i].Value = 0;
		}
	}

	bool Enabled = true;

private:
	struct AxisInfo
	{
		float DeadZone, Multiplier, DigitalThreshold;
		EJoyCurve CurvePreset;
		CubicBezier Curve;
		double Value = 0;
		uint8_t Buttons = 0;
	};
	AxisInfo Axes[NUM_PAD_AXES];
	float Multiplier = JOYSENSITIVITY_DEFAULT;

	static float DefaultThreshold(int axis)
	{
		switch (axis)
		{
		case AX_LX: case AX_RX: return JOYTHRESH_STICK_X;
		case AX_LY: case AX_RY: return JOYTHRESH_STICK_Y;
		default: return JOYTHRESH_TRIGGER;
		}
	}

	void ProcessTrigger(int axis, int16_t raw, int key)
	{
		uint8_t state;
		double v = Joy_ManageSingleAxis(raw / 32767.0, Axes[axis].DeadZone,
			Axes[axis].DigitalThreshold, Axes[axis].Curve, &state);
		Axes[axis].Value = v;
		Joy_GenerateButtonEvents(Axes[axis].Buttons, state, 1, key);
		Axes[axis].Buttons = state;
	}
};

static LibretroPad *Pad;
static uint32_t pad_buttons_sent;

static void ProcessPadButtons()
{
	uint32_t now = (Pad && Pad->Enabled && use_joystick) ? pad.buttons : 0;
	uint32_t changed = now ^ pad_buttons_sent;
	if (!changed) return;
	for (auto &b : PadButtons)
	{
		uint32_t bit = 1u << b.id;
		if (changed & bit) Joy_GenerateButtonEvent(!!(now & bit), b.key);
	}
	pad_buttons_sent = now;
}

// ---------------------------------------------------------------------------
// mouse

static const unsigned MouseIds[5] = {
	RETRO_DEVICE_ID_MOUSE_LEFT, RETRO_DEVICE_ID_MOUSE_RIGHT, RETRO_DEVICE_ID_MOUSE_MIDDLE,
	RETRO_DEVICE_ID_MOUSE_BUTTON_4, RETRO_DEVICE_ID_MOUSE_BUTTON_5
};
static uint32_t mouse_buttons_sent;

static void PostGuiMouse(int subtype)
{
	event_t ev = {};
	ev.type = EV_GUI_Event;
	ev.subtype = subtype;
	int16_t x = (int16_t)(pointer_x < 0 ? 0 : pointer_x), y = (int16_t)(pointer_y < 0 ? 0 : pointer_y);
	if (screen) screen->ScaleCoordsFromWindow(x, y);
	ev.data1 = x;
	ev.data2 = y;
	D_PostEvent(&ev);
}

static void ProcessMouse()
{
	static const int gui_down[5] = { EV_GUI_LButtonDown, EV_GUI_RButtonDown, EV_GUI_MButtonDown, EV_GUI_BackButtonDown, EV_GUI_FwdButtonDown };
	static const int gui_up[5] = { EV_GUI_LButtonUp, EV_GUI_RButtonUp, EV_GUI_MButtonUp, EV_GUI_BackButtonUp, EV_GUI_FwdButtonUp };

	bool gui = GUICapture || !use_mouse;
	uint32_t now = use_mouse ? mouse_buttons : 0;
	uint32_t changed = now ^ mouse_buttons_sent;

	if (gui)
	{
		if (pointer_moved) PostGuiMouse(EV_GUI_MouseMove);
		for (int i = 0; i < 5; i++)
			if (changed & (1u << i)) PostGuiMouse((now & (1u << i)) ? gui_down[i] : gui_up[i]);
		while (mouse_wheel)
		{
			event_t ev = {};
			ev.type = EV_GUI_Event;
			ev.subtype = mouse_wheel > 0 ? EV_GUI_WheelUp : EV_GUI_WheelDown;
			D_PostEvent(&ev);
			mouse_wheel += mouse_wheel > 0 ? -1 : 1;
		}
	}
	else
	{
		if (mouse_dx || mouse_dy) PostMouseMove(mouse_dx, mouse_dy);
		for (int i = 0; i < 5; i++)
		{
			if (!(changed & (1u << i))) continue;
			event_t ev = {};
			ev.type = (now & (1u << i)) ? EV_KeyDown : EV_KeyUp;
			ev.data1 = KEY_MOUSE1 + i;
			D_PostEvent(&ev);
		}
		while (mouse_wheel)
		{
			event_t ev = {};
			ev.type = EV_KeyDown;
			ev.data1 = mouse_wheel > 0 ? KEY_MWHEELUP : KEY_MWHEELDOWN;
			D_PostEvent(&ev);
			ev.type = EV_KeyUp;
			D_PostEvent(&ev);
			mouse_wheel += mouse_wheel > 0 ? -1 : 1;
		}
	}
	mouse_dx = mouse_dy = 0;
	pointer_moved = false;
	mouse_buttons_sent = now;
}

// ---------------------------------------------------------------------------
// frontend side

void LR::InputInit(retro_environment_t env, retro_input_state_t state)
{
	input_state = state;
	retro_keyboard_callback kb = { keyboard_cb };
	env(RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK, &kb);
	I_StartupJoysticks();
}

void LR::InputSetState(retro_input_state_t state)
{
	input_state = state;
}

void LR::InputPoll()
{
	poll_count++;
	if (!input_state) return;

	uint32_t b = 0;
	for (unsigned id = 0; id <= RETRO_DEVICE_ID_JOYPAD_R3; id++)
		if (input_state(0, RETRO_DEVICE_JOYPAD, 0, id)) b |= 1u << id;
	pad.buttons = b;
	pad.lx = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_LEFT, RETRO_DEVICE_ID_ANALOG_X);
	pad.ly = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_LEFT, RETRO_DEVICE_ID_ANALOG_Y);
	pad.rx = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_RIGHT, RETRO_DEVICE_ID_ANALOG_X);
	pad.ry = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_RIGHT, RETRO_DEVICE_ID_ANALOG_Y);
	// Analog triggers when the frontend has them, else the digital buttons at full travel.
	int16_t lt = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_BUTTON, RETRO_DEVICE_ID_JOYPAD_L2);
	int16_t rt = input_state(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_BUTTON, RETRO_DEVICE_ID_JOYPAD_R2);
	if (!lt && (b & (1u << RETRO_DEVICE_ID_JOYPAD_L2))) lt = 32767;
	if (!rt && (b & (1u << RETRO_DEVICE_ID_JOYPAD_R2))) rt = 32767;
	pad.lt = lt < 0 ? 0 : lt;
	pad.rt = rt < 0 ? 0 : rt;

	mouse_dx += input_state(0, RETRO_DEVICE_MOUSE, 0, RETRO_DEVICE_ID_MOUSE_X);
	mouse_dy += input_state(0, RETRO_DEVICE_MOUSE, 0, RETRO_DEVICE_ID_MOUSE_Y);
	uint32_t mb = 0;
	for (int i = 0; i < 5; i++)
		if (input_state(0, RETRO_DEVICE_MOUSE, 0, MouseIds[i])) mb |= 1u << i;
	mouse_buttons = mb;
	if (input_state(0, RETRO_DEVICE_MOUSE, 0, RETRO_DEVICE_ID_MOUSE_WHEELUP)) mouse_wheel++;
	if (input_state(0, RETRO_DEVICE_MOUSE, 0, RETRO_DEVICE_ID_MOUSE_WHEELDOWN)) mouse_wheel--;

	// Absolute position for menus: -0x7fff..0x7fff across the output.
	int px = input_state(0, RETRO_DEVICE_POINTER, 0, RETRO_DEVICE_ID_POINTER_X);
	int py = input_state(0, RETRO_DEVICE_POINTER, 0, RETRO_DEVICE_ID_POINTER_Y);
	int wx = (int)((px + 0x7fff) * (int64_t)LR::width / 0xfffe);
	int wy = (int)((py + 0x7fff) * (int64_t)LR::height / 0xfffe);
	if ((px || py) && (wx != pointer_x || wy != pointer_y))
	{
		pointer_x = wx;
		pointer_y = wy;
		pointer_moved = true;
	}
}

// ---------------------------------------------------------------------------
// engine side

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

void I_GetEvent()
{
	static int debug = getenv("UZDOOM_LR_DEBUG") ? 1 : 0;
	int head = eventhead;
	ProcessKeyboard();
	ProcessPadButtons();
	ProcessMouse();
	for (; debug && head != eventhead; head = (head + 1) & (MAXEVENTS - 1))
	{
		const event_t &e = events[head];
		LR::Log(RETRO_LOG_DEBUG, "frame %u event type=%d sub=%d d1=%d d2=%d gui=%d\n", poll_count, e.type, e.subtype, e.data1, e.data2, GUICapture);
	}
}

void I_GetWindowEvent() {}

void I_StartTic()
{
	I_CheckGUICapture();
	I_ProcessJoysticks();
	I_GetEvent();
}

void I_StartFrame() {}

// joysticks ---------------------------------------------------------------

void I_StartupJoysticks()
{
	if (!Pad) Pad = new LibretroPad();
}

void I_ShutdownInput()
{
	delete Pad;
	Pad = nullptr;
	pad_buttons_sent = 0;
	mouse_buttons_sent = 0;
}

void I_GetJoysticks(TArray<IJoystickConfig *> &sticks)
{
	sticks.Clear();
	if (Pad)
	{
		M_LoadJoystickConfig(Pad);
		sticks.Push(Pad);
	}
}

void I_GetAxes(float axes[NUM_AXIS_CODES])
{
	for (int i = 0; i < NUM_AXIS_CODES; ++i)
		axes[i] = 0.0f;
	if (use_joystick && Pad && Pad->Enabled)
		Pad->AddAxes(axes);
}

void I_Rumble(double, double, double, double) {}

void I_ProcessJoysticks()
{
	if (!Pad) return;
	if (use_joystick && Pad->Enabled) Pad->Process();
	else Pad->ReleaseAll();
}

void I_JoyConsumeEvent(int, event_t *event)
{
	D_PostEvent(event);
}

IJoystickConfig *I_UpdateDeviceList()
{
	return nullptr;
}
