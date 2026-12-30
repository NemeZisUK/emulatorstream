/**
 * EmulatorJS 4.2 exposed its menus and UI helpers on the emulator object; they live on EJS_Frontend now.
 * Hosts written for 4.2 (e.g. Retrom reads controlMenu, settings and changeSettingOption) still reach them there.
 */
export const LEGACY_FRONTEND_MEMBERS = [
    "adBlocked", "canvas", "changeDiskOption", "changeSettingOption", "cheatMenu", "checkGamepadInputs",
    "checkSupportedOpts", "closeDisksMenu", "closePopup", "closeSettingsMenu", "controlMenu", "controlPopup",
    "createBottomMenuBar", "createBottomMenuBarListeners", "createCheatsMenu", "createContextMenu",
    "createControlSettingMenu", "createLink", "createPopup", "createStartButton", "createSubPopup", "createText",
    "currentPopup", "diskParent", "disks", "disksMenu", "disksMenuOpen", "displayMessage", "elements", "game",
    "gamepadLabels", "gamepadSelection", "getElementSize", "handleDisksResize", "handleResize",
    "handleSettingsResize", "isChild", "isPopupOpen", "localization", "menu", "missingLang", "msgElem", "msgTimeout",
    "openCacheMenu", "selectFile", "setColor", "setElements", "setVirtualGamepad", "settingParent", "settings",
    "settingsMenu", "settingsMenuOpen", "setupAds", "setupDisksMenu", "setupSettingsMenu", "startButtonClicked",
    "textElem", "toggleVirtualGamepad", "toggleVirtualGamepadLeftHanded", "updateCheatUI", "updateGamepadLabels",
    "virtualGamepad"
];

/**
 * Adds a getter on target for each name it doesn't have, reading from getSource() (methods come back bound).
 * Assigning the name on target gives target its own plain property.
 */
export function forwardLegacyMembers(target, getSource, names = LEGACY_FRONTEND_MEMBERS) {
    const added = [];
    for (const name of names) {
        if (name in target) continue;
        Object.defineProperty(target, name, {
            configurable: true,
            enumerable: false,
            get() {
                const source = getSource();
                if (!source) return undefined;
                const value = source[name];
                return typeof value === "function" ? value.bind(source) : value;
            },
            set(value) {
                Object.defineProperty(target, name, { configurable: true, enumerable: true, writable: true, value });
            }
        });
        added.push(name);
    }
    return added;
}
