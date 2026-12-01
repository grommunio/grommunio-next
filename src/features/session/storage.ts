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

// Device key: the account the per-mailbox keys were written for
export const OWNER_KEY = "auth.account";

// Microsoft ids stay bare, what was kept before backends could be chosen is still found
export function accountStorageId(backend: BackendKind, accountId?: string): string | undefined {
  if (!accountId || backend === "microsoft" || accountId.startsWith(`${backend}:`)) return accountId;
  return `${backend}:${accountId}`;
}

// The account this tab claimed the keys for. Sessions are per tab, the keys are
// per device: a sign-in in another tab can take them away at any time.
let tabOwner: string | undefined;

// False once another account owns the per-mailbox keys: this tab then neither
// reads what the other one keeps there nor writes its own data into it
export function ownsUserStorage(store?: Storage): boolean {
  if (!tabOwner) return true;
  try {
    return (store || window.localStorage).getItem(OWNER_KEY) === tabOwner;
  } catch {
    return true;
  }
}

// Whether this tab may read or write the key right now
export const mayUseStorageKey = (key: string) => !isUserStorageKey(key) || ownsUserStorage();

// Device prefs like colorMode and lang stay. The keys of another account are
// not this one's to clear or to keep.
export function clearUserStorage(accountId?: string, store?: Storage) {
  try {
    const storage = store || window.localStorage;
    const owner = storage.getItem(OWNER_KEY);
    if (accountId && owner && owner !== accountId) return;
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
    storage.removeItem(OWNER_KEY);
    // Given up, the next sign-in claims them again
    if (owner === tabOwner) tabOwner = undefined;
    if (accountId && Object.keys(prefs).length) storage.setItem(stashKey(accountId), JSON.stringify(prefs));
  } catch {
    // Storage may be disabled or full
  }
}

function hasUserKeys(storage: Storage): boolean {
  for (let i = 0; i < storage.length; i++) {
    if (isUserStorageKey(storage.key(i) || "")) return true;
  }
  return false;
}

// Makes the per-mailbox keys those of this account. What another account left
// behind is cleared first, true then: values read earlier are not this account's.
// Keys without an owner are from before owners were recorded, only an account
// that could have written them then may inherit them.
export function claimUserStorage(accountId?: string, inherit = false, store?: Storage): boolean {
  if (!accountId) return false;
  try {
    const storage = store || window.localStorage;
    const owner = storage.getItem(OWNER_KEY);
    tabOwner = accountId;
    if (owner === accountId) return false;
    const foreign = owner ? true : !inherit && hasUserKeys(storage);
    if (foreign) clearUserStorage(owner || undefined, storage);
    storage.setItem(OWNER_KEY, accountId);
    return foreign && storage.getItem(OWNER_KEY) === accountId;
  } catch {
    return false;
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
