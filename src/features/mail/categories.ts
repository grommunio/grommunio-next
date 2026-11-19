// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { getContrastRatio, lighten } from "@mui/material/styles";
import type { Message, OutlookCategory } from "microsoft-graph";
import { DARK_PAPER } from "../../theme";

// Outlook's 25 preset colors, keyed by Graph preset name
// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Red")
// t("Orange")
// t("Brown")
// t("Yellow")
// t("Green")
// t("Teal")
// t("Olive")
// t("Blue")
// t("Purple")
// t("Cranberry")
// t("Steel")
// t("Dark steel")
// t("Gray")
// t("Dark gray")
// t("Black")
// t("Dark red")
// t("Dark orange")
// t("Dark brown")
// t("Dark yellow")
// t("Dark green")
// t("Dark teal")
// t("Dark olive")
// t("Dark blue")
// t("Dark purple")
// t("Dark cranberry")
export const CATEGORY_PRESETS: Array<{ preset: string; label: string; color: string }> = [
  { preset: "preset0", label: "Red", color: "#d13438" },
  { preset: "preset1", label: "Orange", color: "#ff8c00" },
  { preset: "preset2", label: "Brown", color: "#986f0b" },
  { preset: "preset3", label: "Yellow", color: "#e3c800" },
  { preset: "preset4", label: "Green", color: "#498205" },
  { preset: "preset5", label: "Teal", color: "#008272" },
  { preset: "preset6", label: "Olive", color: "#8a8d2a" },
  { preset: "preset7", label: "Blue", color: "#0078d4" },
  { preset: "preset8", label: "Purple", color: "#8764b8" },
  { preset: "preset9", label: "Cranberry", color: "#c239b3" },
  { preset: "preset10", label: "Steel", color: "#69797e" },
  { preset: "preset11", label: "Dark steel", color: "#4a5459" },
  { preset: "preset12", label: "Gray", color: "#8a8886" },
  { preset: "preset13", label: "Dark gray", color: "#605e5c" },
  { preset: "preset14", label: "Black", color: "#1f1f1f" },
  { preset: "preset15", label: "Dark red", color: "#a4262c" },
  { preset: "preset16", label: "Dark orange", color: "#ca5010" },
  { preset: "preset17", label: "Dark brown", color: "#7a4a1f" },
  { preset: "preset18", label: "Dark yellow", color: "#c19c00" },
  { preset: "preset19", label: "Dark green", color: "#0b6a0b" },
  { preset: "preset20", label: "Dark teal", color: "#005b70" },
  { preset: "preset21", label: "Dark olive", color: "#5c6300" },
  { preset: "preset22", label: "Dark blue", color: "#004e8c" },
  { preset: "preset23", label: "Dark purple", color: "#5c2e91" },
  { preset: "preset24", label: "Dark cranberry", color: "#8e0e4e" },
];

const PRESET_MAP = new Map(CATEGORY_PRESETS.map(p => [p.preset, p.color]));

const MIN_CONTRAST = 3;

// Black, the dark grays and other dark presets vanish on a dark surface
function visibleOnDark(color: string): string {
  let result = color;
  for (let step = 1; step <= 9 && getContrastRatio(result, DARK_PAPER) < MIN_CONTRAST; step++) result = lighten(color, step / 10);
  return result;
}

const DARK_PRESET_MAP = new Map(CATEGORY_PRESETS.map(p => [p.preset, visibleOnDark(p.color)]));

let darkMode = false;

// Set by the theme provider, so the many dots and labels need not know the theme
export function setCategoryColorMode(dark: boolean) {
  darkMode = dark;
}

export function presetColor(preset?: string | null): string {
  return (preset && (darkMode ? DARK_PRESET_MAP : PRESET_MAP).get(preset)) || "#8a8886";
}

export function categoryColor(name: string, categories: OutlookCategory[]): string {
  const category = categories.find(c => c.displayName === name);
  return presetColor(category?.color || undefined);
}

// For colors shown as they are, like the palette to pick from
export const needsOutline = (color: string, background: string) => getContrastRatio(color, background) < MIN_CONTRAST;

type CategoryGroup = { ids: string[]; categories: string[] };

// Messages that end up with the same categories share an update, unchanged ones are left out
export function groupByCategories(messages: Message[], name: string, remove: boolean): CategoryGroup[] {
  const groups = new Map<string, CategoryGroup>();
  messages.forEach(m => {
    const current = m.categories || [];
    if (current.includes(name) !== remove) return;
    const categories = remove ? current.filter(c => c !== name) : [...current, name];
    const key = JSON.stringify(categories);
    const group = groups.get(key) || { ids: [], categories };
    group.ids.push(m.id!);
    groups.set(key, group);
  });
  return Array.from(groups.values());
}
