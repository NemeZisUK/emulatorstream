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
endif()

option( NO_OPENAL "Disable OpenAL sound support" OFF )
''', 'top option')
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
s = sub1(s, 'add_executable( zdoom MACOSX_BUNDLE ${GAME_SOURCES} )', '''if( ENABLE_LIBRETRO )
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
wr(p, s)

print('applied OK')
