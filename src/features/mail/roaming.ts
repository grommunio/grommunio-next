// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { FavoritePerson, MailPrefs, MailState, PinnedMessage } from "./types";
import { validTemplates } from "./prefs";

// Settings kept in the mailbox so every browser of the user shows the same
export type RoamingSettings = {
  // When they were last changed, the newer side wins
  updated: number;
  prefs: Partial<MailPrefs>;
  favoriteFolders: string[];
  favoritePeople: FavoritePerson[];
  favoriteCategories: string[];
  pinned: PinnedMessage[];
};

// Pane sizes depend on the screen, notifications on a permission of the browser
const LOCAL_PREFS: Array<keyof MailPrefs> = ["listWidth", "listHeight", "folderPaneWidth", "folderPaneVisible", "focusedTab", "desktopNotifications", "reminderNotifications"];

export function roamingPrefs(prefs: Partial<MailPrefs>): Partial<MailPrefs> {
  return Object.fromEntries(Object.entries(prefs).filter(([key]) => !LOCAL_PREFS.includes(key as keyof MailPrefs)));
}

type Roamed = Pick<MailState, "prefs" | "favoriteFolders" | "favoritePeople" | "favoriteCategories" | "pinned" | "pinFolders">;

export function roamingSnapshot(mail: Roamed): Omit<RoamingSettings, "updated"> {
  return {
    prefs: roamingPrefs(mail.prefs),
    favoriteFolders: mail.favoriteFolders,
    favoritePeople: mail.favoritePeople,
    favoriteCategories: mail.favoriteCategories,
    pinned: mail.pinned.map(id => mail.pinFolders[id] ? { id, folderId: mail.pinFolders[id] } : { id }),
  };
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];

// Whatever is stored may come from another version, take only what is understood
export function parseRoaming(raw: string | null | undefined, defaults: MailPrefs): RoamingSettings | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || typeof data.updated !== "number") return null;
    const stored = data.prefs && typeof data.prefs === "object" ? data.prefs as Record<string, unknown> : {};
    const known = defaults as Record<string, unknown>;
    const prefs = Object.fromEntries(Object.entries(stored).filter(([key, value]) => key in known && typeof value === typeof known[key]));
    if ("templates" in prefs) prefs.templates = validTemplates(prefs.templates);
    return {
      updated: data.updated,
      prefs: roamingPrefs(prefs as Partial<MailPrefs>),
      favoriteFolders: strings(data.favoriteFolders),
      favoritePeople: (Array.isArray(data.favoritePeople) ? data.favoritePeople : [])
        .filter((p: FavoritePerson) => p && typeof p.address === "string" && p.address)
        .map((p: FavoritePerson) => ({ name: typeof p.name === "string" ? p.name : p.address, address: p.address })),
      favoriteCategories: strings(data.favoriteCategories),
      pinned: (Array.isArray(data.pinned) ? data.pinned : [])
        .filter((p: PinnedMessage) => p && typeof p.id === "string")
        .map((p: PinnedMessage) => typeof p.folderId === "string" ? { id: p.id, folderId: p.folderId } : { id: p.id }),
    };
  } catch {
    return null;
  }
}
