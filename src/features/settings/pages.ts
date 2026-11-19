// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

export const SETTINGS_PAGES = [
  "appearance", "language", "notifications", "categories", "shortcuts", "account",
  "mail-layout", "mail-compose", "mail-rules", "mail-blocked", "mail-forwarding", "mail-focused", "mail-autoreplies", "calendar",
] as const;

export type SettingsPage = typeof SETTINGS_PAGES[number];

const DEFAULT_PAGE: SettingsPage = "appearance";
// e.g. /mail/inbox?settings=mail-rules
const PARAM = "settings";
const LAST_KEY = "settings.lastPage";

export const isSettingsPage = (value: unknown): value is SettingsPage => (SETTINGS_PAGES as readonly unknown[]).includes(value);

// null when the URL doesn't ask for the settings, the first page for an unknown one
export function settingsPageOf(search: string): SettingsPage | null {
  const value = new URLSearchParams(search).get(PARAM);
  if (value === null) return null;
  return isSettingsPage(value) ? value : DEFAULT_PAGE;
}

export function withSettingsPage(search: string, page: SettingsPage | null): string {
  const params = new URLSearchParams(search);
  if (page) params.set(PARAM, page);
  else params.delete(PARAM);
  const result = params.toString();
  return result ? "?" + result : "";
}

// Per tab, so the settings reopen where they were left
export function lastSettingsPage(): SettingsPage {
  try {
    const stored = window.sessionStorage.getItem(LAST_KEY);
    return isSettingsPage(stored) ? stored : DEFAULT_PAGE;
  } catch { return DEFAULT_PAGE; }
}

export function rememberSettingsPage(page: SettingsPage) {
  try { window.sessionStorage.setItem(LAST_KEY, page); } catch { /* storage disabled */ }
}

// Every word of the query must occur in one of the texts
export function matchesSettingsSearch(query: string, texts: string[]): boolean {
  const haystack = texts.join("\n").toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every(word => haystack.includes(word));
}
