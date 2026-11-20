// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

// The browser storage can be blocked or full, the app then runs without remembering
export function readItem(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

export function writeItem(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* not kept */ }
}

export function removeItem(key: string) {
  try { window.localStorage.removeItem(key); } catch { /* not kept */ }
}
