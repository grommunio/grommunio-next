// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { mayUseStorageKey } from "./features/session/storage";

// The browser storage can be blocked or full, the app then runs without remembering.
// The same goes for per-mailbox keys once another tab signed in to another account.
export function readItem(key: string): string | null {
  if (!mayUseStorageKey(key)) return null;
  try { return window.localStorage.getItem(key); } catch { return null; }
}

export function writeItem(key: string, value: string) {
  if (!mayUseStorageKey(key)) return;
  try { window.localStorage.setItem(key, value); } catch { /* not kept */ }
}

export function removeItem(key: string) {
  if (!mayUseStorageKey(key)) return;
  try { window.localStorage.removeItem(key); } catch { /* not kept */ }
}
