/**
 * On-screen touch pads for systems upstream has no pad for: the console's button names, a D-pad and the face
 * buttons where they sit on the real controller. Same item format as EJS_VirtualGamepadSettings.
 */

const DPAD = { "type": "dpad", "id": "dpad", "location": "left", "left": "50%", "top": "50%", "joystickInput": false, "inputValues": [4, 5, 6, 7] };
const START = { "type": "button", "text": "Start", "id": "start", "location": "center", "left": 60, "fontSize": 15, "block": true, "input_value": 3 };
const SELECT = { "type": "button", "text": "Select", "id": "select", "location": "center", "left": -5, "fontSize": 15, "block": true, "input_value": 2 };

// Four face buttons in a diamond: top, left, right, bottom
const diamond = (top, left, right, bottom) => [
    { "type": "button", "text": top[0], "id": top[1], "location": "right", "left": 40, "bold": true, "input_value": top[2] },
    { "type": "button", "text": left[0], "id": left[1], "location": "right", "top": 40, "bold": true, "input_value": left[2] },
    { "type": "button", "text": right[0], "id": right[1], "location": "right", "left": 81, "top": 40, "bold": true, "input_value": right[2] },
    { "type": "button", "text": bottom[0], "id": bottom[1], "location": "right", "left": 40, "top": 80, "bold": true, "input_value": bottom[2] }
];

// PlayStation face buttons on the RetroPad: ✕ = B, ○ = A, □ = Y, △ = X (same labels as controllayouts.js)
const psFace = diamond(["△", "triangle", 9], ["□", "square", 1], ["○", "circle", 8], ["ｘ", "cross", 0]);

const shoulder = (text, id, side, offset, input) => ({ "type": "button", "text": text, "id": id, "location": side, [side]: offset, "top": -100, "bold": true, "block": true, "input_value": input });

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
    ]
};

/** Copy of the touch pad for a control scheme, or null (upstream's pad stays) */
export function touchLayoutFor(scheme) {
    const list = typeof scheme === "string" ? TOUCH_LAYOUTS[scheme] : null;
    return list ? JSON.parse(JSON.stringify(list)) : null;
}
