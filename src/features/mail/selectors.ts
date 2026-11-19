// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createSelector } from "@reduxjs/toolkit";
import type { Message } from "microsoft-graph";
import type { RootState } from "../../store";
import type { ExtendedMailFolder, WellKnownFolderName } from "../../types/messages";
import { findFolder, findWellKnownFolder } from "./mailSlice";
import { ConversationGroup, conversationMessages, groupConversations } from "./conversations";
import { roamingSnapshot } from "./roaming";

export const selectMail = (state: RootState) => state.mail;
export const selectFolders = (state: RootState) => state.mail.folders;
export const selectPrefs = (state: RootState) => state.mail.prefs;
export const selectCompose = (state: RootState) => state.mail.compose;
export const selectSelection = (state: RootState) => state.mail.selection;
export const selectCategories = (state: RootState) => state.mail.categories;
export const selectPinned = (state: RootState) => state.mail.pinned;

export const selectFolderById = (id: string | undefined) => (state: RootState): ExtendedMailFolder | undefined =>
  findFolder(state.mail.folders, id);

export const selectWellKnownFolder = (name: WellKnownFolderName) => (state: RootState) =>
  findWellKnownFolder(state.mail.folders, name);

export const selectInboxUnread = (state: RootState) =>
  findWellKnownFolder(state.mail.folders, "inbox")?.unreadItemCount || 0;

export const selectList = (key: string) => (state: RootState) => state.mail.lists[key];

export const selectMessage = (id: string | undefined) => (state: RootState): Message | undefined =>
  id ? state.mail.messages[id] : undefined;

// Pinned first
export const makeSelectListMessages = (key: string) => createSelector(
  [(state: RootState) => state.mail.lists[key], (state: RootState) => state.mail.messages, selectPinned],
  (list, messages, pinned): Message[] => {
    if (!list) return [];
    const items = list.ids.map(id => messages[id]).filter(Boolean);
    if (pinned.length === 0) return items;
    const pinnedSet = new Set(pinned);
    const loaded = new Set(list.ids);
    // Pinned messages beyond the loaded pages were fetched separately
    const extra = (list.pinnedIds || []).filter(id => pinnedSet.has(id) && !loaded.has(id)).map(id => messages[id]).filter(Boolean);
    const top = [...items.filter(m => pinnedSet.has(m.id!)), ...extra];
    if (top.length === 0) return items;
    return [...top, ...items.filter(m => !pinnedSet.has(m.id!))];
  },
);

export const makeSelectConversationGroups = (key: string) => createSelector(
  [makeSelectListMessages(key), (state: RootState) => state.mail.lists[key]?.sort, selectPinned],
  (messages, sort, pinned): ConversationGroup[] => groupConversations(messages, { sort, pinned }),
);

// Skips Deleted Items and Junk unless opened from there
export const makeSelectConversationMessages = (conversationId: string | undefined, currentFolderId: string | undefined) => createSelector(
  [(state: RootState) => state.mail.messages, selectFolders],
  (messages, folders): Message[] => {
    if (!conversationId) return [];
    const excluded = new Set((["deleteditems", "junkemail"] as WellKnownFolderName[])
      .map(name => findWellKnownFolder(folders, name)?.id)
      .filter((id): id is string => Boolean(id) && id !== currentFolderId));
    return conversationMessages(messages, conversationId, excluded);
  },
);

// Changes exactly when something that roams does
export const selectRoamingJson = createSelector(
  [
    (state: RootState) => state.mail.prefs, (state: RootState) => state.mail.favoriteFolders, (state: RootState) => state.mail.favoritePeople,
    (state: RootState) => state.mail.favoriteCategories, selectPinned, (state: RootState) => state.mail.pinFolders,
  ],
  (prefs, favoriteFolders, favoritePeople, favoriteCategories, pinned, pinFolders) =>
    JSON.stringify(roamingSnapshot({ prefs, favoriteFolders, favoritePeople, favoriteCategories, pinned, pinFolders })),
);

export type FlatFolder = ExtendedMailFolder & { depth: number; ancestors: ExtendedMailFolder[] };

export const selectFlatFolders = createSelector([selectFolders], folders => {
  const result: FlatFolder[] = [];
  const walk = (list: ExtendedMailFolder[], ancestors: ExtendedMailFolder[]) => list.forEach(f => {
    result.push({ ...f, depth: ancestors.length, ancestors });
    if (f.childFolders?.length) walk(f.childFolders, [...ancestors, f]);
  });
  walk(folders, []);
  return result;
});

// New mail that is still there and unread
export const selectRecentArrivals = createSelector(
  [(state: RootState) => state.mail.recentArrivals, (state: RootState) => state.mail.messages],
  (ids, messages) => ids.map(id => messages[id]).filter((m): m is Message => Boolean(m) && !m.isRead),
);
