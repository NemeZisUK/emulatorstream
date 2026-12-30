/**
 * On-screen touch pads for systems upstream has no pad for (or a wrong one): the console's button names, a D-pad and
 * the face buttons where they sit on the real controller. Same item format as EJS_VirtualGamepadSettings, plus
 * "color" (text and border colour) and "label" (the controllayouts.js name when the button text is shortened).
 */

// Words get a smaller font so they fit the 50px circle
const fit = (text) => (text.length > 2 ? { "fontSize": 16 } : {});

const DPAD = { "type": "dpad", "id": "dpad", "location": "left", "left": "50%", "top": "50%", "joystickInput": false, "inputValues": [4, 5, 6, 7] };
const center = (text, id, left, input, label) => ({ "type": "button", "text": text, "id": id, "location": "center", "left": left, "fontSize": 15, "block": true, "input_value": input, ...(label ? { "label": label } : {}) });
const START = center("Start", "start", 60, 3);
const SELECT = center("Select", "select", -5, 2);

// Four face buttons in a diamond: top, left, right, bottom; each [text, id, input, extra]
const diamond = (top, left, right, bottom) => [
    [top, { "left": 40 }], [left, { "top": 40 }], [right, { "left": 81, "top": 40 }], [bottom, { "left": 40, "top": 80 }]
].map(([[text, id, input, extra], pos]) => ({ "type": "button", "text": text, "id": id, "location": "right", ...pos, "bold": true, "input_value": input, ...fit(text), ...(extra || {}) }));

// Two rows of three (Mega Drive style): bottom row then top row, left to right
const sixButtons = (bottom, top) => [...bottom.map((b, i) => [b, 70, i]), ...top.map((b, i) => [b, 0, i])]
    .map(([[text, id, input], y, i]) => ({ "type": "button", "text": text, "id": id, "location": "right", "right": 145 - i * 70, "top": y, "bold": true, "input_value": input, ...fit(text) }));

// Two buttons side by side, bottom right
const twoButtons = (left, right) => [[left, 75], [right, 5]]
    .map(([[text, id, input], x]) => ({ "type": "button", "text": text, "id": id, "location": "right", "right": x, "top": 70, "bold": true, "input_value": input, ...fit(text) }));

const single = (text, id, input) => ({ "type": "button", "text": text, "id": id, "location": "right", "left": 40, "top": 40, "bold": true, "input_value": input, ...fit(text) });

// PlayStation face buttons on the RetroPad: ✕ = B, ○ = A, □ = Y, △ = X (same labels as controllayouts.js)
const psFace = diamond(["△", "triangle", 9], ["□", "square", 1], ["○", "circle", 8], ["ｘ", "cross", 0]);

const shoulder = (text, id, side, offset, input, top = -100) => ({ "type": "button", "text": text, "id": id, "location": side, [side]: offset, "top": top, "bold": true, "block": true, "input_value": input });

// Saturn: A B C bottom row, X Y Z top row, L/R triggers; yabause and YabaSanshiro swap C and Z
const saturn = (c, z) => [
    ...sixButtons([["A", "a", 0], ["B", "b", 8], ["C", "c", c]], [["X", "x", 1], ["Y", "y", 9], ["Z", "z", z]]),
    DPAD, center("Start", "start", 30, 3),
    shoulder("L", "l", "left", 3, 12, -90), shoulder("R", "r", "right", 3, 13, -90)
];

const COLOUR = { red: "#ff4d4d", blue: "#4d8dff", green: "#3ccf4e", yellow: "#ffd23f" };
const small = (c) => ({ "fontSize": 13, "color": c });

// Commodore computers: one fire button; Select opens the core's on-screen keyboard
const commodore = [single("Fire", "fire", 0), DPAD, center("Keys", "keys", 30, 2, "KEYBOARD")];

export const TOUCH_LAYOUTS = {
    "psx": [
        ...psFace, DPAD, START, SELECT,
        shoulder("L2", "l2", "left", 3, 12), shoulder("L1", "l1", "left", 68, 10),
        shoulder("R1", "r1", "right", 68, 11), shoulder("R2", "r2", "right", 3, 13)
    ],
    "psp": [
        ...psFace, DPAD, START, SELECT,
        shoulder("L", "l", "left", 3, 10), shoulder("R", "r", "right", 3, 11)
    ],
    // Same RetroPad buttons as the neogeocd entry in controllayouts.js
    "neogeocd": [
        ...diamond(["D", "d", 9], ["C", "c", 1], ["B", "b", 8], ["A", "a", 0]),
        DPAD, START, SELECT
    ],
    "segaSaturn": saturn(11, 10),
    "segaSaturn:yabause": saturn(11, 10),
    "segaSaturn:yabasanshiro": saturn(10, 11),
    // CD32 pad colours; plain Amiga joystick games use red (fire) and blue
    "amiga": [
        ...diamond(["Yellow", "yellow", 9, small(COLOUR.yellow)], ["Green", "green", 1, small(COLOUR.green)],
            ["Blue", "blue", 8, small(COLOUR.blue)], ["Red", "red", 0, small(COLOUR.red)]),
        DPAD, center("Play", "play", 60, 3), center("Keys", "keys", -5, 2, "KEYBOARD"),
        shoulder("L", "l", "left", 3, 10, -90), shoulder("R", "r", "right", 3, 11, -90)
    ],
    // hatari defaults: B fire, A turbo fire, X keyboard, Select joystick/mouse, Start settings
    "atarist": [
        ...twoButtons(["Fire", "fire", 0], ["Turbo", "turbo", 8]).map(b => b.id === "turbo" ? { ...b, "label": "TURBO FIRE" } : b),
        DPAD, center("Keys", "keys", 30, 9, "KEYBOARD"),
        center("Mouse", "mouse", -35, 2, "JOY / MOUSE"), center("Setup", "setup", 95, 3, "SETTINGS")
    ],
    "c64": commodore,
    "c128": commodore,
    "plus4": commodore,
    "vic20": commodore,
    // 81 has the same one-fire-button + Select-for-keyboard scheme
    "zx81": commodore,
    // atari800 computers: B fire, Y space, X return, L option, L3 on-screen keyboard
    "atari800": [
        ...twoButtons(["Fire", "fire", 0], ["Space", "space", 1]),
        DPAD, center("Select", "select", -35, 2), center("Option", "option", 30, 10), center("Start", "start", 95, 3),
        shoulder("Return", "return", "left", 3, 9, -90), { ...shoulder("Keys", "keys", "right", 3, 14, -90), "label": "KEYBOARD" }
    ],
    "pico8": [...twoButtons(["O", "o", 0], ["X", "x", 8]), DPAD, center("Pause", "pause", 30, 3)],
    // Same RetroPad buttons as controllayouts.js; fire under the thumb
    "doom": [
        ...diamond(["Next", "weapon", 9], ["Run", "run", 12], ["Use", "use", 0], ["Fire", "fire", 13])
            .map(b => ({ ...b, "label": { weapon: "NEXT WEAPON", run: "RUN", use: "USE / OK", fire: "FIRE" }[b.id] })),
        DPAD, { ...center("Map", "map", -5, 2), "label": "MAP" }, { ...center("Menu", "menu", 60, 3), "label": "MENU" },
        { ...shoulder("◀", "prev_weapon", "left", 3, 10, -90), "label": "PREVIOUS WEAPON (LB)" },
        { ...shoulder("180", "turn", "right", 3, 8, -90), "label": "180 TURN / BACK" }
    ],
    // Same RetroPad buttons as controllayouts.js
    "vectrex": [...diamond(["4", "b4", 1], ["1", "b1", 8], ["3", "b3", 9], ["2", "b2", 0]), DPAD],
    "odyssey2": [
        single("Action", "action", 0), DPAD, { ...center("Keys", "keys", -5, 2), "label": "KEYBOARD" },
        { ...center("Move", "move", 60, 1), "label": "MOVE KEYBOARD" }
    ],
    "channelf": [
        ...diamond(["Pull", "pull", 9], ["◀", "twist_left", 1], ["▶", "twist_right", 8], ["Push", "push", 0])
            .map(b => ({ ...b, "label": { pull: "PULL", twist_left: "TWIST LEFT", twist_right: "TWIST RIGHT", push: "PUSH" }[b.id] })),
        DPAD, { ...center("Swap", "swap", -5, 2), "label": "SWAP PLAYERS" }, { ...center("Console", "console", 60, 3), "label": "CONSOLE KEYS" }
    ],
    "pokemini": [
        ...twoButtons(["B", "b", 0], ["A", "a", 8]), DPAD, shoulder("C", "c", "right", 3, 11, -90),
        { ...shoulder("Shake", "shake", "left", 3, 10, -90), "label": "SHAKE" }, { ...center("Power", "power", 30, 2), "label": "POWER" }
    ],
    "supervision": [...twoButtons(["B", "b", 0], ["A", "a", 8]), DPAD, START, SELECT],
    "megaduck": [...twoButtons(["B", "b", 0], ["A", "a", 8]), DPAD, START, SELECT],
    "uzebox": [
        ...diamond(["X", "x", 9], ["Y", "y", 1], ["A", "a", 8], ["B", "b", 0]), DPAD, START, SELECT,
        shoulder("L", "l", "left", 3, 10, -90), shoulder("R", "r", "right", 3, 11, -90)
    ],
    "enterprise": [
        ...twoButtons(["Enter", "enter", 1], ["Fire", "fire", 9]).map(b => ({ ...b, "label": b.id.toUpperCase() })), DPAD,
        shoulder("0", "key0", "left", 3, 10, -90), shoulder("1", "key1", "right", 3, 11, -90),
        { ...center("Map", "map", 30, 14), "label": "BUTTON MAP" }
    ],
    "thomson": [
        single("Fire", "fire", 0), DPAD, { ...center("Keys", "keys", -5, 2), "label": "KEYBOARD" },
        { ...center("Start", "start", 60, 3), "label": "START PROGRAM" }
    ],
    "samcoupe": [
        ...twoButtons(["Fire 2", "fire2", 8], ["Fire", "fire", 0]).map(b => ({ ...b, "label": b.id === "fire" ? "FIRE" : "FIRE 2" })), DPAD,
        { ...shoulder("Keys", "keys", "left", 3, 10, -90), "label": "KEYBOARD" },
        { ...center("Disk", "disk", 30, 9), "label": "DISK MENU" }
    ],
    "pc98": [
        ...diamond(["Space", "space", 9], ["Ctrl", "ctrl", 1], ["X", "x", 8], ["Z", "z", 0])
            .map(b => ({ ...b, "label": b.id.toUpperCase() })), DPAD,
        { ...center("Esc", "esc", -5, 2), "label": "ESC" }, { ...center("Return", "return", 60, 3), "label": "RETURN" }
    ],
    "pc88": [
        ...diamond(["Shift", "shift", 9], ["Space", "space", 1], ["X", "x", 8], ["Z", "z", 0])
            .map(b => ({ ...b, "label": b.id.toUpperCase() })), DPAD,
        { ...center("I", "i", -5, 2), "label": "I" }, { ...center("Return", "return", 60, 3), "label": "RETURN" }
    ],
    "x68000": [...twoButtons(["A", "a", 8], ["B", "b", 0]), DPAD, START, SELECT],
    "msx": [...twoButtons(["1", "button_1", 8], ["2", "button_2", 0]), DPAD, START, SELECT],
    "x1": [...twoButtons(["1", "trigger_1", 8], ["2", "trigger_2", 0]), DPAD, START, SELECT],
    // DOSBox Pure: L3 opens its menu and on-screen keyboard, L/R switch its tabs
    "dos": [
        ...diamond(["X", "x", 9], ["Y", "y", 1], ["A", "a", 8], ["B", "b", 0]),
        DPAD, center("Select", "select", -35, 2), center("Menu", "menu", 30, 14, "MENU"), center("Start", "start", 95, 3),
        shoulder("L", "l", "left", 3, 10, -90), shoulder("R", "r", "right", 3, 11, -90)
    ],
    // FBNeo / MAME / CD-i: two rows of three, coin and start
    "arcade": [
        ...sixButtons([["B", "b", 0], ["A", "a", 8], ["R", "r", 11]], [["Y", "y", 1], ["X", "x", 9], ["L", "l", 10]]),
        DPAD, center("Coin", "coin", -5, 2, "INSERT COIN"), START
    ]
};
TOUCH_LAYOUTS.mame = TOUCH_LAYOUTS.arcade;

/** Copy of the touch pad for a control scheme (and core), or null (upstream's pad stays) */
export function touchLayoutFor(scheme, core) {
    if (typeof scheme !== "string") return null;
    const list = (core && TOUCH_LAYOUTS[scheme + ":" + core]) || TOUCH_LAYOUTS[scheme];
    return list ? JSON.parse(JSON.stringify(list)) : null;
}
