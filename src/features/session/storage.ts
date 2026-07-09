// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { BackendKind } from "../../config";

const USER_PREFIXES = ["mail.", "calendar.", "tasks.", "notes.", "search."];
const USER_KEYS = ["pinnedMsgs"];

export const isUserStorageKey = (key: string) => USER_KEYS.includes(key) || USER_PREFIXES.some(p => key.startsWith(p));

// Settings such as the signature, they come back when the same account signs in again
const SIGNATURES_KEY = "mail.signatures";
const PREFS_KEYS = ["mail.prefs", "calendar.prefs", SIGNATURES_KEY];
const stashKey = (accountId: string) => `prefs.${accountId}`;

// Microsoft ids stay bare, what was kept before backends could be chosen is still found
export function accountStorageId(backend: BackendKind, accountId?: string): string | undefined {
  if (!accountId || backend === "microsoft" || accountId.startsWith(`${backend}:`)) return accountId;
  return `${backend}:${accountId}`;
}

// Device prefs like colorMode and lang stay
export function clearUserStorage(accountId?: string, store?: Storage) {
  try {
    const storage = store || window.localStorage;
    const keys: string[] = [];
    const prefs: Record<string, string> = {};
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !isUserStorageKey(key)) continue;
      keys.push(key);
      const value = PREFS_KEYS.includes(key) ? storage.getItem(key) : null;
      if (value) prefs[key] = value;
    }
    keys.forEach(key => storage.removeItem(key));
    if (accountId && Object.keys(prefs).length) storage.setItem(stashKey(accountId), JSON.stringify(prefs));
  } catch {
    // Storage may be disabled or full
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Hands back what clearUserStorage kept for this account, once
export function takeUserPrefs(accountId?: string, store?: Storage): { mail?: Record<string, unknown>; calendar?: Record<string, unknown> } {
  if (!accountId) return {};
  try {
    const storage = store || window.localStorage;
    const raw = storage.getItem(stashKey(accountId));
    if (!raw) return {};
    storage.removeItem(stashKey(accountId));
    const stash = JSON.parse(raw);
    const read = (key: string) => {
      const prefs = isRecord(stash) && typeof stash[key] === "string" ? JSON.parse(stash[key] as string) : undefined;
      return isRecord(prefs) ? prefs : undefined;
    };
    // Not part of the store, the settings page reads them from the storage
    if (isRecord(stash) && typeof stash[SIGNATURES_KEY] === "string") storage.setItem(SIGNATURES_KEY, stash[SIGNATURES_KEY] as string);
    return { mail: read("mail.prefs"), calendar: read("calendar.prefs") };
  } catch {
    return {};
  }
}
