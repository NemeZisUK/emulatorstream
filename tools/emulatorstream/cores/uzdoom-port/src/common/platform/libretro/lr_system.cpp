/*
** lr_system.cpp
** System services for the libretro platform layer: console output, errors,
** paths, startup screen and graphics setup. No SDL, no windows, no terminal.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "lr_core.h"

#include "c_console.h"
#include "c_cvars.h"
#include "cmdlib.h"
#include "m_misc.h"
#include "menustate.h"
#include "engineerrors.h"
#include "hardware.h"
#include "i_interface.h"
#include "i_system.h"
#include "m_argv.h"
#include "printf.h"
#include "st_start.h"
#include "v_video.h"
#include "version.h"
#include "vm.h"
#include "zstring.h"

// ---------------------------------------------------------------------------
// globals the posix main/system files normally provide

extern const char * const BACKEND = "libretro";
FString sys_ostype = "libretro";
FArgs *Args;

double PerfToSec, PerfToMillisec;
bool PerfAvailable;
CVAR(String, queryiwad_key, "shift", CVAR_GLOBALCONFIG | CVAR_ARCHIVE);
CVAR(Bool, con_printansi, true, CVAR_GLOBALCONFIG | CVAR_ARCHIVE);
CVAR(Bool, con_4bitansi, false, CVAR_GLOBALCONFIG | CVAR_ARCHIVE);

FString I_DetectOS()
{
	return "libretro";
}

void I_SetIWADInfo() {}

void CalculateCPUSpeed()
{
	PerfAvailable = false;
	PerfToMillisec = PerfToSec = 0.;
}

// ---------------------------------------------------------------------------
// console output -> frontend log, one line at a time, colour codes removed

static FString pending_line;

void I_PrintStr(const char *cp)
{
	for (const char *p = cp; *p; p++)
	{
		if (*p == 0x1c) // TEXTCOLOR_ESCAPE + colour name / letter
		{
			if (p[1] == '[') { while (p[1] && p[1] != ']') p++; if (p[1]) p++; }
			else if (p[1]) p++;
			continue;
		}
		if (*p == 0x1d || *p == 0x1e || *p == 0x1f) continue;
		if (*p == '\n')
		{
			LR::Log(RETRO_LOG_INFO, "%s\n", pending_line.GetChars());
			pending_line = "";
		}
		else pending_line += *p;
	}
}

void I_ShowFatalError(const char *message)
{
	if (CVMAbortException::stacktrace.IsNotEmpty())
		LR::Log(RETRO_LOG_ERROR, "%s\n", CVMAbortException::stacktrace.GetChars());
	LR::Log(RETRO_LOG_ERROR, "FATAL: %s\n", message);

	retro_message msg = { message, 600 };
	LR::environ_cb(RETRO_ENVIRONMENT_SET_MESSAGE, &msg);
}

// ---------------------------------------------------------------------------
// config: a browser tab can close without an orderly shutdown, so the ini is
// written whenever the player leaves a menu or the console, not only at exit

void LR::ConfigTick()
{
	static bool was_open;
	bool open = menuactive != MENU_Off || ConsoleState != c_up;
	if (was_open && !open)
	{
		if (M_SaveDefaults(nullptr)) LR::Log(RETRO_LOG_INFO, "config saved\n");
	}
	was_open = open;
}

// Sets a console variable while the engine runs (core option changes).
void LR::SetCVar(const char *name, const char *value)
{
	FBaseCVar *var = FindCVar(name, nullptr);
	if (!var)
	{
		LR::Log(RETRO_LOG_WARN, "no cvar %s\n", name);
		return;
	}
	UCVarValue v;
	v.String = value;
	var->SetGenericRep(v, CVAR_String);
	LR::Log(RETRO_LOG_INFO, "set %s %s\n", name, value);
}

// ---------------------------------------------------------------------------
// IWAD picker / launcher: never shown, the frontend passes the IWAD

bool HoldingQueryKey(const char *) { return false; }

bool I_PickIWad(bool, FStartupSelectionInfo &)
{
	return true;
}

// ---------------------------------------------------------------------------
// clipboard (local only)

static FString clipboard;
void I_PutInClipboard(const char *str) { clipboard = str; }
FString I_GetFromClipboard(bool) { return clipboard; }

// ---------------------------------------------------------------------------
// misc

FString I_GetCWD()
{
	char *curdir = getcwd(NULL, 0);
	if (!curdir) return "";
	FString ret(curdir);
	free(curdir);
	return ret;
}

bool I_ChDir(const char *path)
{
	return chdir(path) == 0;
}

unsigned int I_MakeRNGSeed()
{
	unsigned int seed = (unsigned int)time(NULL);
	int file = open("/dev/urandom", O_RDONLY);
	if (file >= 0)
	{
		if (read(file, &seed, sizeof(seed)) != sizeof(seed)) seed = (unsigned int)time(NULL);
		close(file);
	}
	return seed;
}

void I_OpenShellFolder(const char *) {}

bool I_WriteIniFailed(const char *filename)
{
	LR::Log(RETRO_LOG_WARN, "could not save %s: %s\n", filename, strerror(errno));
	return false;
}

// No store launchers to scan inside a frontend.
FString I_GetSteamPath() { return ""; }
TArray<FString> I_GetGogPaths() { return TArray<FString>(); }
TArray<FString> I_GetBethesdaPath() { return TArray<FString>(); }

bool I_SetCursor(FGameTexture *)
{
	return false; // the engine draws its own cursor
}

// ---------------------------------------------------------------------------
// startup screen: progress is not drawn (no window of our own)

FStartupScreen *FStartupScreen::CreateInstance(int max_progress)
{
	return new FStartupScreen(max_progress);
}

// ---------------------------------------------------------------------------
// graphics

IVideo *Video;

void I_ShutdownGraphics()
{
	if (screen)
	{
		DFrameBuffer *s = screen;
		screen = NULL;
		delete s;
	}
	if (Video)
		delete Video, Video = NULL;
}

void I_InitGraphics()
{
	extern IVideo *gl_CreateVideo();
	Video = gl_CreateVideo();
	if (Video == NULL)
		I_FatalError("Failed to initialize display");
}

// ---------------------------------------------------------------------------
// special paths: engine data in <system>/uzdoom, user files in <save>/uzdoom

static FString UserPath(const char *sub, bool create)
{
	FString path = LR::user_dir.c_str();
	if (sub && *sub)
	{
		path << "/" << sub;
	}
	if (create) CreatePath(path.GetChars());
	path << "/";
	return path;
}

// Parents of the per-game folders ("<parent>/uzdoom"), like the XDG dirs on Unix.
const char *GetConfigPath() { return LR::save_dir.c_str(); }
const char *GetDataPath() { return LR::system_dir.c_str(); }

FString GetUserFile(const char *file)
{
	FString path = UserPath("", true);
	path += file;
	return path;
}

FString M_GetAppDataPath(bool create) { return UserPath("", create); }

FString M_GetCachePath(bool create, FString ns)
{
	FString sub = "cache";
	if (ns.IsNotEmpty()) sub << "/" << ns;
	return UserPath(sub.GetChars(), create);
}

FString M_GetAutoexecPath()
{
	return FString(LR::user_dir.c_str()) + "/autoexec.cfg";
}

FString M_GetConfigPath(bool)
{
	return FString(LR::user_dir.c_str()) + "/uzdoom.ini";
}

FString M_GetDocumentsPath() { return UserPath("", true); }
FString M_GetScreenshotsPath() { return UserPath("screenshots", true); }
FString M_GetSavegamesPath() { return UserPath("savegames", true); }
FString M_GetDemoPath() { return UserPath("demos", true); }

FString M_GetNormalizedPath(const char *path)
{
	char *actualpath = realpath(path, NULL);
	if (!actualpath) return path;
	FString fullpath = actualpath;
	free(actualpath);
	return fullpath;
}
