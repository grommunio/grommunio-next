// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { ContactSort, NameOrder } from "./contactUtils";

const PREFS_KEY = "contacts.prefs";

export type ContactPrefs = {
  sort: ContactSort;
  nameOrder: NameOrder;
  listWidth: number;
  // undefined follows the window width
  folderPaneVisible?: boolean;
};

export const DEFAULT_CONTACT_PREFS: ContactPrefs = { sort: "firstName", nameOrder: "firstLast", listWidth: 340 };

export const LIST_WIDTH = { min: 260, max: 560 };

export const clampListWidth = (width: number) => Math.round(Math.max(LIST_WIDTH.min, Math.min(LIST_WIDTH.max, width)));

export function loadContactPrefs(): ContactPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    const prefs = { ...DEFAULT_CONTACT_PREFS, ...(raw ? JSON.parse(raw) : {}) };
    return { ...prefs, listWidth: clampListWidth(Number(prefs.listWidth) || DEFAULT_CONTACT_PREFS.listWidth) };
  } catch {
    return DEFAULT_CONTACT_PREFS;
  }
}

export function saveContactPrefs(prefs: ContactPrefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // storage full or disabled
  }
}
