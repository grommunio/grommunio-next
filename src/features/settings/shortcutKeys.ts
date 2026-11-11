// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

// Key names as printed on the keyboard, picked up by scripts/extractTranslations.py:
// t("Ctrl")
// t("Shift")
// t("Alt")
// t("Enter")
// t("Del")
// t("Esc")
const KEY_NAMES = /\b(Ctrl|Shift|Alt|Enter|Del|Esc)\b/g;

// The shortcuts accept Cmd wherever they accept Ctrl
const MAC_KEYS: Record<string, string> = { Ctrl: "⌘", Alt: "⌥", Shift: "⇧" };

export const isMacPlatform = (platform: string = navigator.platform || ""): boolean => /^(Mac|iPhone|iPad|iPod)/.test(platform);

export function keyLabel(keys: string, t: (key: string) => string, mac = isMacPlatform()): string {
  return keys.replace(KEY_NAMES, name => (mac && MAC_KEYS[name]) || t(name));
}
