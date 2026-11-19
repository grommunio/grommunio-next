// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { CalendarPrefs } from "./types";

// Settings kept in the mailbox so every browser of the user shows the same
export type CalendarRoaming = {
  // When they were last changed, the newer side wins
  updated: number;
  prefs: Partial<CalendarPrefs>;
};

// Whether the sidebar fits depends on the screen, the working hours come with the mailbox settings
const LOCAL_PREFS: Array<keyof CalendarPrefs> = ["sidebarVisible", "workDays", "workDayStart", "workDayEnd"];

export function roamingPrefs(prefs: Partial<CalendarPrefs>): Partial<CalendarPrefs> {
  return Object.fromEntries(Object.entries(prefs).filter(([key]) => !LOCAL_PREFS.includes(key as keyof CalendarPrefs)));
}

// Whatever is stored may come from another version, take only what is understood
export function parseRoaming(raw: string | null | undefined, defaults: CalendarPrefs): CalendarRoaming | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || typeof data.updated !== "number") return null;
    const stored = data.prefs && typeof data.prefs === "object" ? data.prefs as Record<string, unknown> : {};
    const known = defaults as Record<string, unknown>;
    const prefs = Object.fromEntries(Object.entries(stored).filter(([key, value]) => key in known && typeof value === typeof known[key]));
    return { updated: data.updated, prefs: roamingPrefs(prefs as Partial<CalendarPrefs>) };
  } catch {
    return null;
  }
}
