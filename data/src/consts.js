// Upstream EmulatorJS version this fork is based on. Kept as-is: core packs check it (minimumEJSVersion).
export const version = "4.3.0-pre";

// EmulatorStream.js (fork of EmulatorJS, GPLv3)
export const streamName = "EmulatorStream.js";
// Own version, semver: new systems or features = minor, fixes only = patch. Release tags are emustream-v<version>.
export const streamVersion = "0.7.1";
// Project home page
export const streamHome = "https://github.com/NemeZisUK/emulatorstream";

export const cores = {
    // atari800 first: a game given only the core name "atari800" takes the first system listing it
    "atari800": ["atari800"],
    "atari5200": ["a5200", "atari800"],
    "vb": ["beetle_vb"],
    "nds": ["melonds", "desmume", "desmume2015"],
    "arcade": ["fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2", "same_cdi"],
    "nes": ["fceumm", "nestopia", "mesen"],
    "gb": ["gambatte", "sameboy"],
    "coleco": ["gearcoleco"],
    "segaMS": ["smsplus", "genesis_plus_gx", "genesis_plus_gx_wide", "picodrive"],
    "segaMD": ["genesis_plus_gx", "genesis_plus_gx_wide", "picodrive"],
    "segaGG": ["genesis_plus_gx", "genesis_plus_gx_wide"],
    "segaCD": ["genesis_plus_gx", "genesis_plus_gx_wide", "picodrive"],
    "sega32x": ["picodrive"],
    "sega": ["genesis_plus_gx", "genesis_plus_gx_wide", "picodrive"],
    "lynx": ["handy"],
    "mame": ["mame2003_plus", "mame2003"],
    "ngp": ["mednafen_ngp"],
    "pce": ["mednafen_pce"],
    "pcfx": ["mednafen_pcfx"],
    "psx": ["pcsx_rearmed", "mednafen_psx_hw"],
    "ws": ["mednafen_wswan"],
    "gba": ["mgba"],
    "n64": ["mupen64plus_next", "parallel_n64"],
    "3do": ["opera"],
    "neogeocd": ["neocd"],
    "psp": ["ppsspp"],
    "atari7800": ["prosystem"],
    "snes": ["snes9x", "bsnes"],
    "atari2600": ["stella2014"],
    "jaguar": ["virtualjaguar"],
    "segaSaturn": ["yabause", "yabasanshiro"],
    "amiga": ["puae"],
    "x68000": ["px68k"],
    "atarist": ["hatari"],
    "msx": ["bluemsx"],
    "c64": ["vice_x64sc"],
    "c128": ["vice_x128"],
    "pet": ["vice_xpet"],
    "plus4": ["vice_xplus4"],
    "vic20": ["vice_xvic"],
    "dos": ["dosbox_pure"],
    "intv": ["freeintv"],
    "zx81": ["81"],
    "pico8": ["fake08"],
    "vectrex": ["vecx"],
    "odyssey2": ["o2em"],
    "channelf": ["freechaf"],
    "pokemini": ["pokemini"],
    "supervision": ["potator"],
    "megaduck": ["sameduck"],
    "uzebox": ["uzem"],
    "enterprise": ["ep128emu"],
    "thomson": ["theodore"],
    "samcoupe": ["simcp"],
    "pc98": ["np2kai"],
    "pc88": ["quasi88"],
    "x1": ["xmil"],
    // UZDoom first (runs everything incl. pk3/ZScript/Hexen/Strife); PrBoom stays as the light alternative
    "doom": ["uzdoom", "prboom"],
    "3ds": ["azahar"]
};

export const requiresThreads = ["ppsspp", "dosbox_pure", "azahar", "yabasanshiro", "uzdoom"];

export const requiresWebGL2 = ["ppsspp", "azahar", "yabasanshiro", "uzdoom"];

// Cores whose licence forbids commercial use (THIRD_PARTY.md)
export const nonCommercialCores = [
    "snes9x", "genesis_plus_gx", "genesis_plus_gx_wide", "picodrive", "fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2",
    "mame2003", "mame2003_plus", "opera", "px68k", "np2kai", "quasi88"
];

// Cores whose save states can't be taken from the page (bsnes switches its threads while serializing, which needs
// the core's own frame loop on emscripten; simcp and uzdoom have no save states, uzdoom saves in-game): state buttons
// are hidden and getState() refuses
export const noStateCores = ["bsnes", "simcp", "uzdoom"];

// Cores that mount a game zip themselves: a big zip is streamed even without a manifest, and its seek index is used
export const zipStreamCores = ["dosbox_pure"];

// Cores that copy a whole floppy image into their own memory on insert, so disk reads can't show a disk prompt
export const wholeDiskCores = ["px68k", "hatari"];

// Cores that write a changed disk back to its file only on eject
export const diskWritebackCores = ["px68k", "hatari"];

// Disk images whose writes are kept between visits (saved as overlays, see diskoverlay.js)
export const diskImageExtensions = [
    "adf", "hdf", "st", "msa", "stx", "dim", "xdf", "d88", "88d", "hdm", "dup", "2hd", "hdi", "fdi", "d64", "d71",
    "d81", "g64", "x64", "dsk", "img", "ima", "vfd", "atr", "xfd", "ssd", "dsd", "mfm", "fd", "sap",
    "sad", "mgt", "d98", "98d", "nfd", "fdd", "2d", "dx1", "tfd"
];

// Cores that only look for BIOS files in a subfolder of the system directory ("/")
export const biosSubdir = {
    "neocd": "neocd",
    "px68k": "keropi",
    "np2kai": "np2kai",
    "quasi88": "quasi88",
    "xmil": "xmil",
    "prboom": "prboom",
    // IWAD slots shared with prboom; the player hands the IWAD to the core through a playlist
    "uzdoom": "prboom"
};
