/*
** lr_core.cpp
** libretro API of the EmulatorStream UZDoom core: content, frame loop, clock.
**
** The engine never owns the main loop here: retro_run() runs exactly one
** iteration of D_DoomLoop (stackless), so the same code works in wasm
** without stack switching.
**
** Copyright 2026 EmulatorStream contributors
** SPDX-License-Identifier: GPL-3.0-or-later
*/

#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <locale.h>
#include <sys/stat.h>
#include <dirent.h>
#include <strings.h>
#include <ctype.h>

#include <algorithm>
#include <utility>
#include <vector>
#include <fstream>

#include "lr_core.h"
#include "m_argv.h"
#include "zstring.h"
#include "version.h"

extern FArgs *Args;
extern FString progdir;

// ---------------------------------------------------------------------------
// shared state

namespace LR
{
	retro_environment_t environ_cb;
	retro_hw_render_callback hw_render;
	unsigned width = 640, height = 480;
	bool use_gles = true;
	bool frame_presented;
	std::string system_dir, save_dir, data_dir, user_dir;
}

static retro_video_refresh_t video_cb;
static retro_audio_sample_t audio_cb;
static retro_audio_sample_batch_t audio_batch_cb;
static retro_input_poll_t input_poll_cb;
static retro_input_state_t input_state_cb;
static retro_log_printf_t log_cb;

static const unsigned kSampleRate = 48000;
static const double kFps = 60.0;

static bool context_alive;
static bool engine_started;
static bool engine_running;
static bool shutdown_sent;

static std::vector<std::string> engine_argv;
static std::vector<char *> engine_argv_ptrs;

void LR::Log(retro_log_level level, const char *fmt, ...)
{
	char buf[2048];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(buf, sizeof buf, fmt, ap);
	va_end(ap);
	if (log_cb) log_cb(level, "[uzdoom] %s", buf);
	else fprintf(stderr, "[uzdoom] %s", buf);
}

// ---------------------------------------------------------------------------
// virtual clock: advanced by retro_run, so game speed follows the frontend

static uint64_t clock_ns = 1'000'000'000ull; // start at 1 s (0 means "unset" in i_time.cpp)

extern "C" uint64_t Libretro_GetTimeNS(void) { return clock_ns; }
extern "C" void Libretro_AdvanceTimeNS(uint64_t ns) { clock_ns += ns; }

// ---------------------------------------------------------------------------
// GL entry points

typedef void (*bindfb_fn)(unsigned target, unsigned framebuffer);
static bindfb_fn real_glBindFramebuffer;

// The engine binds framebuffer 0 for the screen; in libretro that is the frontend's FBO.
static void lr_glBindFramebuffer(unsigned target, unsigned framebuffer)
{
	if (framebuffer == 0 && LR::hw_render.get_current_framebuffer)
		framebuffer = (unsigned)LR::hw_render.get_current_framebuffer();
	real_glBindFramebuffer(target, framebuffer);
}

extern "C" void *Libretro_GetProcAddress(const char *name)
{
	if (!LR::hw_render.get_proc_address) return nullptr;
	void *p = (void *)LR::hw_render.get_proc_address(name);
	if (p && strcmp(name, "glBindFramebuffer") == 0)
	{
		real_glBindFramebuffer = (bindfb_fn)p;
		return (void *)lr_glBindFramebuffer;
	}
	return p;
}

// ---------------------------------------------------------------------------
// content: one WAD/pk3 or an .m3u list (IWAD + add-ons)

static std::string LowerExt(const std::string &path)
{
	size_t dot = path.find_last_of('.');
	size_t slash = path.find_last_of("/\\");
	if (dot == std::string::npos || (slash != std::string::npos && dot < slash)) return "";
	std::string e = path.substr(dot + 1);
	for (auto &c : e) c = (char)tolower((unsigned char)c);
	return e;
}

static std::string DirOf(const std::string &path)
{
	size_t slash = path.find_last_of("/\\");
	return slash == std::string::npos ? std::string(".") : path.substr(0, slash);
}

static bool IsIwadFile(const std::string &path)
{
	std::string ext = LowerExt(path);
	if (ext == "ipk3" || ext == "ipk7" || ext == "iwad") return true;
	FILE *f = fopen(path.c_str(), "rb");
	if (!f) return false;
	char magic[4] = {};
	size_t n = fread(magic, 1, 4, f);
	fclose(f);
	return n == 4 && memcmp(magic, "IWAD", 4) == 0;
}

// Start options an .m3u may carry, one per line ("-warp 1 1", "+map E1M1").
static std::vector<std::string> m3u_options;

static bool TakeM3uOption(const std::string &line)
{
	static const char *allowed[] = { "-warp", "-skill", "+map", "-fast", "-nomonsters", "-respawn" };
	if (line.empty() || (line[0] != '-' && line[0] != '+')) return false;
	std::string word = line.substr(0, line.find_first_of(" \t"));
	for (auto a : allowed)
	{
		if (word == a)
		{
			size_t pos = 0;
			while (pos < line.size())
			{
				size_t s = line.find_first_not_of(" \t", pos);
				if (s == std::string::npos) break;
				size_t e = line.find_first_of(" \t", s);
				m3u_options.push_back(line.substr(s, e == std::string::npos ? std::string::npos : e - s));
				pos = e == std::string::npos ? line.size() : e;
			}
			return true;
		}
	}
	LR::Log(RETRO_LOG_WARN, "m3u: ignoring option line '%s'\n", line.c_str());
	return true;
}

static std::vector<std::string> ReadM3u(const std::string &path)
{
	std::vector<std::string> out;
	std::ifstream in(path);
	std::string line, base = DirOf(path);
	while (std::getline(in, line))
	{
		while (!line.empty() && (line.back() == '\r' || line.back() == '\n' || line.back() == ' ' || line.back() == '\t')) line.pop_back();
		size_t s = line.find_first_not_of(" \t");
		if (s == std::string::npos) continue;
		line = line.substr(s);
		if (line[0] == '#') continue;
		if (TakeM3uOption(line)) continue;
		if (line[0] != '/' && !(line.size() > 1 && line[1] == ':')) line = base + "/" + line;
		out.push_back(line);
	}
	return out;
}

static void MakeDir(const std::string &path)
{
	mkdir(path.c_str(), 0755);
}

static void PushOptionArgs(void);
static void PushMusicArgs(void);

static bool BuildArgs(const char *content)
{
	std::vector<std::string> files;
	m3u_options.clear();
	if (LowerExt(content) == "m3u") files = ReadM3u(content);
	else files.push_back(content);

	std::string iwad;
	std::vector<std::string> pwads, dehs;
	for (auto &f : files)
	{
		std::string ext = LowerExt(f);
		if (iwad.empty() && IsIwadFile(f)) iwad = f;
		else if (ext == "deh" || ext == "bex") dehs.push_back(f);
		else pwads.push_back(f);
	}

	engine_argv.clear();
	engine_argv.push_back("uzdoom");
	if (!iwad.empty()) { engine_argv.push_back("-iwad"); engine_argv.push_back(iwad); }
	if (!pwads.empty())
	{
		engine_argv.push_back("-file");
		for (auto &p : pwads) engine_argv.push_back(p);
	}
	for (auto &d : dehs) { engine_argv.push_back("-deh"); engine_argv.push_back(d); }
	for (auto &o : m3u_options) engine_argv.push_back(o);
	PushOptionArgs();
	PushMusicArgs();
#ifdef __EMSCRIPTEN__
	// The software renderer's worker threads would block the browser's main thread.
	engine_argv.push_back("+r_multithreaded");
	engine_argv.push_back("0");
#endif

	// First run only (no ini yet): mouse/right stick may look up and down.
	std::string ini = LR::user_dir + "/uzdoom.ini";
	struct stat st;
	if (stat(ini.c_str(), &st) != 0)
	{
		engine_argv.push_back("+freelook");
		engine_argv.push_back("1");
	}

	engine_argv.push_back("-config");
	engine_argv.push_back(ini);
	engine_argv.push_back("-savedir");
	engine_argv.push_back(LR::user_dir + "/savegames");

	// libretro owns the window, timing and IWAD choice
	const char *fixed[] = {
		"+vid_preferbackend", LR::use_gles ? "2" : "0",
		"+queryiwad", "0",
		"+showendoom", "0",
		"+vid_vsync", "0",
		"+vid_maxfps", "0",
	};
	for (auto s : fixed) engine_argv.push_back(s);

	engine_argv_ptrs.clear();
	for (auto &a : engine_argv) engine_argv_ptrs.push_back(&a[0]);
	engine_argv_ptrs.push_back(nullptr);

	std::string line;
	for (auto &a : engine_argv) { line += a; line += ' '; }
	LR::Log(RETRO_LOG_INFO, "args: %s\n", line.c_str());
	return true;
}

// ---------------------------------------------------------------------------
// core options

static const char *kResolutionKey = "uzdoom_resolution";
static const char *kDefaultResolution = "1280x720";
static const char *kResolutions[] = {
	"640x360", "640x480", "800x600", "960x540", "960x720", "1024x768", "1280x720",
	"1280x960", "1366x768", "1600x900", "1600x1200", "1920x1080",
};
static const unsigned kMaxWidth = 1920, kMaxHeight = 1200;

// Options that map straight to an engine console variable. They win over the
// ini: applied at start ("+cvar value" arguments) and again whenever changed.
struct CVarOption
{
	const char *key, *desc, *info, *category, *cvar;
	const char *def;                       // default option value
	struct { const char *value, *label, *cvarvalue; } values[8];
	std::string applied;                   // option value last given to the engine
};

static CVarOption cvar_options[] = {
	{ "uzdoom_renderer", "Renderer", "Hardware draws with the GPU. Software is the classic 8-bit look (slower at high resolutions).",
	  "video", "vid_rendermode", "hardware",
	  { { "hardware", "Hardware (GPU)", "4" }, { "software", "Software (classic)", "0" } } },
	{ "uzdoom_texture_filter", "Texture filtering", "How textures look up close and far away (hardware renderer).",
	  "video", "gl_texture_filter", "sharp_trilinear",
	  { { "sharp_trilinear", "Sharp pixels, smooth distance", "6" }, { "sharp", "Sharp pixels", "0" },
	    { "bilinear", "Smooth (bilinear)", "3" }, { "trilinear", "Smooth (trilinear)", "4" } } },
	{ "uzdoom_always_run", "Always run", "Run without holding the run button.",
	  "controls", "cl_run", "on",
	  { { "on", "On", "1" }, { "off", "Off", "0" } } },
};

static const char *OptionValue(const char *key, const char *def)
{
	retro_variable var = { key, nullptr };
	if (LR::environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE, &var) && var.value) return var.value;
	return def;
}

static const char *kDefaultSoundFont = "TimGM6mb";

static bool LooksLikeAweFont(const std::string &name)
{
	static const char *hints[] = { "awe", "emu8", "creative", "gmgsmt", "mbgm", "1mgm", "synthgm" };
	std::string low = name;
	for (auto &c : low) c = (char)tolower((unsigned char)c);
	for (auto h : hints)
		if (low.find(h) != std::string::npos) return true;
	return false;
}

// Sound font for FluidSynth from <system>/uzdoom/soundfonts: the player's own
// (first by name; AWE32/Creative-named fonts first when preferAwe) before the
// bundled TimGM6mb; empty when there is none.
static std::string PickSoundFont(bool preferAwe)
{
	DIR *d = opendir((LR::data_dir + "/soundfonts").c_str());
	if (!d) return "";
	std::vector<std::string> own, awe;
	bool bundled = false;
	while (dirent *e = readdir(d))
	{
		size_t n = strlen(e->d_name);
		if (n <= 4 || (strcasecmp(e->d_name + n - 4, ".sf2") != 0 && strcasecmp(e->d_name + n - 4, ".sf3") != 0)) continue;
		std::string base(e->d_name, n - 4);
		if (strcasecmp(base.c_str(), kDefaultSoundFont) == 0) bundled = true;
		else
		{
			own.push_back(base);
			if (LooksLikeAweFont(base)) awe.push_back(base);
		}
	}
	closedir(d);
	if (preferAwe && !awe.empty()) return *std::min_element(awe.begin(), awe.end());
	if (!own.empty()) return *std::min_element(own.begin(), own.end());
	return bundled ? kDefaultSoundFont : "";
}

static const char *CVarValueOf(const CVarOption &o, const char *value)
{
	for (auto &v : o.values)
		if (v.value && strcmp(v.value, value) == 0) return v.cvarvalue;
	for (auto &v : o.values)
		if (v.value && strcmp(v.value, o.def) == 0) return v.cvarvalue;
	return nullptr;
}

// ---------------------------------------------------------------------------
// music: one option picks a sound card; each sets its synth's cvars, then
// snd_mididevice last so the device restarts with all of them.

struct MusicPreset
{
	const char *value, *label, *device;
	bool soundfont, awe;
	const char *cvars[14][2];
};

static const char *kMusicKey = "uzdoom_music";
static const char *kDefaultMusic = "sb16";

// libADL banks: 14 = DMX (Bobby Prince v2, Doom's own), 72 = DMXOPL3 (4-op).
// Emulators: 0 = Nuked OPL3, 6 = MAME OPL2. Volume model 3 = DMX driver.
static const MusicPreset music_presets[] = {
	{ "sb16", "Sound Blaster 16 (OPL3, as in DOS)", "-7", false, false,
	  { { "adl_use_genmidi", "1" }, { "adl_use_custom_bank", "0" }, { "adl_bank", "14" },
	    { "adl_emulator_id", "0" }, { "adl_chips_count", "1" }, { "adl_volume_model", "3" },
	    { "adl_chan_alloc", "0" }, { "adl_fullpan", "0" }, { "adl_auto_arpeggio", "0" } } },
	{ "sb16_4op", "Sound Blaster 16 (richer 4-op FM bank)", "-7", false, false,
	  { { "adl_use_genmidi", "0" }, { "adl_use_custom_bank", "0" }, { "adl_bank", "72" },
	    { "adl_emulator_id", "0" }, { "adl_chips_count", "2" }, { "adl_volume_model", "3" },
	    { "adl_chan_alloc", "0" }, { "adl_fullpan", "1" }, { "adl_auto_arpeggio", "0" } } },
	{ "adlib", "AdLib (OPL2, mono)", "-7", false, false,
	  { { "adl_use_genmidi", "1" }, { "adl_use_custom_bank", "0" }, { "adl_bank", "14" },
	    { "adl_emulator_id", "6" }, { "adl_chips_count", "1" }, { "adl_volume_model", "3" },
	    { "adl_chan_alloc", "0" }, { "adl_fullpan", "0" }, { "adl_auto_arpeggio", "0" } } },
	{ "awe32", "Sound Blaster AWE32 (sound font, reverb + chorus)", "-5", true, true,
	  { { "fluid_reverb", "1" }, { "fluid_chorus", "1" }, { "fluid_interp", "4" },
	    { "fluid_reverb_roomsize", "0.65" }, { "fluid_reverb_damping", "0.4" },
	    { "fluid_reverb_width", "0.8" }, { "fluid_reverb_level", "0.6" },
	    { "fluid_chorus_voices", "3" }, { "fluid_chorus_level", "0.6" },
	    { "fluid_chorus_speed", "0.35" }, { "fluid_chorus_depth", "6" } } },
	{ "soundfont", "Sound font (dry)", "-5", true, false,
	  { { "fluid_reverb", "0" }, { "fluid_chorus", "0" }, { "fluid_interp", "4" } } },
	{ "opn", "libOPN (Mega Drive style FM)", "-8", false, false, {} },
};

static std::string music_applied;

static const MusicPreset &MusicPresetOf(const std::string &value)
{
	const MusicPreset *def = &music_presets[0];
	for (auto &p : music_presets)
	{
		if (value == p.value) return p;
		if (strcmp(p.value, kDefaultMusic) == 0) def = &p;
	}
	return *def;
}

// Preset to use: a sound font preset without any font falls back to the SB16.
static const MusicPreset &ActiveMusicPreset(std::string &font)
{
	const MusicPreset *p = &MusicPresetOf(music_applied);
	font.clear();
	if (p->soundfont)
	{
		font = PickSoundFont(p->awe);
		if (font.empty())
		{
			LR::Log(RETRO_LOG_WARN, "no sound font in %s/soundfonts; using the Sound Blaster 16\n", LR::data_dir.c_str());
			p = &MusicPresetOf(kDefaultMusic);
		}
	}
	return *p;
}

// "+cvar value" pairs for the selected preset, snd_mididevice last.
static std::vector<std::pair<std::string, std::string>> MusicCVars(void)
{
	std::string font;
	const MusicPreset &p = ActiveMusicPreset(font);
	std::vector<std::pair<std::string, std::string>> list;
	for (auto &c : p.cvars)
		if (c[0]) list.emplace_back(c[0], c[1]);
	if (!font.empty())
	{
		list.emplace_back("fluid_patchset", font);
		LR::Log(RETRO_LOG_INFO, "sound font: %s\n", font.c_str());
	}
	list.emplace_back("snd_mididevice", p.device);
	LR::Log(RETRO_LOG_INFO, "music: %s\n", p.label);
	return list;
}

static bool IsMusicArg(const char *arg)
{
	if (arg[0] != '+') return false;
	return strncmp(arg + 1, "adl_", 4) == 0 || strncmp(arg + 1, "fluid_", 6) == 0 ||
		strncmp(arg + 1, "snd_mididevice ", 15) == 0;
}

static std::string MusicArg(const std::pair<std::string, std::string> &c)
{
	if (c.first == "fluid_patchset") return "+fluid_patchset \"" + c.second + "\"";
	return "+" + c.first + " " + c.second;
}

static void PushMusicArgs(void)
{
	music_applied = OptionValue(kMusicKey, kDefaultMusic);
	for (auto &c : MusicCVars()) engine_argv.push_back(MusicArg(c));
}

static void ApplyMusicCVars(void)
{
	for (auto &c : MusicCVars()) LR::SetCVar(c.first.c_str(), c.second.c_str());
}

// Live change: set the cvars and swap the music start arguments, which the
// engine runs again after a restart.
static void ApplyChangedMusic(void)
{
	std::string now = OptionValue(kMusicKey, kDefaultMusic);
	if (now == music_applied) return;
	music_applied = now;
	auto cvars = MusicCVars();
	for (auto &c : cvars) LR::SetCVar(c.first.c_str(), c.second.c_str());
	if (!Args) return;
	std::vector<FString> list;
	for (int i = 0; i < Args->NumArgs(); i++)
		if (!IsMusicArg(Args->GetArg(i))) list.push_back(FString(Args->GetArg(i)));
	for (auto &c : cvars) list.push_back(FString(MusicArg(c).c_str()));
	*Args = FArgs((int)list.size(), list.data());
}

static void DeclareOptions(retro_environment_t cb)
{
	static retro_core_option_v2_category cats[] = {
		{ "video", "Video", "Render size, renderer and filtering." },
		{ "audio", "Audio", "Music playback." },
		{ "controls", "Controls", "Movement." },
		{ nullptr, nullptr, nullptr },
	};
	const unsigned fixed = 2; // resolution + music
	const unsigned n = fixed + sizeof cvar_options / sizeof *cvar_options;
	static retro_core_option_v2_definition defs[n + 1];
	memset(defs, 0, sizeof defs);
	defs[0].key = kResolutionKey;
	defs[0].desc = "Resolution";
	defs[0].info = "Size the game is drawn at. Wider sizes show more on the sides.";
	defs[0].category_key = "video";
	for (unsigned i = 0; i < sizeof kResolutions / sizeof *kResolutions; i++)
		defs[0].values[i].value = kResolutions[i];
	defs[0].default_value = kDefaultResolution;
	defs[1].key = kMusicKey;
	defs[1].desc = "Music sound card";
	defs[1].info = "Sound Blaster 16 plays the game's own FM instruments on an OPL3, as in DOS. AWE32 and Sound font use your own .sf2 from system/uzdoom/soundfonts (Creative/AWE-named fonts first for AWE32), or the built-in TimGM6mb.";
	defs[1].category_key = "audio";
	for (unsigned j = 0; j < sizeof music_presets / sizeof *music_presets; j++)
	{
		defs[1].values[j].value = music_presets[j].value;
		defs[1].values[j].label = music_presets[j].label;
	}
	defs[1].default_value = kDefaultMusic;
	for (unsigned i = fixed; i < n; i++)
	{
		const CVarOption &o = cvar_options[i - fixed];
		defs[i].key = o.key;
		defs[i].desc = o.desc;
		defs[i].info = o.info;
		defs[i].category_key = o.category;
		for (unsigned j = 0; j < 8 && o.values[j].value; j++)
		{
			defs[i].values[j].value = o.values[j].value;
			defs[i].values[j].label = o.values[j].label;
		}
		defs[i].default_value = o.def;
	}

	static retro_core_options_v2 opts = { cats, defs };
	unsigned version = 0;
	if (cb(RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION, &version) && version >= 2 &&
		cb(RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2, &opts))
		return;

	// legacy: "Description; default|other|..."
	static std::string legacy[n];
	static retro_variable vars[n + 1];
	legacy[0] = std::string("Resolution; ") + kDefaultResolution;
	for (auto r : kResolutions)
		if (strcmp(r, kDefaultResolution) != 0) { legacy[0] += '|'; legacy[0] += r; }
	vars[0] = { kResolutionKey, legacy[0].c_str() };
	legacy[1] = std::string("Music sound card; ") + kDefaultMusic;
	for (auto &p : music_presets)
		if (strcmp(p.value, kDefaultMusic) != 0) { legacy[1] += '|'; legacy[1] += p.value; }
	vars[1] = { kMusicKey, legacy[1].c_str() };
	for (unsigned i = fixed; i < n; i++)
	{
		const CVarOption &o = cvar_options[i - fixed];
		legacy[i] = std::string(o.desc) + "; " + o.def;
		for (auto &v : o.values)
			if (v.value && strcmp(v.value, o.def) != 0) { legacy[i] += '|'; legacy[i] += v.value; }
		vars[i] = { o.key, legacy[i].c_str() };
	}
	vars[n] = { nullptr, nullptr };
	cb(RETRO_ENVIRONMENT_SET_VARIABLES, vars);
}

// "+cvar value" as one argument: the engine ends a + command at the next
// argument starting with '-', which negative values (snd_mididevice) do.
static std::string OptionArg(const CVarOption &o, const char *cv)
{
	return std::string("+") + o.cvar + " " + cv;
}

// Start arguments for every cvar option.
static void PushOptionArgs(void)
{
	for (auto &o : cvar_options)
	{
		o.applied = OptionValue(o.key, o.def);
		const char *cv = CVarValueOf(o, o.applied.c_str());
		if (!cv) continue;
		engine_argv.push_back(OptionArg(o, cv));
	}
}

// Live changes: set the cvar and update the start arguments, which the
// engine runs again after a restart.
static void ApplyChangedOptions(void)
{
	for (auto &o : cvar_options)
	{
		std::string now = OptionValue(o.key, o.def);
		if (now == o.applied) continue;
		o.applied = now;
		const char *cv = CVarValueOf(o, now.c_str());
		if (!cv) continue;
		LR::SetCVar(o.cvar, cv);
		if (!Args) continue;
		std::string prefix = std::string("+") + o.cvar + " ";
		std::vector<FString> list;
		for (int i = 0; i < Args->NumArgs(); i++)
		{
			bool ours = strncmp(Args->GetArg(i), prefix.c_str(), prefix.size()) == 0;
			list.push_back(ours ? FString(OptionArg(o, cv).c_str()) : FString(Args->GetArg(i)));
		}
		*Args = FArgs((int)list.size(), list.data());
	}
}

// snd_mididevice is CVAR_NOINITCALL, so its start argument never reaches the
// music system: set the music cvars again once the engine is up.
static void ReapplyNoInitCallOptions(void)
{
	ApplyMusicCVars();
}

// Reads the resolution option; returns true when the size changed.
static bool ReadResolution(void)
{
	retro_variable var = { kResolutionKey, nullptr };
	unsigned w = 0, h = 0;
	if (!LR::environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE, &var) || !var.value ||
		sscanf(var.value, "%ux%u", &w, &h) != 2)
		sscanf(kDefaultResolution, "%ux%u", &w, &h);
	if (w < 320 || h < 200 || w > kMaxWidth || h > kMaxHeight) return false;
	if (w == LR::width && h == LR::height) return false;
	LR::width = w;
	LR::height = h;
	return true;
}

static void SendGeometry(void)
{
	retro_game_geometry geo = {};
	geo.base_width = LR::width;
	geo.base_height = LR::height;
	geo.max_width = kMaxWidth;
	geo.max_height = kMaxHeight;
	geo.aspect_ratio = (float)LR::width / (float)LR::height;
	LR::environ_cb(RETRO_ENVIRONMENT_SET_GEOMETRY, &geo);
	LR::Log(RETRO_LOG_INFO, "resolution %ux%u\n", LR::width, LR::height);
}

// ---------------------------------------------------------------------------
// GL context

static void context_reset(void)
{
	LR::Log(RETRO_LOG_INFO, "GL context ready (%s)\n", LR::use_gles ? "GLES" : "GL core");
	if (engine_started)
		LR::Log(RETRO_LOG_WARN, "GL context was recreated while running; not supported yet\n");
	context_alive = true;
}

static void context_destroy(void)
{
	context_alive = false;
}

static bool SetupHwRender(void)
{
	struct { retro_hw_context_type type; unsigned major, minor; bool gles; } tries[] = {
		{ RETRO_HW_CONTEXT_OPENGLES3, 3, 0, true },
		{ RETRO_HW_CONTEXT_OPENGL_CORE, 3, 3, true },
	};
	for (auto &t : tries)
	{
		memset(&LR::hw_render, 0, sizeof LR::hw_render);
		LR::hw_render.context_type = t.type;
		LR::hw_render.version_major = t.major;
		LR::hw_render.version_minor = t.minor;
		LR::hw_render.context_reset = context_reset;
		LR::hw_render.context_destroy = context_destroy;
		LR::hw_render.depth = true;
		LR::hw_render.stencil = true;
		LR::hw_render.bottom_left_origin = true;
		if (LR::environ_cb(RETRO_ENVIRONMENT_SET_HW_RENDER, &LR::hw_render))
		{
			LR::use_gles = t.gles;
			return true;
		}
	}
	return false;
}

// ---------------------------------------------------------------------------
// libretro API

RETRO_API unsigned retro_api_version(void) { return RETRO_API_VERSION; }

RETRO_API void retro_set_environment(retro_environment_t cb)
{
	LR::environ_cb = cb;
	retro_log_callback logging;
	if (cb(RETRO_ENVIRONMENT_GET_LOG_INTERFACE, &logging)) log_cb = logging.log;
	DeclareOptions(cb);
}

RETRO_API void retro_set_video_refresh(retro_video_refresh_t cb) { video_cb = cb; }
RETRO_API void retro_set_audio_sample(retro_audio_sample_t cb) { audio_cb = cb; }
RETRO_API void retro_set_audio_sample_batch(retro_audio_sample_batch_t cb) { audio_batch_cb = cb; }
RETRO_API void retro_set_input_poll(retro_input_poll_t cb) { input_poll_cb = cb; }
RETRO_API void retro_set_input_state(retro_input_state_t cb) { input_state_cb = cb; LR::InputSetState(cb); }

RETRO_API void retro_init(void)
{
	// The engine parses numbers with '.' regardless of the user's locale.
	setlocale(LC_NUMERIC, "C");
}

RETRO_API void retro_deinit(void) {}

RETRO_API void retro_get_system_info(struct retro_system_info *info)
{
	memset(info, 0, sizeof *info);
	info->library_name = "UZDoom";
	info->library_version = "5.0.5-es";
	info->valid_extensions = "wad|iwad|pwad|pk3|ipk3|pk7|ipk7|pke|zip|7z|deh|bex|m3u";
	info->need_fullpath = true;
	info->block_extract = true;
}

RETRO_API void retro_get_system_av_info(struct retro_system_av_info *info)
{
	memset(info, 0, sizeof *info);
	info->geometry.base_width = LR::width;
	info->geometry.base_height = LR::height;
	info->geometry.max_width = kMaxWidth;
	info->geometry.max_height = kMaxHeight;
	info->geometry.aspect_ratio = (float)LR::width / (float)LR::height;
	info->timing.fps = kFps;
	info->timing.sample_rate = kSampleRate;
}

RETRO_API void retro_set_controller_port_device(unsigned, unsigned) {}

extern bool wantToRestart;

// Restarts the engine with the same content (same as the debug_restart command
// without arguments, which would drop the IWAD and add-ons).
RETRO_API void retro_reset(void)
{
	if (engine_running) wantToRestart = true;
}

RETRO_API bool retro_load_game(const struct retro_game_info *game)
{
	if (!game || !game->path)
	{
		LR::Log(RETRO_LOG_ERROR, "no content\n");
		return false;
	}

	const char *dir = nullptr;
	if (LR::environ_cb(RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY, &dir) && dir) LR::system_dir = dir;
	else LR::system_dir = DirOf(game->path);
	// Some frontends report the content file itself when no system dir is set
	struct stat st;
	if (stat(LR::system_dir.c_str(), &st) == 0 && !S_ISDIR(st.st_mode)) LR::system_dir = DirOf(LR::system_dir.c_str());
	dir = nullptr;
	if (LR::environ_cb(RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY, &dir) && dir) LR::save_dir = dir;
	else LR::save_dir = LR::system_dir;

	LR::data_dir = LR::system_dir + "/uzdoom";
	LR::user_dir = LR::save_dir + "/uzdoom";
	MakeDir(LR::user_dir);
	MakeDir(LR::user_dir + "/savegames");

	enum retro_pixel_format fmt = RETRO_PIXEL_FORMAT_XRGB8888;
	LR::environ_cb(RETRO_ENVIRONMENT_SET_PIXEL_FORMAT, &fmt);

	if (!SetupHwRender())
	{
		LR::Log(RETRO_LOG_ERROR, "frontend has no OpenGL ES 3 / OpenGL 3.3 context\n");
		return false;
	}

	ReadResolution();
	LR::InputInit(LR::environ_cb, input_state_cb);

	if (!BuildArgs(game->path)) return false;
	return true;
}

RETRO_API bool retro_load_game_special(unsigned, const struct retro_game_info *, size_t) { return false; }

static void EngineStopped(int exitcode)
{
	engine_running = false;
	D_Libretro_Shutdown(exitcode);
	LR::Log(RETRO_LOG_INFO, "engine exited (%d)\n", exitcode);
	if (!shutdown_sent)
	{
		shutdown_sent = true;
		LR::environ_cb(RETRO_ENVIRONMENT_SHUTDOWN, nullptr);
	}
}

RETRO_API void retro_run(void)
{
	if (input_poll_cb) input_poll_cb();
	LR::InputPoll();

	bool updated = false;
	if (LR::environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE, &updated) && updated)
	{
		if (ReadResolution()) SendGeometry();
		if (engine_running) { ApplyChangedOptions(); ApplyChangedMusic(); }
	}

	LR::frame_presented = false;

	if (context_alive && !engine_started)
	{
		engine_started = true;
		progdir = (LR::data_dir + "/").c_str();
		Args = new FArgs((int)engine_argv.size(), engine_argv_ptrs.data());
		int exitcode = 0;
		engine_running = D_Libretro_Start(exitcode);
		if (!engine_running) EngineStopped(exitcode);
		else ReapplyNoInitCallOptions();
	}
	else if (engine_running)
	{
		Libretro_AdvanceTimeNS((uint64_t)(1e9 / kFps));
#ifdef HAVE_GLES2
		// The frontend drew with its own GL state since the last frame
		if (LR::use_gles) Libretro_ResetGLESState();
#endif
		int exitcode = 0;
		if (!D_Libretro_Frame(exitcode)) EngineStopped(exitcode);
		else LR::ConfigTick();
	}

	if (LR::frame_presented) video_cb(RETRO_HW_FRAME_BUFFER_VALID, LR::width, LR::height, 0);
	else video_cb(nullptr, LR::width, LR::height, 0);

	static int16_t mixbuf[(kSampleRate / 60) * 2];
	const int frames = (int)(kSampleRate / kFps);
	LR::SoundMix(mixbuf, frames);
	if (audio_batch_cb) audio_batch_cb(mixbuf, (size_t)frames);
}

RETRO_API void retro_unload_game(void)
{
	if (engine_running)
	{
		engine_running = false;
		D_Libretro_Shutdown(0);
	}
}

RETRO_API unsigned retro_get_region(void) { return RETRO_REGION_NTSC; }

// Engine savegames only (no save states).
RETRO_API size_t retro_serialize_size(void) { return 0; }
RETRO_API bool retro_serialize(void *, size_t) { return false; }
RETRO_API bool retro_unserialize(const void *, size_t) { return false; }
RETRO_API void retro_cheat_reset(void) {}
RETRO_API void retro_cheat_set(unsigned, bool, const char *) {}
RETRO_API void *retro_get_memory_data(unsigned) { return nullptr; }
RETRO_API size_t retro_get_memory_size(unsigned) { return 0; }
