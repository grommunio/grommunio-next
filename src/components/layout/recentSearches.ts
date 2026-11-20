// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { readItem, writeItem } from "../../safeStorage";

// Per module, cleared at sign-out with the rest of the "search." keys
const STORAGE_KEY = "search.recent";
export const MAX_RECENT = 8;

type RecentSearches = Record<string, string[]>;

// Newest first, the same text only once
export function addRecent(list: string[], query: string): string[] {
  const text = query.trim();
  if (!text) return list;
  const lower = text.toLowerCase();
  return [text, ...list.filter(q => q.toLowerCase() !== lower)].slice(0, MAX_RECENT);
}

function readAll(): RecentSearches {
  try {
    const stored = JSON.parse(readItem(STORAGE_KEY) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

export function loadRecent(module: string): string[] {
  const list = readAll()[module];
  return Array.isArray(list) ? list.filter(q => typeof q === "string") : [];
}

export function saveRecent(module: string, list: string[]) {
  writeItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [module]: list }));
}
