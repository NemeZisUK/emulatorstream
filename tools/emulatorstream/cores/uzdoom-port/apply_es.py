#!/usr/bin/env python3
# Apply the EmulatorStream libretro hooks to an upstream UZDoom 5.0.5 tree.
# Usage: apply_es.py <uzdoom-src-root>
import re, sys, pathlib

root = pathlib.Path(sys.argv[1])

def T(s):
    """4-space indentation -> tabs (upstream style)."""
    return re.sub(r'(?m)^((?:    )+)', lambda m: '\t' * (len(m.group(1)) // 4), s)

def rd(p): return (root / p).read_text()
def wr(p, s): (root / p).write_text(s)

def sub1(s, old, new, what):
    n = s.count(old)
    if n != 1:
        sys.exit(f"anchor not unique/found ({n}) for {what}: {old[:60]!r}")
    return s.replace(old, new)

# ---------------------------------------------------------------- d_main.cpp
p = 'src/d_main.cpp'
s = rd(p)

# 1. D_DoomLoop -> Begin + Iteration (stackless), D_DoomLoop keeps native behaviour
a = s.index('void D_DoomLoop ()\n{')
b = s.index('//==========================================================================\n//\n// D_PageTicker')
old = s[a:b]
body_start = old.index('\t\ttry\n\t\t{\n')
body_end = old.index('\t\tcatch (const CRecoverableError &error)')
try_block = old[body_start:]
# take the try{...}catch... part (inside for(;;)), dedent one tab
loop_inner = old[body_start:old.rindex('\t}\n}')]
loop_inner = re.sub(r'(?m)^\t', '', loop_inner)
loop_inner = loop_inner.replace('if (gametic > lasttic)', 'if (gametic > DoomLoopLastTic)')
loop_inner = loop_inner.replace('lasttic = gametic;', 'DoomLoopLastTic = gametic;')
loop_inner = sub1(loop_inner, '\t\twantToRestart = false;\n\t\t\treturn;\n',
                  '\t\twantToRestart = false;\n\t\t\treturn true;\n', 'restart return')
if 'return;' in loop_inner.replace('return true;', ''):
    sys.exit('unexpected return in loop body')
loop_inner = sub1(loop_inner, '\ttry\n\t{\n', '''\ttry\n\t{\n#ifdef __LIBRETRO__\n\t\tif (Libretro_WipeStep()) return false;\n#endif\n''', 'wipe step in loop')
new = T('''#ifdef __LIBRETRO__
bool Libretro_WipeStep();
#endif
static int DoomLoopLastTic;

static void D_DoomLoop_Begin ()
{
    DoomLoopLastTic = 0;

    // Clamp the timer to TICRATE until the playloop has been entered.
    r_NoInterpolate = true;
    Page.SetInvalid();
    Subtitle = nullptr;
    Advisory.SetInvalid();

    vid_cursor->Callback();
}

// One pass of the game loop. Returns true when a 'restart' CCMD was given.
static bool D_DoomLoop_Iteration ()
{
''') + loop_inner + T('''    return false;
}

void D_DoomLoop ()
{
    D_DoomLoop_Begin();
    while (!D_DoomLoop_Iteration()) {}
}

''')
s = s[:a] + new + s[b:]

# 2. D_DoomMain_Internal -> Setup + StartGame
a = s.index('static int D_DoomMain_Internal (void)\n{')
b = s.index('void SignalHandler(int signal)')
old = s[a:b]
split = old.index('\t// reinit from here\n')
setup = old[:split]
rest = old[split:]
setup = sub1(setup, 'static int D_DoomMain_Internal (void)\n{', 'static int D_DoomMain_Setup (void)\n{', 'setup hdr')
setup = sub1(setup, '\tFIWadManager *iwad_man;\n', '', 'iwad_man decl')
setup = sub1(setup, '\tFString basewad = wad;', '\tbasewad = wad;', 'basewad')
setup = sub1(setup, '\tFString optionalwad = BaseFileSearch(', '\toptionalwad = BaseFileSearch(', 'optionalwad')
setup = sub1(setup, '\tbool should_debug = vm_debug;', '\tshould_debug = vm_debug;', 'should_debug')
setup = sub1(setup, '\tconst char * debug_port_arg = ', '\tdebug_port_arg = ', 'debug_port_arg')
setup = setup.rstrip('\n') + '\n\treturn DM_CONTINUE;\n}\n\n'

do_a = rest.index('\tdo\n\t{\n') + len('\tdo\n\t{\n')
do_b = rest.index('\t\tD_DoomLoop ();')
game = rest[do_a:do_b]
game = re.sub(r'(?m)^\t', '', game)
game = 'static int D_DoomMain_StartGame (void)\n{\n' + game.rstrip('\n') + '\n\treturn DM_CONTINUE;\n}\n\n'

statics = T('''// State shared by D_DoomMain_Setup and D_DoomMain_StartGame.
static const int DM_CONTINUE = -0x7fffffff - 1;
static FIWadManager *iwad_man;
static FString basewad, optionalwad;
static bool should_debug;
static const char *debug_port_arg;

''')
internal = T('''static int D_DoomMain_Internal (void)
{
    int ret = D_DoomMain_Setup();
    if (ret != DM_CONTINUE) return ret;

    do
    {
        ret = D_DoomMain_StartGame();
        if (ret != DM_CONTINUE) return ret;

        D_DoomLoop ();		// this only returns if a 'restart' CCMD is given.
        //
        // Clean up after a restart
        //

        D_Cleanup();

        gamestate = GS_STARTUP;
    }
    while (1);
}

''')
s = s[:a] + statics + setup + game + internal + s[b:]

# 3. GameMain -> Init + Shutdown, plus libretro entry points
a = s.index('int GameMain()\n{')
b = s.index('\treturn ret;\n}\n', a) + len('\treturn ret;\n}\n')
old = s[a:b]
pre_end = old.index('\ttry\n\t{\n\t\tret = D_DoomMain_Internal();')
post_start = old.index('\t// Unless something really bad happened')
pre = old[:pre_end]
post = old[post_start:old.rindex('\treturn ret;\n}\n')]

pre = sub1(pre, 'int GameMain()\n{', 'static int GameMain_Init()\n{', 'gm hdr')
zw_a = pre.index('\t// On Windows, prefer the native win32 backend.')
zw_b = pre.index('\tDisplayBackend::Set(std::move(zwidget));\n') + len('\tDisplayBackend::Set(std::move(zwidget));\n')
pre = pre[:zw_a] + '#ifndef __LIBRETRO__\n' + pre[zw_a:zw_b] + '#endif\n' + pre[zw_b:]
pre = sub1(pre, '\tint ret = 0;\n', '', 'gm ret')
pre = sub1(pre, '\tConsoleCallbacks cb = {', '\tstatic ConsoleCallbacks cb = {', 'gm cb')
pre = pre.rstrip('\n') + '\n\treturn 0;\n}\n\n'
post = 'static void GameMain_Shutdown(int ret)\n{\n' + post.rstrip('\n') + '\n}\n\n'

gamemain = T('''int GameMain()
{
    if (GameMain_Init() != 0) return -1;

    int ret = 0;
    try
    {
        ret = D_DoomMain_Internal();
    }
    catch (const CExitEvent &exit)	// This is a regular exit initiated from deeply nested code.
    {
        ret = exit.Reason();
    }
    catch (const std::exception &error)
    {
        I_ShowFatalError(error.what());
        ret = -1;
    }
    GameMain_Shutdown(ret);
    return ret;
}

#ifdef __LIBRETRO__
//==========================================================================
//
// Stackless entry points for the libretro platform layer: the frontend
// calls one game loop iteration per retro_run instead of D_DoomLoop.
//
//==========================================================================

bool D_Libretro_Start(int &exitcode)
{
    if (GameMain_Init() != 0) { exitcode = -1; return false; }
    try
    {
        int ret = D_DoomMain_Setup();
        if (ret == DM_CONTINUE) ret = D_DoomMain_StartGame();
        if (ret != DM_CONTINUE) { exitcode = ret; return false; }
        D_DoomLoop_Begin();
        return true;
    }
    catch (const CExitEvent &exit)
    {
        exitcode = exit.Reason();
    }
    catch (const std::exception &error)
    {
        I_ShowFatalError(error.what());
        exitcode = -1;
    }
    return false;
}

bool D_Libretro_Frame(int &exitcode)
{
    try
    {
        if (D_DoomLoop_Iteration())
        {
            // 'restart' CCMD
            D_Cleanup();
            gamestate = GS_STARTUP;
            int ret = D_DoomMain_StartGame();
            if (ret != DM_CONTINUE) { exitcode = ret; return false; }
            D_DoomLoop_Begin();
        }
        return true;
    }
    catch (const CExitEvent &exit)
    {
        exitcode = exit.Reason();
    }
    catch (const std::exception &error)
    {
        I_ShowFatalError(error.what());
        exitcode = -1;
    }
    return false;
}

void D_Libretro_Shutdown(int exitcode)
{
    GameMain_Shutdown(exitcode);
}
#endif
''')
s = s[:a] + pre + post + gamemain + s[b:]
wr(p, s)

# ---------------------------------------------------------------- i_time.cpp
p = 'src/common/utility/i_time.cpp'
s = rd(p)
s = sub1(s, '''static uint64_t GetTimePoint()
{
	using namespace std::chrono;
	return (uint64_t)(duration_cast<nanoseconds>(steady_clock::now().time_since_epoch()).count());
}''', '''#ifdef __LIBRETRO__
// libretro: time advances with the frontend's frames (retro_run), not the wall clock.
extern "C" uint64_t Libretro_GetTimeNS(void);
extern "C" void Libretro_AdvanceTimeNS(uint64_t ns);
static uint64_t GetTimePoint()
{
	return Libretro_GetTimeNS();
}
#else
static uint64_t GetTimePoint()
{
	using namespace std::chrono;
	return (uint64_t)(duration_cast<nanoseconds>(steady_clock::now().time_since_epoch()).count());
}
#endif''', 'GetTimePoint')
s = sub1(s, '''	std::this_thread::sleep_for(std::chrono::milliseconds(1000 * count / 70));
	I_SetFrameTime();''', '''#ifdef __LIBRETRO__
	Libretro_AdvanceTimeNS(1'000'000'000ull * count / 70);
#else
	std::this_thread::sleep_for(std::chrono::milliseconds(1000 * count / 70));
#endif
	I_SetFrameTime();''', 'I_WaitVBL')
s = sub1(s, '''	// Waits until the current tic is greater than prevtic. Time must not be frozen.
''', '''	// Waits until the current tic is greater than prevtic. Time must not be frozen.
#ifdef __LIBRETRO__
	// The frontend paces frames; a frame without a new tic just runs 0 tics.
	return I_GetTime(ticrate);
#endif
''', 'I_WaitForTic')
wr(p, s)

# ---------------------------------------------------------------- d_net.cpp
p = 'src/d_net.cpp'
s = rd(p)
s = sub1(s, '''static void TicStabilityWait()
{
''', '''static void TicStabilityWait()
{
#ifdef __LIBRETRO__
	return; // busy-waits on the wall clock; the frontend paces frames
#endif
''', 'TicStabilityWait')
wr(p, s)

# ---------------------------------------------------------------- v_framebuffer.cpp
p = 'src/common/rendering/v_framebuffer.cpp'
s = rd(p)
s = sub1(s, '''	if (vid_maxfps <= 0 || cl_capfps)
		return;
''', '''#ifdef __LIBRETRO__
	return; // the frontend paces frames
#endif
	if (vid_maxfps <= 0 || cl_capfps)
		return;
''', 'FPSLimit')
wr(p, s)

# ---------------------------------------------------------------- wipe.cpp
p = 'src/common/2d/wipe.cpp'
s = rd(p)
s = sub1(s, '''	wipestart = I_msTime();

	do
	{
''', '''	wipestart = I_msTime();

#ifdef __LIBRETRO__
	// The frontend owns the loop: Libretro_WipeStep draws one wipe frame per retro_run.
	LibretroWipe.wiper = wiper;
	LibretroWipe.start = wipestart;
	LibretroWipe.acc = 0;
	LibretroWipe.overlay = overlaydrawer;
	return;
#endif

	do
	{
''', 'wipe start')
s = sub1(s, 'void PerformWipe(FTexture* startimg', '''#ifdef __LIBRETRO__
static struct
{
	Wiper *wiper;
	uint64_t start;
	double acc;
	std::function<void()> overlay;
} LibretroWipe;
#endif

void PerformWipe(FTexture* startimg''', 'wipe state')
s = s.rstrip('\n') + '''

#ifdef __LIBRETRO__
// One frame of a pending screen wipe. Returns false when no wipe is running.
bool Libretro_WipeStep()
{
	if (!LibretroWipe.wiper) return false;
	Wiper *wiper = LibretroWipe.wiper;
	uint64_t nowtime = I_msTime();
	double diff_frac = (nowtime - LibretroWipe.start) * 40. / 1000.;
	LibretroWipe.start = nowtime;
	bool done;
	twod->Begin(screen->GetWidth(), screen->GetHeight());
	if (wiper->Interpolatable() && !cl_capfps)
	{
		done = wiper->RunInterpolated(diff_frac);
	}
	else
	{
		LibretroWipe.acc += diff_frac;
		int ticks = (int)LibretroWipe.acc;
		LibretroWipe.acc -= ticks;
		done = wiper->Run(ticks);
	}
	if (LibretroWipe.overlay) LibretroWipe.overlay();
	twod->End();
	screen->Update();
	twod->OnFrameDone();
	if (done)
	{
		delete wiper;
		LibretroWipe.wiper = nullptr;
		LibretroWipe.overlay = nullptr;
		I_FreezeTime(false);
		GSnd->SetSfxPaused(false, 1);
		ClearPrevTime();
	}
	return true;
}
#endif
'''
wr(p, s)

# ---------------------------------------------------------------- gl_load.c
p = 'src/common/rendering/gl_load/gl_load.c'
s = rd(p)
s = sub1(s, '''	#if defined(__APPLE__)
		#define IntGetProcAddress(name) AppleGLGetProcAddress(name)''', '''	#if defined(__LIBRETRO__)
		void* Libretro_GetProcAddress(const char* name);
		#define IntGetProcAddress(name) Libretro_GetProcAddress((const char*)name)
	#elif defined(__APPLE__)
		#define IntGetProcAddress(name) AppleGLGetProcAddress(name)''', 'gl_load proc')
wr(p, s)

# ---------------------------------------------------------------- i_sound.cpp
p = 'src/common/audio/sound/i_sound.cpp'
s = rd(p)
s = sub1(s, '''	// Keep it simple: let everything except "null" init the sound.
''', '''#ifdef __LIBRETRO__
	// libretro: own software mixer, output goes to the frontend's audio callback.
	GSnd = Libretro_CreateSoundRenderer();
	snd_sfxvolume->Callback ();
	return;
#endif
	// Keep it simple: let everything except "null" init the sound.
''', 'I_InitSound')
s = sub1(s, 'void I_InitSound ()\n{', '''#ifdef __LIBRETRO__
SoundRenderer *Libretro_CreateSoundRenderer();
#endif

void I_InitSound ()
{''', 'I_InitSound decl')
wr(p, s)

# ---------------------------------------------------------------- music_midi_base.cpp
p = 'src/common/audio/music/music_midi_base.cpp'
s = rd(p)
s = sub1(s, '#define DEF_MIDIDEV -5\n', '''#ifdef __LIBRETRO__
#define DEF_MIDIDEV -3	// OPL: needs no sound font
#else
#define DEF_MIDIDEV -5
#endif
''', 'DEF_MIDIDEV')
wr(p, s)

# ---------------------------------------------------------------- animations.cpp
# A restart re-adds every animation; the basepic index must go with the array.
p = 'src/gamedata/textures/animations.cpp'
s = rd(p)
s = sub1(s, '''	mAnimations.Clear();
	mFireTextures.Clear();
''', '''	mAnimations.Clear();
	mAnimationIndices.Clear();
	mFireTextures.Clear();
''', 'anim index clear')
wr(p, s)

# ---------------------------------------------------------------- VPX movies optional (no libvpx in wasm)
p = 'src/common/cutscenes/movieplayer.cpp'
s = rd(p)
s = sub1(s, '#include <vpx/vpx_decoder.h>\n#include <vpx/vp8dx.h>\n',
         '#ifndef ES_NO_VPX\n#include <vpx/vpx_decoder.h>\n#include <vpx/vp8dx.h>\n#endif\n', 'vpx includes')
s = sub1(s, 'class VpxPlayer : public MoviePlayer\n', '#ifndef ES_NO_VPX\nclass VpxPlayer : public MoviePlayer\n', 'vpx class start')
s = sub1(s, '''		vpx_codec_destroy(&codec);
		animtex.Clean();
	}

	FTextureID GetTexture() override
	{
		return animtex.GetFrameID();
	}
};
''', '''		vpx_codec_destroy(&codec);
		animtex.Clean();
	}

	FTextureID GetTexture() override
	{
		return animtex.GetFrameID();
	}
};
#endif
''', 'vpx class end')
s = sub1(s, r'''	else if (!memcmp(id, "DKIF\0\0 \0VP80", 12)''', r'''#ifndef ES_NO_VPX
	else if (!memcmp(id, "DKIF\0\0 \0VP80", 12)''', 'vpx create start')
s = sub1(s, '''		return anm;
	}
	// add more formats here.''', '''		return anm;
	}
#endif
	// add more formats here.''', 'vpx create end')
wr(p, s)

p = 'src/common/textures/animtexture.cpp'
s = rd(p)
s = sub1(s, '#include "vpx/vpx_image.h"\n', '#ifndef ES_NO_VPX\n#include "vpx/vpx_image.h"\n#endif\n', 'animtex vpx include')
s = sub1(s, '\t\telse if(pixelformat == VPX)\n', '#ifndef ES_NO_VPX\n\t\telse if(pixelformat == VPX)\n', 'animtex vpx start')
s = sub1(s, '\t\t}\n\t\telse if(pixelformat == RGB)', '\t\t}\n#endif\n\t\telse if(pixelformat == RGB)', 'animtex vpx end')
wr(p, s)

# ---------------------------------------------------------------- GLES backend on WebGL 2
p = 'src/common/rendering/gles/gles_system.h'
s = rd(p)
s = sub1(s, '\t\tbool anistropicFilterAvailable;\n', '\t\tbool anistropicFilterAvailable;\n\t\tbool webgl2;\n', 'gles webgl2 field')
wr(p, s)

p = 'src/common/rendering/gles/gles_system.cpp'
s = rd(p)
s = sub1(s, '\t\tsetGlVersion(glVersion);\n', '''#ifdef __EMSCRIPTEN__
		// WebGL 2 is GLES 3.0 core (packed depth/stencil, NPOT) but has no BGRA uploads, no buffer
		// mapping, and ANGLE rejects GLSL ES 1.00 loops with non-constant indices
		gles.depthStencilAvailable = true;
		gles.npotAvailable = true;
		gles.useMappedBuffers = false;
		gles.webgl2 = true;
		gles.forceGLSLv100 = false;
		gles.shaderVersionString = "300 es";
#endif
		setGlVersion(glVersion);
''', 'webgl caps')
wr(p, s)

p = 'src/common/rendering/gles/gles_shader.cpp'
s = rd(p)
s = sub1(s, 'FString GetGLSLPrecision()\n{', '''#ifdef __EMSCRIPTEN__
// GLSL ES 3.00 spellings for the GLSL 1.x style shaders
const char *ES3_VERT_COMPAT = "precision highp float;\\nprecision highp int;\\n#define attribute in\\n#define varying out\\n#define texture2D texture\\n";
const char *ES3_FRAG_COMPAT = "precision highp float;\\nprecision highp int;\\n#define varying in\\n#define texture2D texture\\nout vec4 es_FragColor;\\n#define gl_FragColor es_FragColor\\n";
#endif

FString GetGLSLPrecision()
{''', 'es3 compat strings')
s = sub1(s, '''	vp_comb << defines << i_data.GetChars();
	fp_comb << "$placeholder$\\n" << defines << i_data.GetChars();''', '''#ifdef __EMSCRIPTEN__
	vp_comb << ES3_VERT_COMPAT << defines << i_data.GetChars();
	fp_comb << "$placeholder$\\n" << ES3_FRAG_COMPAT << defines << i_data.GetChars();
#else
	vp_comb << defines << i_data.GetChars();
	fp_comb << "$placeholder$\\n" << defines << i_data.GetChars();
#endif''', 'es3 compat main')
wr(p, s)

p = 'src/common/rendering/gles/gles_buffers.cpp'
s = rd(p)
s = sub1(s, '''		if (attrinf.size == 0)
		{
			glDisableVertexAttribArray(i);
		}''', '''		if (attrinf.size == 0)
		{
			glDisableVertexAttribArray(i);
#ifdef __EMSCRIPTEN__
			// WebGL checks the generic value's type against the shader's uvec4 input
			if (i == VATTR_BONESELECTOR) glVertexAttribI4ui(i, 0, 0, 0, 0);
#endif
		}''', 'webgl bone selector default')
s = sub1(s, '\t\t\t\tif (gles.glesMode >= GLES_MODE_OGL3)\n\t\t\t\t\tglVertexAttribIPointer', '\t\t\t\tif (gles.glesMode >= GLES_MODE_OGL3 || gles.webgl2)\n\t\t\t\t\tglVertexAttribIPointer', 'webgl int attribs')
wr(p, s)

p = 'src/common/rendering/gles/gles_shaderprogram.cpp'
s = rd(p)
s = sub1(s, 'FString GetGLSLPrecision();\n', 'FString GetGLSLPrecision();\n#ifdef __EMSCRIPTEN__\nextern const char *ES3_VERT_COMPAT, *ES3_FRAG_COMPAT;\n#endif\n', 'es3 extern')
s = sub1(s, '\tpatchedCode += GetGLSLPrecision();\n', '\tpatchedCode += GetGLSLPrecision();\n#ifdef __EMSCRIPTEN__\n\tpatchedCode += type == Vertex ? ES3_VERT_COMPAT : ES3_FRAG_COMPAT;\n#endif\n', 'es3 compat pp')
wr(p, s)

p = 'src/common/rendering/gles/gles_hwtexture.cpp'
s = rd(p)
s = sub1(s, '''		else
		{
			sourcetype = GL_BGRA; // These two must be the same
			texformat = GL_BGRA;
		}''', '''		else if (gles.webgl2)
		{
			unsigned char *rgba = (unsigned char *)malloc(4 * rw * rh);
			if (rgba)
			{
				for (int i = 0; i < rw * rh; i++)
				{
					rgba[i * 4 + 0] = buffer[i * 4 + 2];
					rgba[i * 4 + 1] = buffer[i * 4 + 1];
					rgba[i * 4 + 2] = buffer[i * 4 + 0];
					rgba[i * 4 + 3] = buffer[i * 4 + 3];
				}
				if (deletebuffer) free(buffer);
				buffer = rgba;
				deletebuffer = true;
			}
			sourcetype = GL_RGBA;
			texformat = GL_RGBA;
		}
		else
		{
			sourcetype = GL_BGRA; // These two must be the same
			texformat = GL_BGRA;
		}''', 'rgba upload')
wr(p, s)

# ---------------------------------------------------------------- wasm32 (IEEE floats, no x87)
p = 'src/common/engine/i_interface.cpp'
s = rd(p)
s = sub1(s, 'static_assert(sizeof(void*) == 8,', '#ifdef __EMSCRIPTEN__\nstatic_assert(sizeof(void*) == 4,\n#else\nstatic_assert(sizeof(void*) == 8,\n#endif', 'lp64 assert')
wr(p, s)

# PalEntry through C varargs: wasm32 passes structs by pointer, the tag reader takes an int
p = 'src/common/statusbar/base_sbar.cpp'
s = rd(p)
if s.count('\t\tDTA_Color, color,\n') != 2:
    sys.exit('sbar DTA_Color anchors changed')
s = s.replace('\t\tDTA_Color, color,\n', '\t\tDTA_Color, color.d,\n')
wr(p, s)
p = 'src/common/startscreen/startscreen.cpp'
s = rd(p)
s = sub1(s, 'DTA_Color, PalEntry(255,0,0,0), TAG_END', 'DTA_Color, PalEntry(255,0,0,0).d, TAG_END', 'startscreen DTA_Color')
wr(p, s)

# DUMB carries its own copy of libvorbis's LPC routines; keep them apart from the linked libvorbis
p = 'libraries/ZMusic/thirdparty/dumb/include/internal/lpc.h'
s = rd(p)
s = sub1(s, '#define _V_LPC_H_\n', '#define _V_LPC_H_\n\n#define vorbis_lpc_from_data dumb_vorbis_lpc_from_data\n#define vorbis_lpc_predict dumb_vorbis_lpc_predict\n', 'dumb lpc rename')
wr(p, s)

# ---------------------------------------------------------------- GL state shared with the frontend
p = 'src/common/rendering/gles/gles_renderstate.h'
s = rd(p)
s = sub1(s, '\tvoid Reset();\n', '\tvoid Reset();\n\tvoid ResetGLCaches();\n', 'gles ResetGLCaches decl')
wr(p, s)
p = 'src/common/rendering/gles/gles_renderstate.cpp'
s = rd(p)
s = sub1(s, '\tmCurrentIndexBuffer = nullptr;\n\n}\n', '''\tmCurrentIndexBuffer = nullptr;

}

// Restores the GL state set up in InitializeState and drops the cached GL state,
// for frontends that draw with their own GL state between frames.
void FGLRenderState::ResetGLCaches()
{
	glEnable(GL_BLEND);
	glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
	glBlendEquation(GL_FUNC_ADD);
	glDisable(GL_CULL_FACE);
	glDisable(GL_SCISSOR_TEST);
	glDisable(GL_STENCIL_TEST);
	glDisable(GL_DEPTH_TEST);
	glDepthFunc(GL_LESS);
	glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
	glDepthMask(GL_TRUE);
	glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
	glActiveTexture(GL_TEXTURE0);
	FHardwareTexture::UnbindAll();

	stRenderStyle.AsDWORD = ~0u;
	stSrcBlend = stDstBlend = -1;
	stBlendEquation = -1;
	mCurrentVertexBuffer = nullptr;
	mCurrentIndexBuffer = nullptr;
}
''', 'gles ResetGLCaches impl')
s = s.rstrip('\n') + '\n\nvoid Libretro_ResetGLESState()\n{\n\tOpenGLESRenderer::gl_RenderState.ResetGLCaches();\n}\n'
wr(p, s)

# ---------------------------------------------------------------- CMake (top)
p = 'CMakeLists.txt'
s = rd(p)
s = sub1(s, 'option( NO_OPENAL "Disable OpenAL sound support" OFF )\n', '''option( ENABLE_LIBRETRO "Build the EmulatorStream libretro core instead of the executable" OFF )
if( ENABLE_LIBRETRO )
	set( HAVE_VULKAN OFF CACHE BOOL "" FORCE )
	set( NO_OPENAL ON CACHE BOOL "" FORCE )
	set( SEND_ANON_STATS OFF CACHE BOOL "" FORCE )
	set( CMAKE_POSITION_INDEPENDENT_CODE ON )
	set( CMAKE_DISABLE_FIND_PACKAGE_SDL2 ON )
	add_definitions( -D__LIBRETRO__ )
	if( EMSCRIPTEN )
		# Native wasm exceptions (the engine throws), threads for RetroArch's threaded build
		add_compile_options( -fwasm-exceptions -pthread )
		set( HAVE_VM_JIT OFF CACHE BOOL "" FORCE )
		# Static audio decoders from patches/uzdoom/deps.sh (no run-time library loading in wasm)
		set( ES_AUDIO_DIR "${CMAKE_SOURCE_DIR}/wasm-audio" )
		if( EXISTS "${ES_AUDIO_DIR}/lib/libsndfile.a" AND EXISTS "${ES_AUDIO_DIR}/lib/libmpg123.a" )
			set( DYN_SNDFILE OFF CACHE BOOL "" FORCE )
			set( DYN_MPG123 OFF CACHE BOOL "" FORCE )
			set( SNDFILE_INCLUDE_DIR "${ES_AUDIO_DIR}/include" CACHE PATH "" FORCE )
			set( SNDFILE_LIBRARY "${ES_AUDIO_DIR}/lib/libsndfile.a" CACHE FILEPATH "" FORCE )
			set( MPG123_INCLUDE_DIR "${ES_AUDIO_DIR}/include" CACHE PATH "" FORCE )
			set( MPG123_LIBRARY "${ES_AUDIO_DIR}/lib/libmpg123.a" CACHE FILEPATH "" FORCE )
			# The core build merges every archive in the build tree into the core archive
			file( GLOB ES_AUDIO_LIBS "${ES_AUDIO_DIR}/lib/*.a" )
			file( COPY ${ES_AUDIO_LIBS} DESTINATION "${CMAKE_BINARY_DIR}/es-audio" )
		else()
			message( WARNING "wasm-audio missing: OGG/FLAC/WAV/MP3 music and sounds will be silent" )
		endif()
	endif()
endif()

option( NO_OPENAL "Disable OpenAL sound support" OFF )
''', 'top option')
s = sub1(s, '\tinclude(${IMPORT_EXECUTABLES})\n', '''	if( NOT IS_ABSOLUTE "${IMPORT_EXECUTABLES}" )
		set( IMPORT_EXECUTABLES "${CMAKE_SOURCE_DIR}/${IMPORT_EXECUTABLES}" )
	endif()
	include(${IMPORT_EXECUTABLES})
''', 'import path')
# Makefile generators don't see the cross-directory gitinfo.h rule
s = sub1(s, '\t\tSOURCES ${PK3_SRCS})\n', '\t\tSOURCES ${PK3_SRCS})\n\tadd_dependencies( ${PK3_TARGET} revision_check )\n', 'pk3 after gitinfo')
s = sub1(s, '''	elseif( NOT MINGW AND NOT HAIKU AND NOT "${CMAKE_SYSTEM_NAME}" STREQUAL "SunOS" )
		# Generic GCC/Clang requires position independent executable''', '''	elseif( NOT MINGW AND NOT HAIKU AND NOT "${CMAKE_SYSTEM_NAME}" STREQUAL "SunOS" AND NOT ENABLE_LIBRETRO )
		# Generic GCC/Clang requires position independent executable''', 'no PIE for the core')
wr(p, s)

# ---------------------------------------------------------------- CMake (src)
p = 'src/CMakeLists.txt'
s = rd(p)
s = sub1(s, '\tif( NOT APPLE OR NOT OSX_COCOA_BACKEND )\n\t\tfind_package( SDL2 CONFIG REQUIRED )',
         '\tif( NOT ENABLE_LIBRETRO AND (NOT APPLE OR NOT OSX_COCOA_BACKEND) )\n\t\tfind_package( SDL2 CONFIG REQUIRED )', 'sdl find')
s = sub1(s, 'if( WIN32 )\n\tset( SYSTEM_SOURCES_DIR common/platform/win32 )', '''set( PLAT_LIBRETRO_SOURCES
	common/platform/libretro/lr_core.cpp
	common/platform/libretro/lr_input.cpp
	common/platform/libretro/lr_sound.cpp
	common/platform/libretro/lr_system.cpp
	common/platform/libretro/lr_video.cpp )

if( ENABLE_LIBRETRO )
	set( SYSTEM_SOURCES_DIR common/platform/posix common/platform/libretro )
	set( SYSTEM_SOURCES ${PLAT_LIBRETRO_SOURCES} )
	set( OTHER_SYSTEM_SOURCES ${PLAT_WIN32_SOURCES} ${PLAT_POSIX_SOURCES} ${PLAT_SDL_SOURCES} ${PLAT_OSX_SOURCES} ${PLAT_COCOA_SOURCES} ${PLAT_UNIX_SOURCES} )
elseif( WIN32 )
	set( SYSTEM_SOURCES_DIR common/platform/win32 )''', 'platform select')
s = sub1(s, 'add_executable( zdoom MACOSX_BUNDLE ${GAME_SOURCES} )', '''if( ENABLE_LIBRETRO AND EMSCRIPTEN )
	# RetroArch links the core statically into the wasm. Native functions, CVARs and CCMDs register
	# from objects nothing references, so the archive becomes one partially linked object.
	add_library( zdoom STATIC ${GAME_SOURCES} )
	add_custom_command( TARGET zdoom POST_BUILD
		COMMAND ${CMAKE_C_COMPILER} -r -pthread -Wl,--whole-archive $<TARGET_FILE:zdoom> -Wl,--no-whole-archive -o ${CMAKE_CURRENT_BINARY_DIR}/zdoom_whole.o
		COMMAND ${CMAKE_COMMAND} -E remove $<TARGET_FILE:zdoom>
		COMMAND ${CMAKE_AR} rcs $<TARGET_FILE:zdoom> ${CMAKE_CURRENT_BINARY_DIR}/zdoom_whole.o
		# ZMusic's own miniz copy would clash with the engine's, now always linked
		COMMAND ${CMAKE_AR} d $<TARGET_FILE:zmusic> miniz.c.o
		VERBATIM )
elseif( ENABLE_LIBRETRO )
	add_library( zdoom SHARED ${GAME_SOURCES} )
	if( NOT EMSCRIPTEN AND NOT APPLE )
		# Export only the libretro API: engine globals such as glMapBufferRange
		# must not bind to the frontend's GL library.
		target_link_options( zdoom PRIVATE -Wl,--no-undefined -Wl,-Bsymbolic
			-Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/common/platform/libretro/link.T )
	endif()
else()
	add_executable( zdoom MACOSX_BUNDLE ${GAME_SOURCES} )
endif()''', 'target')
s = sub1(s, 'set_target_properties( zdoom PROPERTIES OUTPUT_NAME ${ZDOOM_EXE_NAME} )\n', '''set_target_properties( zdoom PROPERTIES OUTPUT_NAME ${ZDOOM_EXE_NAME} )
if( ENABLE_LIBRETRO )
	set_target_properties( zdoom PROPERTIES OUTPUT_NAME uzdoom_libretro PREFIX "" LIBRARY_OUTPUT_DIRECTORY ${ZDOOM_OUTPUT_DIR} )
endif()
''', 'output name')
s = sub1(s, 'if (WIN32)\n\t# nothing\nelseif (APPLE)', 'if (WIN32 OR ENABLE_LIBRETRO)\n\t# nothing\nelseif (APPLE)', 'link-make')
s = sub1(s, 'else()\n\tmessage( SEND_ERROR "Could not find libvpx" )', '''elseif( ENABLE_LIBRETRO AND EMSCRIPTEN )
	add_definitions( -DES_NO_VPX )
else()
	message( SEND_ERROR "Could not find libvpx" )''', 'vpx optional')
wr(p, s)

# ZMusic FluidSynth: with reverb on, channels start at the GS/AWE32 reverb send
# (CC91 = 40) like the Sound Canvas and AWE32 drivers; songs can still change it.
p = 'libraries/ZMusic/source/mididevices/music_fluidsynth_mididevice.cpp'
s = rd(p)
s = sub1(s, '''int FluidSynthMIDIDevice::OpenRenderer()
{''', '''static void DefaultReverbSend(fluid_synth_t *synth)
{
	if (fluidConfig.fluid_reverb)
		for (int ch = 0; ch < 16; ch++) fluid_synth_cc(synth, ch, 91, 40);
}

int FluidSynthMIDIDevice::OpenRenderer()
{''', 'fluid reverb send helper')
s = sub1(s, '''	//fluid_synth_system_reset(FluidSynth);
	return 0;''', '''	//fluid_synth_system_reset(FluidSynth);
	DefaultReverbSend(FluidSynth);
	return 0;''', 'fluid reverb send at open')
s = sub1(s, '''	fluid_synth_sysex(FluidSynth, (const char *)data + 1, len - excludedByteCount, NULL, NULL, NULL, 0);
}''', '''	fluid_synth_sysex(FluidSynth, (const char *)data + 1, len - excludedByteCount, NULL, NULL, NULL, 0);
	// GM System On / GS Reset clear the controllers
	bool gm = len >= 6 && data[1] == 0x7E && data[3] == 0x09;
	bool gs = len >= 10 && data[1] == 0x41 && data[4] == 0x12 && data[5] == 0x40 && data[6] == 0x00 && data[7] == 0x7F;
	if (gm || gs) DefaultReverbSend(FluidSynth);
}''', 'fluid reverb send after reset')
wr(p, s)

print('applied OK')
