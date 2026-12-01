// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { FavoritePerson, MailPrefs, MailSort, MailTemplate, PinnedMessage } from "./types";
import { readItem, writeItem } from "../../safeStorage";
import { BACKEND_KEY } from "../../auth/session";

const PREFS_KEY = "mail.prefs";
const PINNED_KEY = "pinnedMsgs";
const EXPANDED_KEY = "mail.expandedFolders";
const FAVORITES_KEY = "mail.favoriteFolders";
const SORTS_KEY = "mail.folderSorts";
const FAVORITE_PEOPLE_KEY = "mail.favoritePeople";
const FAVORITE_CATEGORIES_KEY = "mail.favoriteCategories";
const ROAMING_STAMP_KEY = "mail.roamingStamp";

export const DEFAULT_MAIL_PREFS: MailPrefs = {
  readingPane: "right",
  density: "comfortable",
  markAsRead: "afterDelay",
  markAsReadDelay: 2,
  focusedInbox: true,
  focusedTab: "focused",
  showPreview: true,
  showAvatars: true,
  signature: "",
  signatureOnNew: true,
  signatureOnReply: false,
  confirmDelete: false,
  desktopNotifications: false,
  reminderNotifications: false,
  blockRemoteImages: false,
  listWidth: 380,
  listHeight: 320,
  folderPaneWidth: 248,
  folderPaneVisible: true,
  conversationView: true,
  conversationOrder: "newestFirst",
  undoSendDelay: 0,
  templates: [],
};

export const FOLDER_PANE_WIDTH = { min: 180, max: 480 };
export const LIST_WIDTH = { min: 280, max: 900 };
export const LIST_HEIGHT = { min: 160, max: 900 };
// What the reading pane keeps next to or below the list
export const READING_PANE_MIN = { width: 420, height: 200 };
// Below this window width the folder pane opens as a drawer
export const FOLDER_PANE_BREAKPOINT = 1100;
export const UNDO_SEND_DELAYS = [0, 5, 10];
// Arrivals the top bar still lists
export const MAX_RECENT_ARRIVALS = 20;
// They travel with the roamed settings, which have to stay small
export const MAX_TEMPLATES = 20;
export const MAX_TEMPLATE_SIZE = 20000;

export const clampWidth = (width: number, limits: { min: number; max: number }) =>
  Math.round(Math.min(limits.max, Math.max(limits.min, Number.isFinite(width) ? width : limits.min)));

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = readItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

const write = (key: string, value: unknown) => writeItem(key, JSON.stringify(value));

function readArray(key: string): string[] {
  try {
    const raw = readItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(x => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Stored settings may come from another version or another browser
export function validTemplates(value: unknown): MailTemplate[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is MailTemplate => Boolean(entry) && typeof entry.id === "string" && typeof entry.title === "string" &&
      typeof entry.html === "string" && entry.html.length <= MAX_TEMPLATE_SIZE)
    .map(({ id, title, html }) => ({ id, title, html }))
    .slice(0, MAX_TEMPLATES);
}

// The backend of the last sign-in, the choice of this tab first. Read before
// the session exists.
function lastBackend(): string | null {
  try {
    return window.sessionStorage.getItem(BACKEND_KEY) ?? readItem(BACKEND_KEY);
  } catch {
    return readItem(BACKEND_KEY);
  }
}

export function loadPrefs(): MailPrefs {
  const stored = readJson<Partial<MailPrefs>>(PREFS_KEY, {});
  // A grommunio server sorts no incoming mail, Other would stay empty there.
  // The tabs are for those who switch them on and move mail by hand.
  const focusedInbox = stored.focusedInbox ?? lastBackend() !== "grommunio";
  const prefs = { ...DEFAULT_MAIL_PREFS, focusedInbox, ...stored };
  // Reminders used to follow the switch for new mail
  return { ...prefs, reminderNotifications: stored.reminderNotifications ?? prefs.desktopNotifications, templates: validTemplates(prefs.templates) };
}
export const savePrefs = (prefs: MailPrefs) => write(PREFS_KEY, prefs);

// Older versions stored plain ids
export function loadPinned(): PinnedMessage[] {
  try {
    const parsed = JSON.parse(readItem(PINNED_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(entry => typeof entry === "string" ? { id: entry } : entry)
      .filter((entry): entry is PinnedMessage => Boolean(entry) && typeof entry.id === "string")
      .map(({ id, folderId }) => typeof folderId === "string" ? { id, folderId } : { id });
  } catch {
    return [];
  }
}
export const savePinned = (pins: PinnedMessage[]) => write(PINNED_KEY, pins);
export const loadExpanded = () => readArray(EXPANDED_KEY);
export const saveExpanded = (ids: string[]) => write(EXPANDED_KEY, ids);
export const loadFavorites = () => readArray(FAVORITES_KEY);
export const saveFavorites = (ids: string[]) => write(FAVORITES_KEY, ids);
export const loadFavoriteCategories = () => readArray(FAVORITE_CATEGORIES_KEY);
export const saveFavoriteCategories = (names: string[]) => write(FAVORITE_CATEGORIES_KEY, names);

export function loadFavoritePeople(): FavoritePerson[] {
  try {
    const parsed = JSON.parse(readItem(FAVORITE_PEOPLE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is FavoritePerson => Boolean(entry) && typeof entry.address === "string" && Boolean(entry.address))
      .map(({ name, address }) => ({ name: typeof name === "string" ? name : address, address }));
  } catch {
    return [];
  }
}
export const saveFavoritePeople = (people: FavoritePerson[]) => write(FAVORITE_PEOPLE_KEY, people);

// When the settings that roam were last changed here or taken from the mailbox
export const loadRoamingStamp = (): number => Number(readItem(ROAMING_STAMP_KEY)) || 0;
export const saveRoamingStamp = (stamp: number) => writeItem(ROAMING_STAMP_KEY, String(stamp));

const SORT_FIELDS = ["receivedDateTime", "from", "subject", "importance", "hasAttachments"];

export function loadFolderSorts(): Record<string, MailSort> {
  try {
    const parsed = JSON.parse(readItem(SORTS_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const valid = Object.entries(parsed as Record<string, MailSort>)
      .filter(([, sort]) => sort && SORT_FIELDS.includes(sort.field) && (sort.direction === "asc" || sort.direction === "desc"))
      .map(([id, sort]) => [id, { field: sort.field, direction: sort.direction }]);
    return Object.fromEntries(valid);
  } catch {
    return {};
  }
}
export const saveFolderSorts = (sorts: Record<string, MailSort>) => write(SORTS_KEY, sorts);
