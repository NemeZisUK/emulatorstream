// Default key/pad maps per system and core, laid out by button position on the original pad (EmulatorStream.js).
// Each button: [RetroPad id, label, keyboard key, pad button]. Pad names follow gamepad.js (W3C standard positions).

export const LAYOUT_VERSION = 1;

// Layouts changed after release: saved maps equal to an older default of the same layout move to the new one
export const LAYOUT_REVISIONS = { "doom": 2 };
export const layoutVersion = (key) => LAYOUT_REVISIONS[key] || LAYOUT_VERSION;

const LEFT = "BUTTON_3", BOTTOM = "BUTTON_1", RIGHT = "BUTTON_2", TOP = "BUTTON_4";
const LB = "LEFT_TOP_SHOULDER", RB = "RIGHT_TOP_SHOULDER", LT = "LEFT_BOTTOM_SHOULDER", RT = "RIGHT_BOTTOM_SHOULDER";
const START = "START", SELECT = "SELECT", L3 = "LEFT_STICK", R3 = "RIGHT_STICK";

// Upstream EmulatorJS default (player 1), used for Nintendo pads and to spot saved maps nobody changed
export const UPSTREAM_DEFAULT = {
    0: { value: "x", value2: "BUTTON_2" }, 1: { value: "s", value2: "BUTTON_4" },
    2: { value: "v", value2: "SELECT" }, 3: { value: "enter", value2: "START" },
    4: { value: "up arrow", value2: "DPAD_UP" }, 5: { value: "down arrow", value2: "DPAD_DOWN" },
    6: { value: "left arrow", value2: "DPAD_LEFT" }, 7: { value: "right arrow", value2: "DPAD_RIGHT" },
    8: { value: "z", value2: "BUTTON_1" }, 9: { value: "a", value2: "BUTTON_3" },
    10: { value: "q", value2: "LEFT_TOP_SHOULDER" }, 11: { value: "e", value2: "RIGHT_TOP_SHOULDER" },
    12: { value: "tab", value2: "LEFT_BOTTOM_SHOULDER" }, 13: { value: "r", value2: "RIGHT_BOTTOM_SHOULDER" },
    14: { value: "", value2: "LEFT_STICK" }, 15: { value: "", value2: "RIGHT_STICK" },
    16: { value: "h", value2: "LEFT_STICK_X:+1" }, 17: { value: "f", value2: "LEFT_STICK_X:-1" },
    18: { value: "g", value2: "LEFT_STICK_Y:+1" }, 19: { value: "t", value2: "LEFT_STICK_Y:-1" },
    20: { value: "l", value2: "RIGHT_STICK_X:+1" }, 21: { value: "j", value2: "RIGHT_STICK_X:-1" },
    22: { value: "k", value2: "RIGHT_STICK_Y:+1" }, 23: { value: "i", value2: "RIGHT_STICK_Y:-1" },
    24: { value: "1" }, 25: { value: "2" }, 26: { value: "3" },
    27: {}, 28: {}, 29: {}, 30: {}, 31: {}
};

const DPAD = [
    [4, "UP", "up arrow", "DPAD_UP"], [5, "DOWN", "down arrow", "DPAD_DOWN"],
    [6, "LEFT", "left arrow", "DPAD_LEFT"], [7, "RIGHT", "right arrow", "DPAD_RIGHT"]
];
const LSTICK = [
    [19, "L STICK UP", "t", "LEFT_STICK_Y:-1"], [18, "L STICK DOWN", "g", "LEFT_STICK_Y:+1"],
    [17, "L STICK LEFT", "f", "LEFT_STICK_X:-1"], [16, "L STICK RIGHT", "h", "LEFT_STICK_X:+1"]
];
const RSTICK = [
    [23, "R STICK UP", "i", "RIGHT_STICK_Y:-1"], [22, "R STICK DOWN", "k", "RIGHT_STICK_Y:+1"],
    [21, "R STICK LEFT", "j", "RIGHT_STICK_X:-1"], [20, "R STICK RIGHT", "l", "RIGHT_STICK_X:+1"]
];

// Nintendo pads keep upstream's by-letter pad buttons; only the keyboard follows positions
const nin = (list) => list.map(([id, label, key]) => [id, label, key, UPSTREAM_DEFAULT[id] && UPSTREAM_DEFAULT[id].value2]);
// Upstream key and pad for buttons with no position rule (difficulty switches, keypads)
const up = (id, label) => [id, label, UPSTREAM_DEFAULT[id].value, UPSTREAM_DEFAULT[id].value2];

// RetroPad by position: B bottom, A right, Y left, X top
const retropad = (labels = {}) => [
    [0, "B", "x", BOTTOM], [8, "A", "c", RIGHT], [1, "Y", "z", LEFT], [9, "X", "s", TOP],
    [10, "L", "q", LB], [11, "R", "e", RB], [12, "L2", "tab", LT], [13, "R2", "r", RT],
    [14, "L3", "", L3], [15, "R3", "", R3],
    [2, "SELECT", "shift", SELECT], [3, "START", "enter", START],
    ...DPAD, ...LSTICK, ...RSTICK
].map(b => labels[b[0]] !== undefined ? [b[0], labels[b[0]], b[2], b[3]] : b)
    .filter(b => b[1] !== null);

// Mega Drive: A,B,C = left, bottom, right; X = RB, Y = top, Z = RT; Mode = Select
const segaMD = [
    [1, "A", "z", LEFT], [0, "B", "x", BOTTOM], [8, "C", "c", RIGHT],
    [10, "X", "a", RB], [9, "Y", "s", TOP], [11, "Z", "d", RT],
    [3, "START", "enter", START], [2, "MODE", "shift", SELECT], ...DPAD
];

// Saturn: A,B,C = left, bottom, right; X = LB, Y = top, Z = RB; L/R = triggers. Cores differ on C/Z.
const saturn = (c, z) => [
    [0, "A", "z", LEFT], [8, "B", "x", BOTTOM], [c, "C", "c", RIGHT],
    [1, "X", "a", LB], [9, "Y", "s", TOP], [z, "Z", "d", RB],
    [12, "L", "q", LT], [13, "R", "e", RT],
    [3, "START", "enter", START], ...DPAD
];

const psFace = [
    [0, "ｘ", "x", BOTTOM], [8, "○", "c", RIGHT], [1, "□", "z", LEFT], [9, "△", "s", TOP]
];

// Arcade 6-button: top row X / Y / RB, bottom row A / B / RT; button 1 (RetroPad B) on the bottom button
const arcade = [
    [1, "Y", "a", LEFT], [9, "X", "s", TOP], [10, "L", "d", RB],
    [0, "B", "z", BOTTOM], [8, "A", "x", RIGHT], [11, "R", "c", RT],
    [12, "L2", "q", LB], [13, "R2", "tab", LT], [14, "L3", "", L3], [15, "R3", "", R3],
    [2, "INSERT COIN", "shift", SELECT], [3, "START", "enter", START],
    ...DPAD, ...LSTICK, ...RSTICK
];

export const LAYOUTS = {
    "segaMD": segaMD,
    "segaCD": segaMD,
    "sega32x": segaMD,
    "segaMS": [[0, "BUTTON 1 / START", "x", BOTTOM], [8, "BUTTON 2", "c", RIGHT], [2, "PAUSE", "enter", START], ...DPAD],
    "segaGG": [[0, "BUTTON 1", "x", BOTTOM], [8, "BUTTON 2", "c", RIGHT], [3, "START", "enter", START], ...DPAD],
    "segaSaturn": saturn(11, 10),
    "segaSaturn:yabause": saturn(11, 10),
    "segaSaturn:yabasanshiro": saturn(10, 11),
    "psx": [
        ...psFace,
        [10, "L1", "q", LB], [11, "R1", "e", RB], [12, "L2", "tab", LT], [13, "R2", "r", RT],
        [14, "L3", "", L3], [15, "R3", "", R3],
        [2, "SELECT", "shift", SELECT], [3, "START", "enter", START], ...DPAD, ...LSTICK, ...RSTICK
    ],
    "psp": [
        ...psFace, [10, "L", "q", LB], [11, "R", "e", RB],
        [2, "SELECT", "shift", SELECT], [3, "START", "enter", START], ...DPAD, ...LSTICK
    ],
    // PC Engine: II left of I on the real pad
    "pce": [[0, "II", "x", BOTTOM], [8, "I", "c", RIGHT], [2, "SELECT", "shift", SELECT], [3, "RUN", "enter", START], ...DPAD],
    // PC-FX: bottom row III II I, top row IV V VI (same rule as Mega Drive)
    "pcfx": [
        [9, "III", "z", LEFT], [0, "II", "x", BOTTOM], [8, "I", "c", RIGHT],
        [1, "IV", "a", RB], [10, "V", "s", TOP], [11, "VI", "d", RT],
        [12, "MODE1", "q", LB], [13, "MODE2", "e", LT],
        [3, "RUN", "enter", START], [2, "SELECT", "shift", SELECT], ...DPAD
    ],
    "3do": [
        [1, "A", "z", LEFT], [0, "B", "x", BOTTOM], [8, "C", "c", RIGHT],
        [10, "L", "q", LB], [11, "R", "e", RB],
        [2, "X", "shift", SELECT], [3, "P", "enter", START], ...DPAD
    ],
    "neogeocd": [
        [0, "A", "x", BOTTOM], [8, "B", "c", RIGHT], [1, "C", "z", LEFT], [9, "D", "s", TOP],
        [2, "SELECT", "shift", SELECT], [3, "START", "enter", START], ...DPAD
    ],
    // Jaguar: C B A from left to right
    "jaguar": [
        [1, "C", "z", LEFT], [0, "B", "x", BOTTOM], [8, "A", "c", RIGHT],
        [2, "PAUSE", "shift", SELECT], [3, "OPTION", "enter", START], ...DPAD
    ],
    "arcade": arcade,
    "mame": arcade,
    "ngp": [[0, "A", "x", BOTTOM], [8, "B", "c", RIGHT], [3, "OPTION", "enter", START], ...DPAD],
    "ws": [
        [0, "B", "x", BOTTOM], [8, "A", "c", RIGHT], [3, "START", "enter", START],
        [4, "X UP", "up arrow", "DPAD_UP"], [5, "X DOWN", "down arrow", "DPAD_DOWN"],
        [6, "X LEFT", "left arrow", "DPAD_LEFT"], [7, "X RIGHT", "right arrow", "DPAD_RIGHT"],
        up(13, "Y UP"), up(12, "Y DOWN"), up(10, "Y LEFT"), up(11, "Y RIGHT")
    ],
    "lynx": [
        [0, "B", "x", BOTTOM], [8, "A", "c", RIGHT], [10, "OPTION 1", "q", LB], [11, "OPTION 2", "e", RB],
        [3, "START", "enter", START], ...DPAD
    ],
    "atari2600": [
        [0, "FIRE", "x", BOTTOM], [2, "SELECT", "shift", SELECT], [3, "RESET", "enter", START], ...DPAD,
        up(10, "LEFT DIFFICULTY A"), up(12, "LEFT DIFFICULTY B"), up(11, "RIGHT DIFFICULTY A"),
        up(13, "RIGHT DIFFICULTY B"), up(14, "COLOR"), up(15, "B/W")
    ],
    "atari7800": [
        [0, "BUTTON 1", "x", BOTTOM], [8, "BUTTON 2", "c", RIGHT], [2, "SELECT", "shift", SELECT],
        [3, "PAUSE", "enter", START], up(9, "RESET"), ...DPAD,
        up(10, "LEFT DIFFICULTY"), up(11, "RIGHT DIFFICULTY")
    ],
    "nes": nin([[8, "A", "c"], [0, "B", "x"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD,
        [10, "SWAP DISKS", "q"], [11, "EJECT/INSERT DISK", "e"]]),
    "nes:nestopia": nin([[8, "A", "c"], [0, "B", "x"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD,
        [10, "SWAP DISKS", "q"]]),
    "nes:mesen": nin([[8, "A", "c"], [0, "B", "x"], [9, "TURBO A", "s"], [1, "TURBO B", "z"], [2, "SELECT", "shift"],
        [3, "START", "enter"], ...DPAD, [10, "NEXT DISK", "q"], [11, "SWITCH DISK SIDE", "e"]]),
    "gb": nin([[8, "A", "c"], [0, "B", "x"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD]),
    "gba": nin([[8, "A", "c"], [0, "B", "x"], [10, "L", "q"], [11, "R", "e"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD]),
    "snes": nin([[8, "A", "c"], [0, "B", "x"], [9, "X", "s"], [1, "Y", "z"], [2, "SELECT", "shift"], [3, "START", "enter"],
        ...DPAD, [10, "L", "q"], [11, "R", "e"]]),
    "nds": nin([[8, "A", "c"], [0, "B", "x"], [9, "X", "s"], [1, "Y", "z"], [2, "SELECT", "shift"], [3, "START", "enter"],
        ...DPAD, [10, "L", "q"], [11, "R", "e"], [14, "Microphone", ""]]),
    "vb": nin([[8, "A", "c"], [0, "B", "x"], [10, "L", "q"], [11, "R", "e"], [2, "SELECT", "shift"], [3, "START", "enter"],
        [4, "LEFT D-PAD UP", "up arrow"], [5, "LEFT D-PAD DOWN", "down arrow"],
        [6, "LEFT D-PAD LEFT", "left arrow"], [7, "LEFT D-PAD RIGHT", "right arrow"],
        [19, "RIGHT D-PAD UP", "t"], [18, "RIGHT D-PAD DOWN", "g"], [17, "RIGHT D-PAD LEFT", "f"], [16, "RIGHT D-PAD RIGHT", "h"]]),
    // N64 by letter: A on the pad's A, B on the pad's B; C-buttons on the right stick
    "n64": [
        [0, "A", "x", BOTTOM], [1, "B", "z", RIGHT], [3, "START", "enter", START],
        [4, "D-PAD UP", "up arrow", "DPAD_UP"], [5, "D-PAD DOWN", "down arrow", "DPAD_DOWN"],
        [6, "D-PAD LEFT", "left arrow", "DPAD_LEFT"], [7, "D-PAD RIGHT", "right arrow", "DPAD_RIGHT"],
        [10, "L", "q", LB], [11, "R", "e", RB], [12, "Z", "tab", LT],
        [19, "STICK UP", "t", "LEFT_STICK_Y:-1"], [18, "STICK DOWN", "g", "LEFT_STICK_Y:+1"],
        [17, "STICK LEFT", "f", "LEFT_STICK_X:-1"], [16, "STICK RIGHT", "h", "LEFT_STICK_X:+1"],
        [23, "C-PAD UP", "i", "RIGHT_STICK_Y:-1"], [22, "C-PAD DOWN", "k", "RIGHT_STICK_Y:+1"],
        [21, "C-PAD LEFT", "j", "RIGHT_STICK_X:-1"], [20, "C-PAD RIGHT", "l", "RIGHT_STICK_X:+1"]
    ],
    "3ds": nin([[8, "A", "c"], [0, "B", "x"], [9, "X", "s"], [1, "Y", "z"], [10, "L", "q"], [11, "R", "e"],
        [12, "ZL", "tab"], [13, "ZR", "r"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD,
        [19, "CIRCLE PAD UP", "t"], [18, "CIRCLE PAD DOWN", "g"], [17, "CIRCLE PAD LEFT", "f"], [16, "CIRCLE PAD RIGHT", "h"],
        [23, "C-STICK UP", "i"], [22, "C-STICK DOWN", "k"], [21, "C-STICK LEFT", "j"], [20, "C-STICK RIGHT", "l"]]),
    // puae / vice: Select opens the core's on-screen keyboard
    "amiga": retropad({ 0: "FIRE / RED", 8: "2ND FIRE / BLUE", 1: "GREEN", 9: "YELLOW", 10: "L / REWIND", 11: "R / FORWARD", 2: "SELECT / KEYBOARD", 3: "START / PLAY" }),
    // hatari's default button mapper
    "atarist": retropad({ 0: "FIRE", 8: "TURBO FIRE", 9: "KEYBOARD", 2: "JOY / MOUSE", 3: "SETTINGS" }),
    // MSX / X68000: trigger 1 (RetroPad A) is the main button → bottom
    "msx": [[8, "BUTTON 1", "x", BOTTOM], [0, "BUTTON 2", "c", RIGHT], ...retropad({ 0: null, 8: null, 1: "3", 9: "4", 10: "5", 11: "6" })],
    "x68000": [[8, "A", "x", BOTTOM], [0, "B", "c", RIGHT], ...retropad({ 0: null, 8: null })],
    // xmil: RetroPad A/B are the X1 joystick triggers 1/2
    "x1": [[8, "TRIGGER 1", "x", BOTTOM], [0, "TRIGGER 2", "c", RIGHT], ...retropad({ 0: null, 8: null })],
    // DOSBox Pure: L3 opens its menu / on-screen keyboard
    "dos": retropad({ 14: "L3 / MENU" }),
    "c64": retropad({ 0: "FIRE", 2: "SELECT / KEYBOARD" }),
    "c128": retropad({ 0: "FIRE", 2: "SELECT / KEYBOARD" }),
    "pet": retropad({ 2: "SELECT / KEYBOARD" }),
    "plus4": retropad({ 0: "FIRE", 2: "SELECT / KEYBOARD" }),
    "vic20": retropad({ 0: "FIRE", 2: "SELECT / KEYBOARD" }),
    "intv": retropad(),
    // 81: D-pad = cursor keys 5-8, other buttons type 0 unless the core's game database maps them; Select = keyboard
    "zx81": retropad({ 0: "FIRE", 2: "SELECT / KEYBOARD" }),
    "atari5200": retropad(),
    // fake-08: O = bottom, X = right, Start = pause menu
    "pico8": [[0, "O", "x", BOTTOM], [8, "X", "c", RIGHT], [3, "PAUSE", "enter", START], ...DPAD],
    // prboom "Gamepad Modern" device (our core patch 0002): twin-stick, no vertical look, RT fire, LT run, A use.
    // The keyboard and mouse go straight to the core (WASD + mouse, 1-9, E/Space use); these keys are the fallback
    // when Direct Keyboard Input is off.
    "doom": [
        [13, "FIRE", "ctrl", RT], [12, "RUN", "shift", LT],
        [0, "USE / OK", "space", BOTTOM], [8, "180 TURN / BACK", "x", RIGHT],
        [1, "PREVIOUS WEAPON", "q", LEFT], [9, "NEXT WEAPON", "e", TOP],
        [10, "PREVIOUS WEAPON (LB)", "", LB], [11, "NEXT WEAPON (RB)", "", RB],
        [14, "ALWAYS RUN ON/OFF", "caps lock", L3], [15, "180 TURN", "", R3],
        [2, "MAP", "tab", SELECT], [3, "MENU", "enter", START],
        [4, "FORWARD", "up arrow", "DPAD_UP"], [5, "BACK", "down arrow", "DPAD_DOWN"],
        [6, "TURN LEFT", "left arrow", "DPAD_LEFT"], [7, "TURN RIGHT", "right arrow", "DPAD_RIGHT"],
        [19, "MOVE FORWARD", "w", "LEFT_STICK_Y:-1"], [18, "MOVE BACK", "s", "LEFT_STICK_Y:+1"],
        [17, "STRAFE LEFT", "a", "LEFT_STICK_X:-1"], [16, "STRAFE RIGHT", "d", "LEFT_STICK_X:+1"],
        [21, "TURN LEFT (STICK)", "j", "RIGHT_STICK_X:-1"], [20, "TURN RIGHT (STICK)", "l", "RIGHT_STICK_X:+1"]
    ],
    // UZDoom's own default pad binds (rebindable in its menu); keyboard and mouse go straight to the core
    "doom:uzdoom": [
        [13, "FIRE", "ctrl", RT], [12, "ALT FIRE", "z", LT],
        [0, "USE / OK", "space", BOTTOM], [8, "CROUCH / BACK", "c", RIGHT],
        [1, "RELOAD", "r", LEFT], [9, "JUMP", "x", TOP],
        [10, "PREVIOUS WEAPON", "q", LB], [11, "NEXT WEAPON", "e", RB],
        [15, "ZOOM", "", R3], [2, "MAP", "tab", SELECT], [3, "MENU", "enter", START],
        [4, "WEAPON SLOT 1", "up arrow", "DPAD_UP"], [5, "USE ITEM", "down arrow", "DPAD_DOWN"],
        [6, "PREVIOUS ITEM", "left arrow", "DPAD_LEFT"], [7, "NEXT ITEM", "right arrow", "DPAD_RIGHT"],
        [19, "MOVE FORWARD", "w", "LEFT_STICK_Y:-1"], [18, "MOVE BACK", "s", "LEFT_STICK_Y:+1"],
        [17, "STRAFE LEFT", "a", "LEFT_STICK_X:-1"], [16, "STRAFE RIGHT", "d", "LEFT_STICK_X:+1"],
        [21, "TURN LEFT", "j", "RIGHT_STICK_X:-1"], [20, "TURN RIGHT", "l", "RIGHT_STICK_X:+1"],
        [23, "LOOK UP", "i", "RIGHT_STICK_Y:-1"], [22, "LOOK DOWN", "k", "RIGHT_STICK_Y:+1"]
    ],
    // atari800 core defaults (computer mode, and its 5200 mode)
    "atari800": retropad({ 0: "FIRE", 8: "FIRE 2", 1: "SPACE", 9: "RETURN", 2: "SELECT", 3: "START", 10: "OPTION", 12: "ESC", 13: "HELP", 14: "KEYBOARD" }),
    "atari5200:atari800": retropad({ 0: "FIRE 1", 8: "FIRE 2", 1: "#", 9: "*", 2: "PAUSE", 3: "START", 10: "0", 11: "1", 12: "2", 13: "3", 14: "7", 15: "KEYBOARD" }),
    // Vectrex: buttons 1-4 in a row on the real pad → left, bottom, right, top; keys z x c v
    "vectrex": [[8, "1", "z", LEFT], [0, "2", "x", BOTTOM], [9, "3", "c", RIGHT], [1, "4", "v", TOP], ...DPAD],
    // o2em: Select shows its on-screen keyboard, Y moves it; X and the shoulders type 0-6
    "odyssey2": [
        [0, "ACTION", "x", BOTTOM], [1, "MOVE KEYBOARD", "z", LEFT], [2, "KEYBOARD", "shift", SELECT],
        [9, "KEY 0", "s", TOP], [10, "KEY 1", "q", LB], [11, "KEY 2", "e", RB], [12, "KEY 3", "tab", LT],
        [13, "KEY 4", "r", RT], [14, "KEY 5", "", L3], [15, "KEY 6", "", R3], ...DPAD
    ],
    // FreeChaF: the hand controller's twist, push and pull; Start switches to the console's 1-4 keys
    "channelf": [
        [0, "PUSH", "x", BOTTOM], [9, "PULL", "s", TOP], [1, "TWIST LEFT", "z", LEFT], [8, "TWIST RIGHT", "c", RIGHT],
        [2, "SWAP PLAYERS", "shift", SELECT], [3, "CONSOLE KEYS", "enter", START], ...DPAD
    ],
    "pokemini": nin([[8, "A", "c"], [0, "B", "x"], [11, "C", "e"], [10, "SHAKE", "q"], [9, "TURBO A", "s"], [2, "POWER", "shift"], ...DPAD]),
    "supervision": nin([[8, "A", "c"], [0, "B", "x"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD]),
    "megaduck": nin([[8, "A", "c"], [0, "B", "x"], [2, "SELECT", "shift"], [3, "START", "enter"], ...DPAD]),
    // Uzebox uses a SNES pad
    "uzebox": nin([[8, "A", "c"], [0, "B", "x"], [9, "X", "s"], [1, "Y", "z"], [2, "SELECT", "shift"], [3, "START", "enter"],
        ...DPAD, [10, "L", "q"], [11, "R", "e"]]),
    // ep128emu: fire is RetroPad X, Y is ENTER, the shoulders type 0-3 (game menus), L3 shows the button map
    "enterprise": [
        [9, "FIRE", "x", BOTTOM], [1, "ENTER", "c", RIGHT], [10, "0", "q", LB], [11, "1", "e", RB],
        [12, "2", "tab", LT], [13, "3", "r", RT], [14, "BUTTON MAP", "", L3], [15, "ZOOM", "", R3], ...DPAD
    ],
    // theodore: Select shows its on-screen keyboard, Y moves it, Start runs the program
    "thomson": [
        [0, "FIRE", "x", BOTTOM], [1, "MOVE KEYBOARD", "z", LEFT], [2, "KEYBOARD", "shift", SELECT],
        [3, "START PROGRAM", "enter", START], ...DPAD
    ],
    // simcp: L shows its on-screen keyboard, X its disk menu, R resets
    "samcoupe": [
        [0, "FIRE", "x", BOTTOM], [8, "FIRE 2", "c", RIGHT], [10, "KEYBOARD", "", LB], [9, "DISK MENU", "", TOP],
        [11, "RESET", "", RB], ...DPAD
    ],
    // np2kai "Arrows" pad mode: each button types a PC-98 key, Start = RETURN, Select = ESC
    "pc98": [
        [0, "Z", "z", BOTTOM], [8, "X", "x", RIGHT], [1, "CTRL", "", LEFT], [9, "SPACE", "", TOP],
        [10, "BACKSPACE", "", LB], [11, "SHIFT", "", RB], [2, "ESC", "", SELECT], [3, "RETURN", "enter", START], ...DPAD
    ],
    // quasi88: buttons type PC-88 keys, the D-pad is the number pad 8/2/4/6, L/R change disk
    "pc88": [
        [0, "Z", "z", BOTTOM], [8, "X", "x", RIGHT], [1, "SPACE", "", LEFT], [9, "SHIFT", "", TOP],
        [10, "PREV DISK", "", LB], [11, "NEXT DISK", "", RB], [2, "I", "", SELECT], [3, "RETURN", "enter", START], ...DPAD
    ]
};

// Earlier defaults per layout key, newest first
const OLD_LAYOUTS = {
    "doom": [[
        [9, "FIRE", "ctrl", RT], [8, "USE / OK", "space", BOTTOM], [0, "STRAFE / BACK", "z", RIGHT], [1, "RUN", "shift", LT],
        [12, "PREVIOUS WEAPON", "q", LEFT], [13, "NEXT WEAPON", "e", TOP],
        [10, "STRAFE LEFT", "comma", LB], [11, "STRAFE RIGHT", "period", RB],
        [14, "TOGGLE RUN", "caps lock", L3], [15, "180 TURN", "x", R3],
        [2, "MAP", "tab", SELECT], [3, "MENU", "enter", START], ...DPAD,
        [19, "MOVE FORWARD", "w", "LEFT_STICK_Y:-1"], [18, "MOVE BACK", "s", "LEFT_STICK_Y:+1"],
        [17, "STRAFE LEFT (STICK)", "a", "LEFT_STICK_X:-1"], [16, "STRAFE RIGHT (STICK)", "d", "LEFT_STICK_X:+1"],
        [23, "LOOK UP", "i", "RIGHT_STICK_Y:-1"], [22, "LOOK DOWN", "k", "RIGHT_STICK_Y:+1"],
        [21, "TURN LEFT (STICK)", "j", "RIGHT_STICK_X:-1"], [20, "TURN RIGHT (STICK)", "l", "RIGHT_STICK_X:+1"]
    ]]
};

/** Layout for a control scheme + core, or null (upstream map stays) */
export function layoutFor(scheme, core) {
    if (typeof scheme !== "string") return null;
    const list = LAYOUTS[scheme + ":" + core] || LAYOUTS[scheme];
    if (!list) return null;
    return { key: LAYOUTS[scheme + ":" + core] ? scheme + ":" + core : scheme, buttons: list.map(([id, label, key, pad]) => ({ id, label, key, pad })) };
}

/** defaultControllers object for a layout (players 2-4 empty, quick state keys 1/2/3 as upstream) */
export function buildDefaults(layout) {
    const p0 = {};
    for (const b of layout.buttons) {
        const entry = { value: b.key || "" };
        if (b.pad) entry.value2 = b.pad;
        p0[b.id] = entry;
    }
    for (const id of [24, 25, 26]) p0[id] = { ...UPSTREAM_DEFAULT[id] };
    for (const id of [27, 28, 29, 30, 31]) if (!p0[id]) p0[id] = {};
    return { 0: p0, 1: {}, 2: {}, 3: {} };
}

const isEmpty = (e) => !e || ((e.value === undefined || e.value === "" || e.value === 0 || e.value === "0") && !e.value2 && !e.autofire);

/**
 * True when a saved control map is still upstream's default (never remapped): each saved player 1 button equals the
 * old default, players 2-4 hold nothing. toCode turns a key name or code into a key code. reference = the default
 * player 1 map to compare with (upstream's unless given).
 */
export function isUpstreamDefault(saved, toCode, reference = UPSTREAM_DEFAULT) {
    if (!saved || typeof saved !== "object") return false;
    const code = (v) => parseInt(toCode(v === undefined ? "" : v));
    let seen = 0;
    for (const p of [0, 1, 2, 3]) {
        const player = saved[p];
        if (!player) continue;
        if (typeof player !== "object") return false;
        for (const id of Object.keys(player)) {
            const e = player[id];
            if (p > 0) {
                if (!isEmpty(e)) return false;
                continue;
            }
            const d = reference[id];
            if (!d) { if (!isEmpty(e)) return false; continue; }
            if (!e || e.autofire || e.autoFireInterval) return false;
            if (code(e.value) !== code(d.value)) return false;
            if ((e.value2 || undefined) !== (d.value2 || undefined)) return false;
            seen++;
        }
    }
    return seen > 0;
}

/** Controls to use after loading saved settings: an untouched old default becomes the new layout */
export function migrateControls(coreSpecific, defaults, layoutActive, toCode, layoutKey) {
    const saved = coreSpecific && coreSpecific.controlSettings;
    if (!layoutActive || coreSpecific.controlLayout === layoutVersion(layoutKey)) return { controls: saved, migrated: false };
    const fresh = () => ({ controls: JSON.parse(JSON.stringify(defaults)), migrated: true });
    if (isUpstreamDefault(saved, toCode)) return fresh();
    for (const old of OLD_LAYOUTS[layoutKey] || []) {
        const ref = buildDefaults({ buttons: old.map(([id, label, key, pad]) => ({ id, label, key, pad })) })[0];
        if (isUpstreamDefault(saved, toCode, ref)) return fresh();
    }
    return { controls: saved, migrated: false };
}
