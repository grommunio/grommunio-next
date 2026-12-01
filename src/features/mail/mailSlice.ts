// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSlice, PayloadAction, ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import type { Attachment, Message, OutlookCategory, Recipient } from "microsoft-graph";
import type { RootState } from "../../store";
import { ExtendedMailFolder, MessageSensitivity, WELL_KNOWN_FOLDERS, WellKnownFolderName } from "../../types/messages";
import * as foldersApi from "../../api/folders";
import * as messagesApi from "../../api/messages";
import { ApiError, isUnsupported, ReadOptions } from "../../api/graph";
import { createMessageRule } from "../../api/rules";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import {
  ComposeDraft, ComposeMode, ComposeState, ComposeUpload, DeleteRequest, Inference, MailFilter, MailPrefs, MailSort, MailSortField, MailState,
  FavoritePerson, MessageList, OpenDraft, SweepMode,
} from "./types";
import { sweepTargets, textToHtml } from "./utils";
import { htmlToPlainText, messageSensitivity, sensitivityProperty } from "./utils-compose";
import {
  DEFAULT_MAIL_PREFS, MAX_RECENT_ARRIVALS, loadExpanded, loadFavoriteCategories, loadFavoritePeople, loadFavorites, loadFolderSorts, loadPinned, loadPrefs,
  loadRoamingStamp, saveExpanded, saveFavoriteCategories, saveFavoritePeople, saveFavorites, saveFolderSorts, savePinned, savePrefs, saveRoamingStamp,
} from "./prefs";
import { parseRoaming, roamingDocument, RoamingSettings, roamingSnapshot } from "./roaming";
import { loadSignatures, signatureFor } from "../settings/signatures";

export const DEFAULT_SORT: MailSort = { field: "receivedDateTime", direction: "desc" };

export const listKey = (folderId: string | undefined, search?: string) =>
  search ? `search:${folderId || "all"}:${search}` : `folder:${folderId}`;

function emptyList(key: string, folderId: string | undefined, search: string | undefined, filter: MailFilter, sort: MailSort): MessageList {
  return { key, folderId, search, filter, sort, ids: [], loading: false, loadingMore: false, loaded: false };
}

const ID_LOG_LIMIT = 500;
function logIds(log: string[], ids: string[]) {
  log.push(...ids);
  if (log.length > ID_LOG_LIMIT) log.splice(0, log.length - ID_LOG_LIMIT);
}

const SKIP = /([?&](?:\$|%24)skip=)(\d+)/i;

const skipOf = (link?: string) => Number(link?.match(SKIP)?.[2] || 0);

// Graph pages by offset, so removals/additions in the loaded window shift the next page
export function shiftNextLink(link: string | undefined, delta: number): string | undefined {
  if (!link || !delta) return link;
  return link.replace(SKIP, (_m, prefix: string, n: string) => prefix + Math.max(0, Number(n) + delta));
}

export function isInsideFolder(folders: ExtendedMailFolder[], folder: ExtendedMailFolder | undefined, ancestorId: string | null | undefined): boolean {
  let parentId = folder?.parentFolderId;
  for (let depth = 0; parentId && ancestorId && depth < 50; depth++) {
    if (parentId === ancestorId) return true;
    parentId = findFolder(folders, parentId)?.parentFolderId;
  }
  return false;
}

// Custom folders follow the well-known ones
const folderOrder = (name: WellKnownFolderName) => name === "custom" ? WELL_KNOWN_FOLDERS.length : WELL_KNOWN_FOLDERS.indexOf(name);

function sortFolders(folders: ExtendedMailFolder[]): ExtendedMailFolder[] {
  const copy = folders.map(f => ({ ...f, childFolders: f.childFolders ? sortFolders(f.childFolders) : f.childFolders }));
  copy.sort((a, b) => {
    const orderA = folderOrder(a.wellKnownName);
    const orderB = folderOrder(b.wellKnownName);
    if (orderA !== orderB) return orderA - orderB;
    return (a.displayName || "").localeCompare(b.displayName || "", undefined, { sensitivity: "base" });
  });
  return copy;
}

export function findFolder(folders: ExtendedMailFolder[], id: string | undefined): ExtendedMailFolder | undefined {
  if (!id) return undefined;
  for (const folder of folders) {
    if (folder.id === id) return folder;
    const child = findFolder(folder.childFolders || [], id);
    if (child) return child;
  }
  return undefined;
}

export function findWellKnownFolder(folders: ExtendedMailFolder[], name: WellKnownFolderName): ExtendedMailFolder | undefined {
  return folders.find(f => f.wellKnownName === name);
}

function mapFolders(folders: ExtendedMailFolder[], fn: (f: ExtendedMailFolder) => ExtendedMailFolder): ExtendedMailFolder[] {
  return folders.map(f => fn({ ...f, childFolders: f.childFolders ? mapFolders(f.childFolders, fn) : f.childFolders }));
}

// The parent's count drives its expand arrow
function removeFolder(folders: ExtendedMailFolder[], id: string): ExtendedMailFolder[] {
  return folders
    .filter(f => f.id !== id)
    .map(f => {
      if (!f.childFolders) return f;
      const isParent = f.childFolders.some(c => c.id === id);
      return {
        ...f,
        childFolders: removeFolder(f.childFolders, id),
        childFolderCount: isParent ? Math.max(0, (f.childFolderCount || 0) - 1) : f.childFolderCount,
      };
    });
}

function subtreeIds(folder: ExtendedMailFolder | undefined): string[] {
  if (!folder?.id) return [];
  return [folder.id, ...(folder.childFolders || []).flatMap(subtreeIds)];
}

// Destination for moving a folder to the top level
export const ROOT_FOLDER = "msgfolderroot";

const CATEGORY_FILTER = "category:";

export const categoryFilter = (name: string): MailFilter => `${CATEGORY_FILTER}${name}`;

export const filterCategory = (filter: MailFilter) =>
  filter.startsWith(CATEGORY_FILTER) ? filter.slice(CATEGORY_FILTER.length) : undefined;

function userFilterToOData(filter: MailFilter): string | undefined {
  const category = filterCategory(filter);
  if (category !== undefined) return `categories/any(c:c eq '${category.replace(/'/g, "''")}')`;
  switch (filter) {
  case "unread": return "isRead eq false";
  case "flagged": return "flag/flagStatus eq 'flagged'";
  case "attachments": return "hasAttachments eq true";
  default: return undefined;
  }
}

// Local check for messages the sync brings. Search filters need the server.
export function matchesFilter(filter: MailFilter, message: Message): boolean {
  const category = filterCategory(filter);
  if (category !== undefined) return Boolean(message.categories?.includes(category));
  switch (filter) {
  case "all": return true;
  case "unread": return !message.isRead;
  case "flagged": return message.flag?.flagStatus === "flagged";
  case "attachments": return Boolean(message.hasAttachments);
  default: return false;
  }
}

export function isInDeletedItems(folders: ExtendedMailFolder[], folderId: string | null | undefined): boolean {
  const deletedItems = findWellKnownFolder(folders, "deleteditems")?.id;
  if (!deletedItems || !folderId) return false;
  return folderId === deletedItems || isInsideFolder(folders, findFolder(folders, folderId), deletedItems);
}

export function filterToOData(filter: MailFilter, inference?: Inference): string | undefined {
  const parts = [inference ? `inferenceClassification eq '${inference}'` : undefined, userFilterToOData(filter)].filter(Boolean);
  return parts.length ? parts.join(" and ") : undefined;
}

// Graph has no recipient filter, "To me" runs as a search and comes back newest first
export const isSearchFilter = (filter: MailFilter) => filter === "tome";

export const selectOwnAddress = (state: RootState) => state.session.me.mail || state.session.me.userPrincipalName || undefined;

// Graph only sorts filtered lists by date
export const canSortBy = (list: Pick<MessageList, "filter" | "inference">, field: MailSortField) =>
  field === "receivedDateTime" || (list.filter === "all" && !list.inference);

export function effectiveSort(list: Pick<MessageList, "filter" | "inference" | "sort">): MailSort {
  if (isSearchFilter(list.filter)) return DEFAULT_SORT;
  return canSortBy(list, list.sort.field) ? list.sort : DEFAULT_SORT;
}

export function sortToOData(sort: MailSort): string {
  switch (sort.field) {
  case "from": return `from/emailAddress/name ${sort.direction}`;
  case "subject": return `subject ${sort.direction}`;
  case "importance": return `importance ${sort.direction}`;
  case "hasAttachments": return `hasAttachments ${sort.direction}`;
  default: return `receivedDateTime ${sort.direction}`;
  }
}

// Graph wants every $orderby property in $filter too, so filtered lists sort by date
// with a receivedDateTime anchor. The list stores that sort so the UI shows it.
export function buildListParams(list: Pick<MessageList, "filter" | "inference" | "sort" | "search">, ownAddress?: string) {
  if (list.search) {
    return { search: list.search, filter: undefined, orderby: undefined };
  }
  // $search takes neither $filter nor $orderby, so the Focused tab does not apply here
  if (isSearchFilter(list.filter) && ownAddress) {
    return { search: `to:${ownAddress}`, filter: undefined, orderby: undefined };
  }
  const filter = filterToOData(list.filter, list.inference);
  const sort = effectiveSort(list);
  if (filter) {
    return { search: undefined, filter: `receivedDateTime ge 1970-01-01T00:00:00Z and ${filter}`, orderby: `receivedDateTime ${sort.direction}` };
  }
  return { search: undefined, filter: undefined, orderby: sortToOData(sort) };
}

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);

// Status 0 means no response
const isFailed = (r?: { status: number }) => !r || r.status === 0 || r.status >= 400;

class MailError extends Error {
  constructor(public key: string, public params: Record<string, string | number>) {
    super(key);
  }
}

const alertError = (err: unknown) => pushAlertStack(err instanceof MailError ?
  { message: err.key, params: err.params, severity: "error" } :
  { message: errorMessage(err), severity: "error" });

type ThunkApi = { state: RootState; rejectValue: string };

// Refetch subtrees loaded on demand so counts stay current, and load the ones below
// expanded folders. Failed ones keep the old children.
async function refreshLoadedSubtrees(fresh: ExtendedMailFolder[], old: ExtendedMailFolder[], expanded: ReadonlySet<string>, options?: ReadOptions): Promise<ExtendedMailFolder[]> {
  return Promise.all(fresh.map(async folder => {
    const before = old.find(f => f.id === folder.id);
    const open = expanded.has(folder.id!) && Boolean(folder.childFolderCount);
    if (!before?.childFolders?.length && !open) return folder;
    let children = folder.childFolders;
    if (!children) {
      try {
        children = await foldersApi.getChildFolders(folder.id!, options);
      } catch {
        return folder;
      }
    }
    return { ...folder, childFolders: await refreshLoadedSubtrees(children, before?.childFolders || [], expanded, options) };
  }));
}

function keepLoadedChildren(fresh: ExtendedMailFolder[], old: ExtendedMailFolder[]): ExtendedMailFolder[] {
  return fresh.map(folder => {
    const before = old.find(f => f.id === folder.id);
    if (!before) return folder;
    if (!folder.childFolders) return before.childFolders?.length ? { ...folder, childFolders: before.childFolders } : folder;
    return { ...folder, childFolders: keepLoadedChildren(folder.childFolders, before.childFolders || []) };
  });
}

// null marks a folder that no longer exists
export const loadDetachedFolders = createAsyncThunk<Record<string, ExtendedMailFolder | null>, string[], ThunkApi>(
  "mail/loadDetachedFolders",
  async (ids, { rejectWithValue }) => {
    try {
      return await foldersApi.getFoldersById(ids);
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

// background: a refresh nobody asked for, it waits behind the user's requests and fails quietly
export const loadFolders = createAsyncThunk<ExtendedMailFolder[], { background?: boolean } | void, ThunkApi>(
  "mail/loadFolders",
  async (arg, { dispatch, getState, rejectWithValue, requestId }) => {
    const options: ReadOptions | undefined = arg?.background ? { background: true } : undefined;
    try {
      const { value } = await foldersApi.getMailFolders(options);
      const { folders: old, expandedFolders, favoriteFolders } = getState().mail;
      const folders = await refreshLoadedSubtrees(value, old, new Set(expandedFolders), options);
      const detached = favoriteFolders.filter(id => !findFolder(folders, id));
      if (detached.length) dispatch(loadDetachedFolders(detached));
      // A local change made this result outdated, fetch again
      const { foldersOutdated, foldersRequestId } = getState().mail;
      if (foldersOutdated && foldersRequestId === requestId) dispatch(loadFolders());
      return folders;
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const loadChildFolders = createAsyncThunk<{ parentId: string; folders: ExtendedMailFolder[] }, string, ThunkApi>(
  "mail/loadChildFolders",
  async (parentId, { rejectWithValue }) => {
    try {
      return { parentId, folders: await foldersApi.getChildFolders(parentId) };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const createFolder = createAsyncThunk<{ folder: ExtendedMailFolder; parentId?: string }, { displayName: string; parentId?: string }, ThunkApi>(
  "mail/createFolder",
  async ({ displayName, parentId }, { dispatch, rejectWithValue }) => {
    try {
      const folder = await foldersApi.postMailFolder({ displayName }, parentId);
      return { folder, parentId };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const renameFolder = createAsyncThunk<{ id: string; displayName: string }, { id: string; displayName: string }, ThunkApi>(
  "mail/renameFolder",
  async ({ id, displayName }, { dispatch, rejectWithValue }) => {
    try {
      await foldersApi.renameMailFolder(id, displayName);
      return { id, displayName };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const deleteFolder = createAsyncThunk<string, string, ThunkApi>(
  "mail/deleteFolder",
  async (id, { dispatch, rejectWithValue }) => {
    try {
      await foldersApi.deleteMailFolder(id);
      // It shows up below Deleted Items now
      dispatch(loadFolders());
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const moveFolder = createAsyncThunk<{ id?: string; parentFolderId?: string | null }, { id: string; destinationId: string }, ThunkApi>(
  "mail/moveFolder",
  async ({ id, destinationId }, { dispatch, rejectWithValue }) => {
    try {
      const moved = await foldersApi.moveMailFolder(id, destinationId);
      dispatch(loadFolders());
      return { id: moved?.id, parentFolderId: moved?.parentFolderId };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

let loadingAllFolders = false;

// The tree loads branches on demand. Pickers need every folder, so fetch the missing ones.
export const loadAllFolders = createAsyncThunk<Record<string, ExtendedMailFolder[]>, void, ThunkApi>(
  "mail/loadAllFolders",
  async (_arg, { getState }) => {
    loadingAllFolders = true;
    const loaded: Record<string, ExtendedMailFolder[]> = {};
    const walk = (list: ExtendedMailFolder[], depth: number): Promise<unknown> => Promise.all(list.map(async folder => {
      let children = folder.childFolders;
      if (folder.childFolderCount && !children?.length) {
        try {
          children = loaded[folder.id!] = await foldersApi.getChildFolders(folder.id!);
        } catch {
          return;
        }
      }
      if (children?.length && depth < 20) await walk(children, depth + 1);
    }));
    try {
      await walk(getState().mail.folders, 0);
    } finally {
      loadingAllFolders = false;
    }
    return loaded;
  },
  { condition: (_arg, { getState }) => !loadingAllFolders && getState().mail.foldersLoaded },
);

// Part of the work may be done when a folder action fails, show the server state
function refreshFolder(dispatch: (action: any) => unknown, state: RootState, folderId: string) {
  dispatch(loadFolders());
  if (state.mail.lists[listKey(folderId)]?.loaded) dispatch(loadMessages({ folderId, force: true }));
}

const folderIdle = (id: string, { getState }: { getState: () => RootState }) => !getState().mail.busyFolders.includes(id);

export const markFolderRead = createAsyncThunk<string, string, ThunkApi>(
  "mail/markFolderRead",
  async (id, { dispatch, getState, rejectWithValue }) => {
    try {
      await foldersApi.markFolderAsRead(id);
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      refreshFolder(dispatch, getState(), id);
      return rejectWithValue(errorMessage(err));
    }
  },
  { condition: folderIdle },
);

export const emptyFolder = createAsyncThunk<string, string, ThunkApi>(
  "mail/emptyFolder",
  async (id, { dispatch, getState, rejectWithValue }) => {
    try {
      const folders = getState().mail.folders;
      const folder = findFolder(folders, id);
      const permanent = folder?.wellKnownName === "deleteditems" || folder?.wellKnownName === "junkemail" ||
        isInsideFolder(folders, folder, findWellKnownFolder(folders, "deleteditems")?.id);
      await foldersApi.emptyFolder(id, permanent);
      dispatch(loadFolders());
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      refreshFolder(dispatch, getState(), id);
      return rejectWithValue(errorMessage(err));
    }
  },
  { condition: folderIdle },
);

type LoadMessagesArg = {
  folderId?: string;
  search?: string;
  filter?: MailFilter;
  // null turns Focused Inbox off, undefined keeps the list's
  inference?: Inference | null;
  sort?: MailSort;
  force?: boolean;
};

const storedSort = (mail: MailState, arg: LoadMessagesArg) => arg.folderId && !arg.search ? mail.folderSorts[arg.folderId] : undefined;

const argInference = (arg: LoadMessagesArg, list?: MessageList) =>
  arg.inference === undefined ? list?.inference : arg.inference ?? undefined;

// Pinned messages of a folder, and ones whose folder is not known yet
const pinsToCheck = (mail: MailState, folderId: string) =>
  mail.pinned.filter(id => !mail.pinFolders[id] || mail.pinFolders[id] === folderId);

type PinLookup = Record<string, Message | null>;

export const loadMessages = createAsyncThunk<{ key: string; messages: Message[]; nextLink?: string; total?: number; pins?: PinLookup }, LoadMessagesArg, ThunkApi>(
  "mail/loadMessages",
  async (arg, { getState, rejectWithValue, signal }) => {
    const key = listKey(arg.folderId, arg.search);
    const state = getState();
    const existing = state.mail.lists[key];
    const filter = arg.filter ?? existing?.filter ?? "all";
    const inference = argInference(arg, existing);
    const sort = arg.sort ?? existing?.sort ?? storedSort(state.mail, arg) ?? DEFAULT_SORT;
    try {
      const params = buildListParams({ filter, inference, sort, search: arg.search }, selectOwnAddress(state));
      const page = arg.search && !arg.folderId ?
        await messagesApi.searchMessages(arg.search, undefined, { signal }) :
        await messagesApi.getMessagesPage(arg.folderId || "inbox", params, { signal });
      // Pinned messages stay on top even when they are far down the folder
      const onPage = new Set(page.value.map(m => m.id));
      const missing = arg.folderId && !arg.search && filter === "all" ?
        pinsToCheck(getState().mail, arg.folderId).filter(id => !onPage.has(id)) : [];
      const pins = missing.length ? await messagesApi.getMessagesById(missing).catch(() => undefined) : undefined;
      return { key, messages: page.value, nextLink: page.nextLink, total: page.count, pins };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (arg, { getState }) => {
      const list = getState().mail.lists[listKey(arg.folderId, arg.search)];
      if (!list) return true;
      const sameParams = (arg.filter ?? list.filter) === list.filter && (arg.sort ?? list.sort) === list.sort &&
        argInference(arg, list) === list.inference;
      // A newer request wins, the old result is dropped via requestId
      if (list.loading) return Boolean(arg.force) || !sameParams;
      return arg.force || !list.loaded || !sameParams;
    },
  },
);

export const loadMoreMessages = createAsyncThunk<{ key: string; messages: Message[]; nextLink?: string; requested?: string; requestId?: string }, string, ThunkApi>(
  "mail/loadMoreMessages",
  async (key, { getState, rejectWithValue }) => {
    const list = getState().mail.lists[key];
    if (!list?.nextLink) return { key, messages: [], nextLink: undefined, requestId: list?.requestId };
    try {
      const page = await messagesApi.getMessagesNextPage(list.nextLink);
      return { key, messages: page.value, nextLink: page.nextLink, requested: list.nextLink, requestId: list.requestId };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (key, { getState }) => {
      const list = getState().mail.lists[key];
      return Boolean(list && list.nextLink && !list.loadingMore && !list.loading && !list.refreshing);
    },
  },
);

const REVALIDATE_MIN_AGE = 15000;

type FirstPage = { key: string; messages: Message[]; nextLink?: string; total?: number; requestId?: string; known: string[] };

// The delta sync only tracks recent mail. Comparing the first page with the server
// catches older messages that were deleted, moved or changed elsewhere.
export const revalidateList = createAsyncThunk<FirstPage, string, ThunkApi>(
  "mail/revalidateList",
  async (key, { getState, rejectWithValue }) => {
    const state = getState();
    const list = state.mail.lists[key];
    try {
      const page = await messagesApi.getMessagesPage(list.folderId!, buildListParams(list, selectOwnAddress(state)), { background: true });
      return { key, messages: page.value, nextLink: page.nextLink, total: page.count, requestId: list.requestId, known: list.ids };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (key, { getState }) => {
      const list = getState().mail.lists[key];
      if (!list?.folderId || list.search || !list.loaded || list.loading || list.loadingMore || list.refreshing || list.error) return false;
      return Date.now() - (list.checkedAt || 0) >= REVALIDATE_MIN_AGE;
    },
  },
);

// Don't announce unread mail older than the last sync minus this
const ARRIVAL_MARGIN = 5 * 60 * 1000;

export type SyncResult = {
  folderId: string;
  added: Message[];
  changed: Message[];
  removed: string[];
  arrivals: string[];
  deltaLink?: string;
  initial: boolean;
};

// First sync only stores the delta link. It survives list reloads, and folders
// without an open list, like the background inbox, are synced too.
export const syncFolder = createAsyncThunk<SyncResult, string, ThunkApi>(
  "mail/syncFolder",
  async (folderId, { dispatch, getState, rejectWithValue }) => {
    const state = getState();
    const sync = state.mail.sync[folderId];
    try {
      const result = await messagesApi.getMessagesDelta(folderId, sync?.deltaLink);
      // Expired delta link: start over, nothing to apply
      if (!sync?.deltaLink || result.reset) {
        return { folderId, added: [], changed: [], removed: [], arrivals: [], deltaLink: result.deltaLink, initial: true };
      }
      // Read after the request, the user may have moved or deleted messages meanwhile
      const { messages: known, removedIds, movedIds, folders } = getState().mail;
      const removed = new Set(removedIds);
      const moved = new Set(movedIds);
      const added = result.value.filter(m => m.id && !known[m.id] && !removed.has(m.id));
      const changed = result.value.filter(m => m.id && known[m.id]);
      const threshold = (sync.since || 0) - ARRIVAL_MARGIN;
      // Only announce inbox mail, like Outlook
      const isInbox = folderId === "inbox" || folderId === findWellKnownFolder(folders, "inbox")?.id;
      const arrivals = !isInbox ? [] : added
        .filter(m => !m.isRead && !m.isDraft && !moved.has(m.id!) && new Date(m.receivedDateTime || 0).getTime() >= threshold)
        .map(m => m.id!);
      if (result.value.length || result.removed.length) dispatch(loadFolders({ background: true }));
      // Only the server knows which new messages a search filter matches
      const list = getState().mail.lists[listKey(folderId)];
      if (list?.loaded && !list.loading && added.length && isSearchFilter(list.filter)) {
        dispatch(loadMessages({ folderId, force: true }));
      }
      return { folderId, added, changed, removed: result.removed, arrivals, deltaLink: result.deltaLink, initial: false };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (folderId, { getState }) => {
      const { lists, sync } = getState().mail;
      if (sync[folderId]?.syncing) return false;
      // A running list load would overwrite the applied changes
      return !lists[listKey(folderId)]?.loading;
    },
  },
);

export const loadMessageDetails = createAsyncThunk<Message, string, ThunkApi>(
  "mail/loadMessageDetails",
  async (id, { dispatch, rejectWithValue }) => {
    try {
      return await messagesApi.getMessage(id);
    } catch (err) {
      // Deleted or moved in another client, the row is stale
      if (err instanceof ApiError && err.status === 404) dispatch(mailSlice.actions.messagesRemoved([id]));
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (id, { getState }) => !getState().mail.loadingDetails[id],
  },
);

export const loadConversation = createAsyncThunk<Message[], string, ThunkApi>(
  "mail/loadConversation",
  async (conversationId, { rejectWithValue }) => {
    try {
      return await messagesApi.getConversationMessages(conversationId);
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: (conversationId, { getState }) => !getState().mail.conversations[conversationId]?.loading,
  },
);

function unreadDeltas(messages: Message[], isRead: boolean): Array<{ folderId: string; delta: number }> {
  const deltas = new Map<string, number>();
  messages.forEach(m => {
    if (!m.parentFolderId || Boolean(m.isRead) === isRead) return;
    deltas.set(m.parentFolderId, (deltas.get(m.parentFolderId) || 0) + (isRead ? -1 : 1));
  });
  return Array.from(deltas, ([folderId, delta]) => ({ folderId, delta }));
}

export const updateMessages = createAsyncThunk<void, { ids: string[]; props: Partial<Message> }, ThunkApi>(
  "mail/updateMessages",
  async ({ ids, props }, { dispatch, getState, rejectWithValue }) => {
    const previous = ids.map(id => getState().mail.messages[id]).filter(Boolean);
    const deltas = props.isRead !== undefined && props.isRead !== null ? unreadDeltas(previous, props.isRead) : [];
    dispatch(mailSlice.actions.messagesPatched({ ids, props }));
    deltas.forEach(d => dispatch(mailSlice.actions.adjustUnreadCount(d)));
    try {
      const responses = ids.length === 1 ?
        [{ id: "0", status: 200, body: await messagesApi.patchMessage({ id: ids[0] }, props) }] :
        await messagesApi.patchMessages(ids, props);
      const failedIds = ids.filter((_id, i) => isFailed(responses[i]));
      // Server values win, it fills in flag due dates
      dispatch(mailSlice.actions.messagesReceived(responses.filter(r => !isFailed(r)).map(r => r.body).filter(Boolean) as Message[]));
      if (failedIds.length) {
        const failed = previous.filter(m => failedIds.includes(m.id!));
        dispatch(mailSlice.actions.messagesReverted(failed));
        if (props.isRead !== undefined && props.isRead !== null) {
          unreadDeltas(failed, props.isRead).forEach(d => dispatch(mailSlice.actions.adjustUnreadCount({ ...d, delta: -d.delta })));
        }
        // t("{{failed}} of {{count}} messages could not be updated")
        throw new MailError("{{failed}} of {{count}} messages could not be updated", { failed: failedIds.length, count: ids.length });
      }
    } catch (err) {
      if (!(err instanceof MailError)) {
        dispatch(mailSlice.actions.messagesReverted(previous));
        deltas.forEach(d => dispatch(mailSlice.actions.adjustUnreadCount({ ...d, delta: -d.delta })));
      }
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

type ListSnapshot = { key: string; ids: string[]; pinnedIds?: string[]; requestId?: string };

function snapshotLists(state: RootState, ids: string[]): ListSnapshot[] {
  const set = new Set(ids);
  return Object.values(state.mail.lists)
    .filter(list => list.ids.some(id => set.has(id)) || list.pinnedIds?.some(id => set.has(id)))
    .map(list => ({ key: list.key, ids: [...list.ids], pinnedIds: list.pinnedIds, requestId: list.requestId }));
}

type MovedPin = { from: string; to: string; folderId?: string };

// Moving gives a message a new id, its pin follows
function movedPins(state: RootState, ids: string[], responses: Array<{ status: number; body?: Message } | undefined>, folderId?: string): MovedPin[] {
  const pinned = new Set(state.mail.pinned);
  return ids.flatMap((id, i) => {
    const moved = responses[i]?.body;
    if (!pinned.has(id) || isFailed(responses[i]) || !moved?.id) return [];
    return [{ from: id, to: moved.id, folderId: moved.parentFolderId || folderId }];
  });
}

const sourceFolders = (messages: Message[]) => Array.from(new Set(messages.map(m => m.parentFolderId).filter(Boolean) as string[]));

// Moved messages aren't inserted into the target list. Unknown ones (undo) are
// reloaded right away, otherwise the list reloads when shown.
function refreshDestination(dispatch: (action: any) => unknown, state: RootState, folderId: string, unknownMoved: boolean) {
  const list = state.mail.lists[listKey(folderId)];
  if (!list?.loaded) return;
  if (unknownMoved) dispatch(loadMessages({ folderId, force: true }));
  else dispatch(mailSlice.actions.listsInvalidated([list.key]));
}

export const moveMessages = createAsyncThunk<{ ids: string[]; destinationId: string }, { ids: string[]; destinationId: string; silent?: boolean }, ThunkApi>(
  "mail/moveMessages",
  async ({ ids, destinationId, silent }, { dispatch, getState, rejectWithValue }) => {
    const state = getState();
    const folderName = findFolder(state.mail.folders, destinationId)?.displayName || destinationId;
    // Snapshot for undo/rollback before the optimistic removal
    const originals = ids.map(id => state.mail.messages[id]).filter(Boolean);
    const sources = sourceFolders(originals);
    const lists = snapshotLists(state, ids);
    dispatch(mailSlice.actions.messagesRemoved(ids));
    try {
      const responses = await messagesApi.moveMessages(ids, destinationId);
      const failedIds = ids.filter((_id, i) => isFailed(responses[i]));
      const newIds = responses.filter(r => !isFailed(r)).map(r => r.body?.id).filter(Boolean) as string[];
      dispatch(mailSlice.actions.messagesMoved(newIds));
      const pins = movedPins(getState(), ids, responses, destinationId);
      if (pins.length) dispatch(mailSlice.actions.pinsMoved(pins));
      refreshDestination(dispatch, getState(), destinationId, originals.length < ids.length);
      if (failedIds.length) {
        dispatch(mailSlice.actions.messagesRestored({ messages: originals.filter(m => failedIds.includes(m.id!)), lists }));
        dispatch(loadFolders());
        // t("{{failed}} of {{count}} messages could not be moved")
        throw new MailError("{{failed}} of {{count}} messages could not be moved", { failed: failedIds.length, count: ids.length });
      }
      if (!silent) {
        // t("{{count}} messages moved to {{folder}}_one")
        // t("{{count}} messages moved to {{folder}}_other")
        dispatch(pushAlertStack({
          message: "{{count}} messages moved to {{folder}}",
          params: { count: ids.length, folder: folderName },
          severity: "success",
          // Undo needs a single source folder
          undo: sources.length === 1 ? { ids: responses.map(r => r.body?.id).filter(Boolean) as string[], destinationId: sources[0] } : undefined,
        }));
      }
      dispatch(loadFolders());
      return { ids, destinationId };
    } catch (err) {
      if (!(err instanceof MailError)) {
        dispatch(mailSlice.actions.messagesRestored({ messages: originals, lists }));
      }
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const copyMessages = createAsyncThunk<void, { ids: string[]; destinationId: string }, ThunkApi>(
  "mail/copyMessages",
  async ({ ids, destinationId }, { dispatch, getState, rejectWithValue }) => {
    try {
      const responses = await messagesApi.copyMessages(ids, destinationId);
      const failed = responses.filter(isFailed);
      if (failed.length < ids.length) refreshDestination(dispatch, getState(), destinationId, false);
      // t("{{failed}} of {{count}} messages could not be copied")
      if (failed.length) throw new MailError("{{failed}} of {{count}} messages could not be copied", { failed: failed.length, count: ids.length });
      const folderName = findFolder(getState().mail.folders, destinationId)?.displayName || destinationId;
      // t("Copied to {{folder}}")
      dispatch(pushAlertStack({ message: "Copied to {{folder}}", params: { folder: folderName }, severity: "success" }));
      dispatch(loadFolders());
    } catch (err) {
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Explicitly requested or already in Deleted Items or one of its subfolders
function permanentIds(state: RootState, ids: string[], permanent?: boolean): string[] {
  if (permanent) return ids;
  return ids.filter(id => isInDeletedItems(state.mail.folders, state.mail.messages[id]?.parentFolderId));
}

export const deleteMessages = createAsyncThunk<string[], { ids: string[]; permanent?: boolean }, ThunkApi>(
  "mail/deleteMessages",
  async ({ ids, permanent }, { dispatch, getState, rejectWithValue }) => {
    const state = getState();
    // Search results can span folders
    const hardIds = permanentIds(state, ids, permanent);
    const hardSet = new Set(hardIds);
    const softIds = ids.filter(id => !hardSet.has(id));
    const originals = ids.map(id => state.mail.messages[id]).filter(Boolean);
    const softSources = sourceFolders(originals.filter(m => !hardSet.has(m.id!)));
    const lists = snapshotLists(state, ids);
    dispatch(mailSlice.actions.messagesRemoved(ids));
    try {
      // One half failing must not roll back the other
      const settled = await Promise.allSettled([
        hardIds.length ? messagesApi.deleteMessages(hardIds, true) : Promise.resolve([]),
        softIds.length ? messagesApi.deleteMessages(softIds, false) : Promise.resolve([]),
      ]);
      const [hardResponses, softResponses] = settled.map(r => r.status === "fulfilled" ? r.value : []);
      // Undo moves them back, so pins of soft deleted messages are kept
      const pins = movedPins(getState(), softIds, softResponses);
      if (pins.length) dispatch(mailSlice.actions.pinsMoved(pins));
      const purged = hardIds.filter((_id, i) => !isFailed(hardResponses[i]));
      if (purged.length) dispatch(mailSlice.actions.pinsDropped(purged));
      const failedIds = [
        ...hardIds.filter((_id, i) => isFailed(hardResponses[i])),
        ...softIds.filter((_id, i) => isFailed(softResponses[i])),
      ];
      if (failedIds.length) {
        dispatch(mailSlice.actions.messagesRestored({ messages: originals.filter(m => failedIds.includes(m.id!)), lists }));
        dispatch(loadFolders());
        // t("{{failed}} of {{count}} messages could not be deleted")
        throw new MailError("{{failed}} of {{count}} messages could not be deleted", { failed: failedIds.length, count: ids.length });
      }
      if (softIds.length) {
        // t("{{count}} messages deleted_one")
        // t("{{count}} messages deleted_other")
        dispatch(pushAlertStack({
          message: "{{count}} messages deleted",
          params: { count: softIds.length },
          severity: "success",
          undo: softSources.length === 1 ? { ids: softResponses.map(r => r.body?.id).filter(Boolean) as string[], destinationId: softSources[0] } : undefined,
        }));
      }
      dispatch(loadFolders());
      return ids;
    } catch (err) {
      if (!(err instanceof MailError)) {
        dispatch(mailSlice.actions.messagesRestored({ messages: originals, lists }));
      }
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Asks first if the user wants that or the delete is permanent. MailView renders the dialog.
export const requestDelete = (ids: string[], permanent = false): ThunkAction<void, RootState, unknown, UnknownAction> => (dispatch, getState) => {
  if (ids.length === 0) return;
  const state = getState();
  const hard = permanentIds(state, ids, permanent).length > 0;
  if (hard || state.mail.prefs.confirmDelete) {
    dispatch(mailSlice.actions.deleteConfirmRequested({ ids, permanent, hard }));
  } else {
    dispatch(deleteMessages({ ids, permanent }));
  }
};

// The sync only reports recent mail, so the rows leave the other tab right here
export const classifyMessages = createAsyncThunk<void, { ids: string[]; classifyAs: Inference; always?: boolean }, ThunkApi>(
  "mail/classifyMessages",
  async ({ ids, classifyAs, always }, { dispatch, getState, rejectWithValue }) => {
    const senders = new Map<string, NonNullable<Recipient["emailAddress"]>>();
    ids.forEach(id => {
      const from = getState().mail.messages[id]?.from?.emailAddress;
      if (from?.address) senders.set(from.address.toLowerCase(), from);
    });
    await dispatch(updateMessages({ ids, props: { inferenceClassification: classifyAs } }));
    const changed = ids.filter(id => getState().mail.messages[id]?.inferenceClassification === classifyAs);
    if (changed.length) dispatch(mailSlice.actions.messagesReclassified({ ids: changed, classifyAs }));
    if (!always || !changed.length || !senders.size) return;
    try {
      for (const sender of senders.values()) await messagesApi.createInferenceOverride(sender, classifyAs);
      // t("Messages from {{sender}} will always go to Focused")
      // t("Messages from {{sender}} will always go to Other")
      dispatch(pushAlertStack({
        message: classifyAs === "focused" ? "Messages from {{sender}} will always go to Focused" : "Messages from {{sender}} will always go to Other",
        params: { sender: Array.from(senders.values(), s => s.name || s.address!).join(", ") },
        severity: "success",
      }));
    } catch (err) {
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

type SweepArg = {
  folderId: string;
  address: string;
  mode: SweepMode;
  destinationId: string;
  // Name of the inbox rule that catches future mail
  ruleName: string;
};

// Clears a sender's mail out of a folder. Graph has no sweep of its own, so the
// messages are looked up and moved, and future mail is left to an inbox rule.
export const sweepSender = createAsyncThunk<number, SweepArg, ThunkApi>(
  "mail/sweepSender",
  async ({ folderId, address, mode, destinationId, ruleName }, { dispatch, rejectWithValue }) => {
    try {
      const ids = sweepTargets(await messagesApi.getSenderMessages(folderId, address), mode);
      if (mode === "allAndFuture") {
        await createMessageRule({
          displayName: ruleName,
          sequence: 1,
          isEnabled: true,
          conditions: { senderContains: [address] },
          actions: { moveToFolder: destinationId, stopProcessingRules: true },
        });
      }
      if (ids.length) await dispatch(moveMessages({ ids, destinationId }));
      // t("There are no messages to sweep")
      else if (mode !== "allAndFuture") dispatch(pushAlertStack({ message: "There are no messages to sweep", severity: "info" }));
      if (mode === "allAndFuture") {
        // t("Future messages from {{sender}} will be moved as well")
        dispatch(pushAlertStack({ message: "Future messages from {{sender}} will be moved as well", params: { sender: address }, severity: "success" }));
      }
      return ids.length;
    } catch (err) {
      dispatch(alertError(err));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Settings in the mailbox that are newer than the ones here, null when this side is current or ahead
export const fetchRoaming = createAsyncThunk<{ remote: RoamingSettings | null; ahead: boolean; unsupported?: boolean }, void, ThunkApi>(
  "mail/fetchRoaming",
  async (_arg, { rejectWithValue }) => {
    try {
      const remote = parseRoaming(await foldersApi.getRoamingSettings(), DEFAULT_MAIL_PREFS);
      const stamp = loadRoamingStamp();
      if (remote && remote.updated > stamp) return { remote, ahead: false };
      return { remote: null, ahead: !remote || stamp > remote.updated };
    } catch (err) {
      // Backends without extended properties keep the settings in the browser
      if (isUnsupported(err)) return { remote: null, ahead: false, unsupported: true };
      return rejectWithValue(errorMessage(err));
    }
  },
);

// What the user was last told about settings that do not reach the mailbox, said once
let roamingNotice = "";

export const pushRoaming = createAsyncThunk<number, void, ThunkApi>(
  "mail/pushRoaming",
  async (_arg, { dispatch, getState, rejectWithValue }) => {
    const notify = (message: string, severity: "warning" | "error") => {
      if (message && message !== roamingNotice) dispatch(pushAlertStack({ message, severity }));
      roamingNotice = message;
    };
    try {
      const updated = Math.max(Date.now(), loadRoamingStamp());
      const { json, trimmed } = roamingDocument(roamingSnapshot(getState().mail), updated);
      await foldersApi.setRoamingSettings(json);
      saveRoamingStamp(updated);
      // t("Large mail settings (signature, templates) are kept in this browser only.")
      notify(trimmed ? "Large mail settings (signature, templates) are kept in this browser only." : "", "warning");
      return updated;
    } catch (err) {
      // The mailbox refuses the value itself, another attempt changes nothing
      // t("The mail settings could not be saved to the mailbox.")
      if (err instanceof ApiError && (err.status === 400 || err.status === 413)) notify("The mail settings could not be saved to the mailbox.", "error");
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const loadCategories = createAsyncThunk<OutlookCategory[], void, ThunkApi>(
  "mail/loadCategories",
  async (_arg, { rejectWithValue }) => {
    try {
      return await messagesApi.mailCategories();
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const createCategory = createAsyncThunk<OutlookCategory, { displayName: string; color: string }, ThunkApi>(
  "mail/createCategory",
  async (category, { dispatch, rejectWithValue }) => {
    try {
      return await messagesApi.postMailCategory(category);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const updateCategory = createAsyncThunk<OutlookCategory, { id: string; color: string }, ThunkApi>(
  "mail/updateCategory",
  async ({ id, color }, { dispatch, rejectWithValue }) => {
    try {
      return await messagesApi.patchMailCategory(id, color);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const deleteCategory = createAsyncThunk<string, string, ThunkApi>(
  "mail/deleteCategory",
  async (id, { dispatch, rejectWithValue }) => {
    try {
      await messagesApi.deleteMailCategory(id);
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

const emptyDraft = (): ComposeDraft => ({
  toRecipients: [], ccRecipients: [], bccRecipients: [], replyTo: [], subject: "", body: "", plainText: false, importance: "normal",
  sensitivity: "normal", isReadReceiptRequested: false, isDeliveryReceiptRequested: false, attachments: [],
});

export function draftFromMessage(message: Message, attachments: Attachment[] = []): ComposeDraft {
  const plainText = message.body?.contentType === "text";
  return {
    toRecipients: message.toRecipients || [],
    ccRecipients: message.ccRecipients || [],
    bccRecipients: message.bccRecipients || [],
    replyTo: message.replyTo || [],
    subject: message.subject || "",
    body: plainText ? textToHtml(message.body?.content || "") : message.body?.content || "",
    plainText,
    importance: message.importance || "normal",
    sensitivity: messageSensitivity(message),
    isReadReceiptRequested: Boolean(message.isReadReceiptRequested),
    isDeliveryReceiptRequested: Boolean(message.isDeliveryReceiptRequested),
    attachments,
  };
}

type StartComposeArg = {
  mode: ComposeMode;
  originalId?: string;
  to?: Recipient[];
  cc?: Recipient[];
  bcc?: Recipient[];
  subject?: string;
  body?: string;
};

// The open compose registers a save-or-drop function so opening another one
// never loses typed text. Returns false to abort.
let composeFlusher: (() => Promise<boolean>) | null = null;
export function registerComposeFlusher(fn: (() => Promise<boolean>) | null) {
  composeFlusher = fn;
}

// New messages and replies can have different default signatures
function signatureBlock(prefs: MailPrefs, kind: "new" | "reply"): string {
  const html = signatureFor(loadSignatures(prefs, "Signature"), kind)?.html;
  return html ? `<br><br><div class="signature">${html}</div>` : "";
}

export const createComposeState = createAsyncThunk<ComposeState, StartComposeArg, ThunkApi>(
  "mail/startCompose",
  async (arg, { dispatch, getState, rejectWithValue, requestId }) => {
    const key = Date.now();
    const prefs = getState().mail.prefs;
    try {
      if (arg.mode === "new") {
        const signature = signatureBlock(prefs, "new");
        return {
          key, mode: arg.mode, status: "ready", minimized: false, uploads: [],
          initial: {
            ...emptyDraft(), toRecipients: arg.to || [], ccRecipients: arg.cc || [], bccRecipients: arg.bcc || [],
            subject: arg.subject || "", body: (arg.body || "") + signature,
          },
        };
      }
      if (arg.mode === "draft") {
        const draft = await messagesApi.getDraft(arg.originalId!);
        const attachments = draft.hasAttachments ? await messagesApi.getAttachments(draft.id!) : [];
        const initial = draftFromMessage(draft, attachments);
        savedSensitivity.set(key, initial.sensitivity);
        sendTimes.set(key, "kept");
        return { key, mode: arg.mode, draftId: draft.id!, status: "ready", minimized: false, uploads: [], initial };
      }
      const draft = arg.mode === "forward" ?
        await messagesApi.createForward(arg.originalId!) :
        await messagesApi.createReply(arg.originalId!, arg.mode === "replyAll");
      if (getState().mail.compose?.requestId !== requestId) {
        // Closed while the draft was being created, don't leave it behind
        await messagesApi.deleteMessage(draft.id!, true).catch(() => undefined);
        return rejectWithValue("Compose closed");
      }
      const attachments = draft.hasAttachments ? await messagesApi.getAttachments(draft.id!) : [];
      const initial = draftFromMessage(draft, attachments);
      initial.body = signatureBlock(prefs, "reply") + initial.body;
      return { key, mode: arg.mode, draftId: draft.id!, originalId: arg.originalId, status: "ready", minimized: false, uploads: [], initial };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const startCompose = (arg: StartComposeArg): ThunkAction<Promise<void>, RootState, unknown, UnknownAction> => async (dispatch, getState) => {
  const current = getState().mail.compose;
  if (current?.status === "creating") return;
  // Already being written
  if (arg.mode === "draft" && current && arg.originalId === (current.draftId || createdDrafts.get(current.key))) {
    dispatch(mailSlice.actions.composeMinimized(false));
    return;
  }
  if (current && composeFlusher) {
    const ok = await composeFlusher();
    if (!ok) return;
  }
  // What was being written is saved by now and stays open as a tab
  await draftSavesSettled();
  const previous = getState().mail.compose;
  const draftId = previous && (previous.draftId || createdDrafts.get(previous.key));
  if (previous && draftId && previous.status !== "sending") {
    dispatch(mailSlice.actions.draftParked({ draftId, subject: previous.initial.subject }));
  }
  await dispatch(createComposeState(arg));
};

type DraftPatch = Partial<Omit<ComposeDraft, "attachments">>;

// A new message only carries a sensitivity that was set, a saved draft may have to lose one
export function toMessagePatch(patch: DraftPatch, isNew = false): Partial<Message> {
  const result: Partial<Message> = {};
  if (patch.toRecipients !== undefined) result.toRecipients = patch.toRecipients;
  if (patch.ccRecipients !== undefined) result.ccRecipients = patch.ccRecipients;
  if (patch.bccRecipients !== undefined) result.bccRecipients = patch.bccRecipients;
  if (patch.subject !== undefined) result.subject = patch.subject;
  if (patch.replyTo !== undefined) result.replyTo = patch.replyTo;
  if (patch.body !== undefined) {
    result.body = patch.plainText ? { contentType: "text", content: htmlToPlainText(patch.body) } : { contentType: "html", content: patch.body };
  }
  if (patch.importance !== undefined) result.importance = patch.importance;
  if (patch.sensitivity !== undefined && !(isNew && patch.sensitivity === "normal")) {
    result.singleValueExtendedProperties = [sensitivityProperty(patch.sensitivity)];
  }
  if (patch.isReadReceiptRequested !== undefined) result.isReadReceiptRequested = patch.isReadReceiptRequested;
  if (patch.isDeliveryReceiptRequested !== undefined) result.isDeliveryReceiptRequested = patch.isDeliveryReceiptRequested;
  return result;
}

// Serialized so a second save waits for the draft the first one creates
let saveQueue: Promise<unknown> = Promise.resolve();
// Available before the fulfilled action is reduced
const createdDrafts = new Map<number, string>();
// What the draft on the server is marked as, only a change is written
const savedSensitivity = new Map<number, MessageSensitivity>();
// Drafts that may carry a deferred send time, by compose key. "set": this
// compose stored one. "kept": an existing draft, an earlier one may be left.
const sendTimes = new Map<number, "set" | "kept">();

export const draftSavesSettled = () => saveQueue.then(() => undefined, () => undefined);

// silent: no success message. quiet: no error message either, for repeated attempts.
export const saveDraft = createAsyncThunk<{ draftId: string; key: number }, { patch: DraftPatch; silent?: boolean; quiet?: boolean }, ThunkApi>(
  "mail/saveDraft",
  async ({ patch, silent, quiet }, { dispatch, getState, rejectWithValue }) => {
    const run = async () => {
      const compose = getState().mail.compose;
      if (!compose) throw new Error("No open draft");
      let draftId = compose.draftId || createdDrafts.get(compose.key);
      if (draftId) {
        const message = toMessagePatch(patch);
        if (patch.sensitivity === (savedSensitivity.get(compose.key) || "normal")) delete message.singleValueExtendedProperties;
        await messagesApi.updateDraft(draftId, message);
      } else {
        const created = await messagesApi.createDraft(toMessagePatch({ ...compose.initial, ...patch }, true));
        draftId = created.id!;
        createdDrafts.set(compose.key, draftId);
      }
      const sensitivity = patch.sensitivity || (draftId === compose.draftId ? undefined : compose.initial.sensitivity);
      if (sensitivity) savedSensitivity.set(compose.key, sensitivity);
      return { draftId, key: compose.key };
    };
    const job = saveQueue.then(run, run);
    saveQueue = job.catch(() => undefined);
    try {
      const result = await job;
      // t("Draft saved")
      if (!silent) dispatch(pushAlertStack({ message: "Draft saved", severity: "success" }));
      return result;
    } catch (err) {
      if (!quiet) dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Saves what the form holds when it goes away without being closed, e.g. on leaving the mail module
export const saveOpenCompose = (key: number, patch: DraftPatch): ThunkAction<void, RootState, unknown, UnknownAction> => (dispatch, getState) => {
  const compose = getState().mail.compose;
  if (!compose || compose.key !== key || compose.status === "creating" || compose.status === "sending") return;
  dispatch(saveDraft({ patch, silent: true }));
};

// One file after the other, sending waits for the queue
let uploadQueue: Promise<unknown> = Promise.resolve();
// Files of running and failed uploads, kept for a retry
const uploadFiles = new Map<string, File>();
let uploadCount = 0;

export const uploadsSettled = () => uploadQueue.then(() => undefined, () => undefined);

const forgetUploads = (compose: ComposeState | null) => compose?.uploads.forEach(upload => uploadFiles.delete(upload.id));

type AttachmentsAdded = { key: number; attachments: Attachment[] | null; added: Attachment[]; uploaded: string[] };

// retryId repeats a failed upload instead of adding files
export const addDraftAttachments = createAsyncThunk<AttachmentsAdded, { files?: File[]; retryId?: string; patch: DraftPatch }, ThunkApi>(
  "mail/addDraftAttachments",
  async ({ files = [], retryId, patch }, { dispatch, getState, rejectWithValue }) => {
    const compose = getState().mail.compose;
    if (!compose) return rejectWithValue("No open draft");
    const key = compose.key;
    const uploads: ComposeUpload[] = files.map(file => ({ id: `${key}-${++uploadCount}`, name: file.name, size: file.size, progress: 0 }));
    uploads.forEach((upload, i) => uploadFiles.set(upload.id, files[i]));
    if (uploads.length) dispatch(mailSlice.actions.uploadsQueued({ key, uploads }));
    if (retryId) dispatch(mailSlice.actions.uploadRetried(retryId));
    const ids = retryId ? [retryId] : uploads.map(upload => upload.id);

    const run = async (): Promise<AttachmentsAdded> => {
      await draftSavesSettled();
      let draftId = getState().mail.compose?.draftId || createdDrafts.get(key);
      if (!draftId) {
        draftId = (await dispatch(saveDraft({ patch, silent: true })).unwrap()).draftId;
      }
      const added: Attachment[] = [];
      const uploaded: string[] = [];
      for (const id of ids) {
        // Closed or discarded meanwhile
        if (getState().mail.compose?.key !== key) break;
        const file = uploadFiles.get(id);
        if (!file) continue;
        try {
          added.push(await messagesApi.addFileAttachment(draftId, file, false, undefined,
            progress => dispatch(mailSlice.actions.uploadProgress({ id, progress }))));
          uploaded.push(id);
          uploadFiles.delete(id);
        } catch (err) {
          dispatch(mailSlice.actions.uploadFailed({ ids: [id], error: errorMessage(err) }));
          dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
        }
      }
      // Reload to get ids/sizes for attachments created through upload sessions
      const attachments = uploaded.length ? await messagesApi.getAttachments(draftId).catch(() => null) : null;
      const result = { key, attachments, added, uploaded };
      // Before the queue settles: a waiting send must see the uploads gone
      dispatch(mailSlice.actions.attachmentsAdded(result));
      return result;
    };
    const job = uploadQueue.then(run, run);
    uploadQueue = job.catch(() => undefined);
    try {
      return await job;
    } catch (err) {
      // The draft could not be created, nothing was uploaded
      const message = typeof err === "string" ? err : errorMessage(err);
      dispatch(mailSlice.actions.uploadFailed({ ids, error: message }));
      return rejectWithValue(message);
    }
  },
);

export const addInlineImage = createAsyncThunk<string, { file: File; patch: DraftPatch }, ThunkApi>(
  "mail/addInlineImage",
  async ({ file, patch }, { dispatch, getState, rejectWithValue }) => {
    try {
      const compose = getState().mail.compose;
      if (!compose) return rejectWithValue("No open draft");
      await draftSavesSettled();
      let draftId = getState().mail.compose?.draftId || createdDrafts.get(compose.key);
      if (!draftId) {
        draftId = (await dispatch(saveDraft({ patch, silent: true })).unwrap()).draftId;
      }
      const contentId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@grommunio`;
      await messagesApi.addFileAttachment(draftId, file, true, contentId);
      return `cid:${contentId}`;
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const removeDraftAttachment = createAsyncThunk<{ key: number; attachmentId: string }, string, ThunkApi>(
  "mail/removeDraftAttachment",
  async (attachmentId, { dispatch, getState, rejectWithValue }) => {
    const compose = getState().mail.compose;
    if (!compose?.draftId) return rejectWithValue("No draft");
    try {
      await messagesApi.deleteAttachment(compose.draftId, attachmentId);
      return { key: compose.key, attachmentId };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Statuses a mailbox answers with when it does not take the deferred send time
const SCHEDULE_REJECTED = [400, 403, 404, 405, 501];

// sendAt (UTC, ISO) leaves the message in the outbox until then
export const sendCompose = createAsyncThunk<number, { patch: DraftPatch; sendAt?: string }, ThunkApi>(
  "mail/sendCompose",
  async ({ patch, sendAt }, { dispatch, getState, rejectWithValue }) => {
    const compose = getState().mail.compose;
    if (!compose) return rejectWithValue("No open draft");
    try {
      // A running autosave may be creating the draft right now
      await draftSavesSettled();
      await uploadsSettled();
      if (getState().mail.compose?.uploads.length) {
        // t("Some attachments could not be uploaded. Try again or remove them.")
        dispatch(pushAlertStack({ message: "Some attachments could not be uploaded. Try again or remove them.", severity: "warning" }));
        return rejectWithValue("Attachments not uploaded");
      }
      const draftId = getState().mail.compose?.draftId || createdDrafts.get(compose.key);
      if (sendAt || draftId || compose.initial.attachments.length) {
        const saved = await dispatch(saveDraft({ patch, silent: true })).unwrap();
        if (sendAt) {
          try {
            await messagesApi.setDeferredSendTime(saved.draftId, sendAt);
            sendTimes.set(compose.key, "set");
          } catch (err) {
            if (!(err instanceof ApiError) || !SCHEDULE_REJECTED.includes(err.status)) throw err;
            dispatch(mailSlice.actions.scheduleSendRejected());
            // t("This mailbox cannot send messages later. The message was kept as a draft.")
            dispatch(pushAlertStack({ message: "This mailbox cannot send messages later. The message was kept as a draft.", severity: "warning" }));
            return rejectWithValue("Scheduled sending not supported");
          }
        } else if (sendTimes.has(compose.key)) {
          // The server would hold the message back until a time nobody sees
          try {
            await messagesApi.clearDeferredSendTime(saved.draftId);
            sendTimes.delete(compose.key);
          } catch (err) {
            // A mailbox that does not take the property has none to remove
            const unsupported = err instanceof ApiError && SCHEDULE_REJECTED.includes(err.status);
            if (!unsupported || sendTimes.get(compose.key) === "set") throw err;
          }
        }
        await messagesApi.sendDraft(saved.draftId);
        dispatch(mailSlice.actions.messagesRemoved([saved.draftId]));
      } else {
        await messagesApi.sendMail(toMessagePatch({ ...compose.initial, ...patch }, true) as Message);
      }
      createdDrafts.delete(compose.key);
      savedSensitivity.delete(compose.key);
      sendTimes.delete(compose.key);
      // t("Message sent")
      // t("Message scheduled")
      dispatch(pushAlertStack({ message: sendAt ? "Message scheduled" : "Message sent", severity: "success" }));
      dispatch(loadFolders());
      return compose.key;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
  // Repeated Ctrl+Enter must not send twice
  { condition: (_arg, { getState }) => getState().mail.compose?.status !== "sending" },
);

export const discardCompose = createAsyncThunk<number, void, ThunkApi>(
  "mail/discardCompose",
  async (_arg, { dispatch, getState }) => {
    const compose = getState().mail.compose;
    if (!compose) return -1;
    await draftSavesSettled();
    const draftId = getState().mail.compose?.draftId || createdDrafts.get(compose.key);
    createdDrafts.delete(compose.key);
    savedSensitivity.delete(compose.key);
    sendTimes.delete(compose.key);
    if (draftId) {
      try {
        await messagesApi.deleteMessage(draftId, true);
        dispatch(mailSlice.actions.messagesRemoved([draftId]));
        dispatch(loadFolders());
      } catch (err) {
        dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      }
    }
    return compose.key;
  },
);

const storedPins = loadPinned();

const initialState: MailState = {
  folders: [],
  foldersLoading: false,
  foldersLoaded: false,
  expandedFolders: loadExpanded(),
  favoriteFolders: loadFavorites(),
  favoritePeople: loadFavoritePeople(),
  favoriteCategories: loadFavoriteCategories(),
  detachedFolders: {},
  messages: {},
  loadedDetails: {},
  loadingDetails: {},
  detailsError: {},
  lists: {},
  categories: [],
  categoriesLoaded: false,
  pinned: storedPins.map(pin => pin.id),
  pinFolders: Object.fromEntries(storedPins.filter(pin => pin.folderId).map(pin => [pin.id, pin.folderId!])),
  selection: [],
  folderSorts: loadFolderSorts(),
  busyFolders: [],
  compose: null,
  openDrafts: [],
  prefs: loadPrefs(),
  lastSync: 0,
  newArrivals: [],
  recentArrivals: [],
  sync: {},
  conversations: {},
  removedIds: [],
  movedIds: [],
  deleteConfirm: null,
  scheduleSendUnsupported: false,
};

function mergeMessages(state: MailState, messages: Message[]) {
  messages.forEach(message => {
    if (!message.id) return;
    const existing = state.messages[message.id];
    // Keep an already loaded body when a list refresh delivers the slim version
    state.messages[message.id] = existing?.body && !message.body ? { ...existing, ...message, body: existing.body } : { ...existing, ...message };
  });
}

function removeFromLists(state: MailState, ids: string[], affected: (list: MessageList) => boolean = () => true) {
  const set = new Set(ids);
  Object.values(state.lists).filter(affected).forEach(list => {
    const before = list.ids.length;
    list.ids = list.ids.filter(id => !set.has(id));
    const removed = before - list.ids.length;
    // Pinned rows from later pages don't move the offset of the next one
    const extra = list.pinnedIds?.filter(id => set.has(id)).length || 0;
    if (extra) list.pinnedIds = list.pinnedIds!.filter(id => !set.has(id));
    if (list.total !== undefined) list.total = Math.max(0, list.total - removed - extra);
    list.nextLink = shiftNextLink(list.nextLink, -removed);
  });
  state.selection = state.selection.filter(id => !set.has(id));
}

const storePins = (state: MailState) => savePinned(state.pinned.map(id => ({ id, folderId: state.pinFolders[id] })));

function dropPins(state: MailState, ids: string[]) {
  const set = new Set(ids);
  state.pinned = state.pinned.filter(id => !set.has(id));
  ids.forEach(id => { delete state.pinFolders[id]; });
}

// Result of looking up pinned messages a list load did not bring. Returns the ones to show on top.
function applyPinLookup(state: MailState, list: MessageList, pins: PinLookup = {}): string[] {
  const removed = new Set(state.removedIds);
  const found = Object.values(pins).filter((m): m is Message => Boolean(m?.id) && !removed.has(m!.id!));
  const gone = Object.keys(pins).filter(id => !pins[id]);
  mergeMessages(state, found);
  found.forEach(m => { if (m.parentFolderId) state.pinFolders[m.id!] = m.parentFolderId; });
  dropPins(state, gone);
  if (found.length || gone.length) storePins(state);
  return found
    .filter(m => m.parentFolderId === list.folderId && (!list.inference || m.inferenceClassification === list.inference) && !list.ids.includes(m.id!))
    .map(m => m.id!);
}

function forgetMessages(state: MailState, ids: string[]) {
  removeFromLists(state, ids);
  logIds(state.removedIds, ids);
  ids.forEach(id => {
    delete state.messages[id];
    delete state.loadedDetails[id];
    delete state.detailsError[id];
  });
}

// Rows that stop or start matching a filtered list stay on screen, but the server's
// result set changes, so the offset of the next page moves with them
function withFilterShift(state: MailState, ids: string[], change: () => void) {
  const set = new Set(ids);
  const lists = Object.values(state.lists).filter(list => list.filter !== "all" && !list.search && !isSearchFilter(list.filter));
  const matching = (list: MessageList) =>
    list.ids.filter(id => set.has(id) && state.messages[id] && matchesFilter(list.filter, state.messages[id])).length;
  const before = lists.map(matching);
  change();
  lists.forEach((list, i) => {
    const delta = matching(list) - before[i];
    if (!delta) return;
    list.nextLink = shiftNextLink(list.nextLink, delta);
    if (list.total !== undefined) list.total = Math.max(0, list.total + delta);
  });
}

function clearRows(state: MailState, list: MessageList) {
  state.selection = state.selection.filter(id => !list.ids.includes(id) && !list.pinnedIds?.includes(id));
  list.ids = [];
  list.pinnedIds = undefined;
  list.nextLink = undefined;
  list.total = undefined;
  list.loadMoreError = undefined;
  // An aborted reload must not leave the emptied list looking complete
  list.loaded = false;
}

const sameSort = (a: MailSort, b: MailSort) => a.field === b.field && a.direction === b.direction;

// A folder load in flight was requested before this local change
function folderLoadOutdated(state: MailState) {
  if (state.foldersLoading) state.foldersOutdated = true;
}

// Merges a fresh first page into a loaded list, later pages stay. Returns the ids
// that were inside the range the page covers and are missing now.
export function reconcileFirstPage(list: Pick<MessageList, "ids" | "nextLink">, fresh: string[], nextLink?: string): string[] {
  const freshSet = new Set(fresh);
  let last = -1;
  list.ids.forEach((id, i) => { if (freshSet.has(id)) last = i; });
  // Nothing in common: the loaded rows are somewhere on later pages
  if (last === -1 && nextLink) {
    list.ids = fresh;
    list.nextLink = nextLink;
    return [];
  }
  const before = list.ids.length;
  const covered = nextLink ? list.ids.slice(0, last + 1) : list.ids;
  const tail = nextLink ? list.ids.slice(last + 1) : [];
  list.ids = [...fresh, ...tail];
  list.nextLink = nextLink ? shiftNextLink(list.nextLink, list.ids.length - before) : undefined;
  return covered.filter(id => !freshSet.has(id));
}

const time = (m?: Message) => new Date(m?.receivedDateTime || 0).getTime();

// Inserts matches that fall into the loaded window, drops ones that no longer
// match, like mail moved between Focused and Other.
function applySyncToList(state: MailState, list: MessageList, added: Message[], changed: Message[]): number {
  if (isSearchFilter(list.filter)) return 0;
  const matches = (m: Message) => (!list.inference || m.inferenceClassification === list.inference) && matchesFilter(list.filter, m);
  const byDate = list.sort.field === "receivedDateTime";
  const desc = list.sort.direction === "desc";
  let inserted = 0;

  // Changed messages that no longer match the tab or filter leave the list
  const leaving = new Set(changed.filter(m => !matches(m)).map(m => m.id!));
  const before = list.ids.length;
  if (leaving.size) list.ids = list.ids.filter(id => !leaving.has(id));
  const left = before - list.ids.length;

  const candidates = [...added, ...(byDate ? changed : [])].filter(m => m.id && matches(m) && !list.ids.includes(m.id));
  candidates.forEach(m => {
    if (!byDate) {
      // Other sorts: append new messages only
      if (added.includes(m) && !list.nextLink) { list.ids.push(m.id!); inserted++; }
      return;
    }
    const t = time(m);
    const idx = list.ids.findIndex(id => desc ? time(state.messages[id]) < t : time(state.messages[id]) > t);
    if (idx === -1) {
      // Beyond the loaded window, it arrives with the next page
      if (list.nextLink) return;
      list.ids.push(m.id!);
    } else {
      list.ids.splice(idx, 0, m.id!);
    }
    inserted++;
  });
  list.nextLink = shiftNextLink(list.nextLink, inserted - left);
  return inserted - left;
}

const mailSlice = createSlice({
  name: "mail",
  initialState,
  reducers: {
    messagesReceived(state, action: PayloadAction<Message[]>) {
      mergeMessages(state, action.payload);
    },
    messagesPatched(state, action: PayloadAction<{ ids: string[]; props: Partial<Message> }>) {
      withFilterShift(state, action.payload.ids, () => action.payload.ids.forEach(id => {
        if (state.messages[id]) state.messages[id] = { ...state.messages[id], ...action.payload.props };
      }));
    },
    // Puts back what a failed update changed
    messagesReverted(state, action: PayloadAction<Message[]>) {
      withFilterShift(state, action.payload.map(m => m.id!), () => mergeMessages(state, action.payload));
    },
    messagesRemoved(state, action: PayloadAction<string[]>) {
      forgetMessages(state, action.payload);
      if (state.openDrafts.length) state.openDrafts = state.openDrafts.filter(draft => !action.payload.includes(draft.draftId));
    },
    messagesMoved(state, action: PayloadAction<string[]>) {
      logIds(state.movedIds, action.payload);
    },
    listsInvalidated(state, action: PayloadAction<string[]>) {
      action.payload.forEach(key => { if (state.lists[key]) state.lists[key].loaded = false; });
    },
    messagesRestored(state, action: PayloadAction<{ messages: Message[]; lists: ListSnapshot[] }>) {
      mergeMessages(state, action.payload.messages);
      const restore = new Set(action.payload.messages.map(m => m.id));
      state.removedIds = state.removedIds.filter(id => !restore.has(id));
      action.payload.lists.forEach(snapshot => {
        const list = state.lists[snapshot.key];
        // A reload in between already shows the server state
        if (!list || list.requestId !== snapshot.requestId) return;
        const current = new Set(list.ids);
        const before = new Set(snapshot.ids);
        const kept = snapshot.ids.filter(id => current.has(id) || restore.has(id));
        const restored = kept.filter(id => !current.has(id)).length;
        list.ids = [...list.ids.filter(id => !before.has(id)), ...kept];
        const extra = (snapshot.pinnedIds || []).filter(id => restore.has(id) && !list.pinnedIds?.includes(id));
        if (extra.length) list.pinnedIds = [...(list.pinnedIds || []), ...extra];
        if (list.total !== undefined) list.total += restored + extra.length;
        list.nextLink = shiftNextLink(list.nextLink, restored);
      });
    },
    setSelection(state, action: PayloadAction<string[]>) {
      state.selection = action.payload;
    },
    toggleSelection(state, action: PayloadAction<string>) {
      const idx = state.selection.indexOf(action.payload);
      if (idx === -1) state.selection.push(action.payload);
      else state.selection.splice(idx, 1);
    },
    clearSelection(state) {
      state.selection = [];
    },
    setListFilter(state, action: PayloadAction<{ key: string; filter: MailFilter }>) {
      const list = state.lists[action.payload.key];
      if (list) {
        // Rows of the old filter must not stay around while the new ones load
        if (list.filter !== action.payload.filter) clearRows(state, list);
        list.filter = action.payload.filter;
        list.sort = effectiveSort(list);
        list.loaded = false;
      }
    },
    setListSort(state, action: PayloadAction<{ key: string; sort: MailSort }>) {
      const list = state.lists[action.payload.key];
      if (list) {
        const sort = effectiveSort({ ...list, sort: action.payload.sort });
        if (!sameSort(sort, list.sort)) clearRows(state, list);
        list.sort = sort;
        list.loaded = false;
        if (list.folderId && !list.search) {
          if (sameSort(sort, DEFAULT_SORT)) delete state.folderSorts[list.folderId];
          else state.folderSorts[list.folderId] = sort;
          saveFolderSorts(state.folderSorts);
        }
      }
    },
    clearSearchLists(state) {
      Object.keys(state.lists).filter(k => k.startsWith("search:")).forEach(k => delete state.lists[k]);
    },
    togglePinned(state, action: PayloadAction<string>) {
      const id = action.payload;
      if (state.pinned.includes(id)) {
        dropPins(state, [id]);
      } else {
        state.pinned.push(id);
        const folderId = state.messages[id]?.parentFolderId;
        if (folderId) state.pinFolders[id] = folderId;
      }
      storePins(state);
    },
    pinsMoved(state, action: PayloadAction<MovedPin[]>) {
      action.payload.forEach(({ from, to, folderId }) => {
        state.pinned = state.pinned.map(id => id === from ? to : id);
        delete state.pinFolders[from];
        if (folderId) state.pinFolders[to] = folderId;
      });
      storePins(state);
    },
    pinsDropped(state, action: PayloadAction<string[]>) {
      dropPins(state, action.payload);
      storePins(state);
    },
    messagesReclassified(state, action: PayloadAction<{ ids: string[]; classifyAs: Inference }>) {
      const { ids, classifyAs } = action.payload;
      removeFromLists(state, ids, list => Boolean(list.inference) && list.inference !== classifyAs);
    },
    // Puts a favorite in front of another one, or last
    moveFavoriteFolder(state, action: PayloadAction<{ id: string; beforeId?: string }>) {
      const { id, beforeId } = action.payload;
      if (id === beforeId || !state.favoriteFolders.includes(id)) return;
      const rest = state.favoriteFolders.filter(f => f !== id);
      const idx = beforeId ? rest.indexOf(beforeId) : -1;
      rest.splice(idx === -1 ? rest.length : idx, 0, id);
      state.favoriteFolders = rest;
      saveFavorites(state.favoriteFolders);
    },
    toggleFolderExpanded(state, action: PayloadAction<string>) {
      const idx = state.expandedFolders.indexOf(action.payload);
      if (idx === -1) state.expandedFolders.push(action.payload);
      else state.expandedFolders.splice(idx, 1);
      saveExpanded(state.expandedFolders);
    },
    toggleFavoriteFolder(state, action: PayloadAction<string>) {
      const idx = state.favoriteFolders.indexOf(action.payload);
      if (idx === -1) state.favoriteFolders.push(action.payload);
      else state.favoriteFolders.splice(idx, 1);
      delete state.detachedFolders[action.payload];
      saveFavorites(state.favoriteFolders);
    },
    toggleFavoritePerson(state, action: PayloadAction<FavoritePerson>) {
      const address = action.payload.address.toLowerCase();
      const known = state.favoritePeople.some(p => p.address.toLowerCase() === address);
      state.favoritePeople = known ? state.favoritePeople.filter(p => p.address.toLowerCase() !== address) : [...state.favoritePeople, action.payload];
      saveFavoritePeople(state.favoritePeople);
    },
    toggleFavoriteCategory(state, action: PayloadAction<string>) {
      const idx = state.favoriteCategories.indexOf(action.payload);
      if (idx === -1) state.favoriteCategories.push(action.payload);
      else state.favoriteCategories.splice(idx, 1);
      saveFavoriteCategories(state.favoriteCategories);
    },
    // Newer settings from the mailbox replace the ones of this browser
    roamingApplied(state, action: PayloadAction<RoamingSettings>) {
      const { updated, prefs, favoriteFolders, favoritePeople, favoriteCategories, pinned } = action.payload;
      state.prefs = { ...state.prefs, ...prefs };
      state.favoriteFolders = favoriteFolders;
      state.favoritePeople = favoritePeople;
      state.favoriteCategories = favoriteCategories;
      state.pinned = pinned.map(pin => pin.id);
      state.pinFolders = Object.fromEntries(pinned.filter(pin => pin.folderId).map(pin => [pin.id, pin.folderId!]));
      savePrefs(state.prefs);
      saveFavorites(favoriteFolders);
      saveFavoritePeople(favoritePeople);
      saveFavoriteCategories(favoriteCategories);
      storePins(state);
      saveRoamingStamp(updated);
    },
    updatePrefs(state, action: PayloadAction<Partial<MailPrefs>>) {
      state.prefs = { ...state.prefs, ...action.payload };
      savePrefs(state.prefs);
    },
    composeMinimized(state, action: PayloadAction<boolean>) {
      if (state.compose) state.compose.minimized = action.payload;
    },
    draftParked(state, action: PayloadAction<OpenDraft>) {
      const known = state.openDrafts.find(draft => draft.draftId === action.payload.draftId);
      if (known) known.subject = action.payload.subject;
      else state.openDrafts.push(action.payload);
    },
    openDraftClosed(state, action: PayloadAction<string>) {
      state.openDrafts = state.openDrafts.filter(draft => draft.draftId !== action.payload);
    },
    composeClosed(state) {
      if (state.compose) createdDrafts.delete(state.compose.key);
      forgetUploads(state.compose);
      state.compose = null;
    },
    uploadsQueued(state, action: PayloadAction<{ key: number; uploads: ComposeUpload[] }>) {
      if (state.compose?.key === action.payload.key) state.compose.uploads.push(...action.payload.uploads);
    },
    attachmentsAdded(state, action: PayloadAction<AttachmentsAdded>) {
      if (state.compose?.key !== action.payload.key) return;
      const { attachments, added, uploaded } = action.payload;
      state.compose.initial.attachments = attachments || [...state.compose.initial.attachments, ...added];
      state.compose.uploads = state.compose.uploads.filter(u => !uploaded.includes(u.id));
    },
    uploadProgress(state, action: PayloadAction<{ id: string; progress: number }>) {
      const upload = state.compose?.uploads.find(u => u.id === action.payload.id);
      if (upload) upload.progress = action.payload.progress;
    },
    uploadFailed(state, action: PayloadAction<{ ids: string[]; error: string }>) {
      state.compose?.uploads.forEach(upload => {
        if (action.payload.ids.includes(upload.id)) upload.error = action.payload.error;
      });
    },
    uploadRetried(state, action: PayloadAction<string>) {
      const upload = state.compose?.uploads.find(u => u.id === action.payload);
      if (upload) {
        upload.progress = 0;
        delete upload.error;
      }
    },
    // Gives up on a failed upload
    uploadRemoved(state, action: PayloadAction<string>) {
      uploadFiles.delete(action.payload);
      if (state.compose) state.compose.uploads = state.compose.uploads.filter(u => u.id !== action.payload);
    },
    clearNewArrivals(state) {
      state.newArrivals = [];
    },
    clearRecentArrivals(state) {
      state.recentArrivals = [];
    },
    // Local update so the badge reacts immediately
    adjustUnreadCount(state, action: PayloadAction<{ folderId: string; delta: number }>) {
      folderLoadOutdated(state);
      state.folders = mapFolders(state.folders, f => f.id === action.payload.folderId ?
        { ...f, unreadItemCount: Math.max(0, (f.unreadItemCount || 0) + action.payload.delta) } : f);
    },
    deleteConfirmRequested(state, action: PayloadAction<DeleteRequest>) {
      state.deleteConfirm = action.payload;
    },
    deleteConfirmClosed(state) {
      state.deleteConfirm = null;
    },
    scheduleSendRejected(state) {
      state.scheduleSendUnsupported = true;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(loadFolders.pending, (state, action) => {
        state.foldersLoading = true;
        state.foldersError = undefined;
        state.foldersRequestId = action.meta.requestId;
        state.foldersOutdated = false;
      })
      .addCase(loadFolders.fulfilled, (state, action) => {
        // A newer load or a local change in between wins
        if (state.foldersOutdated || (state.foldersRequestId && state.foldersRequestId !== action.meta.requestId)) return;
        // Deeper levels are refreshed by the thunk; keep them where that failed
        state.folders = sortFolders(keepLoadedChildren(action.payload, state.folders));
        state.foldersLoading = false;
        state.foldersLoaded = true;
      })
      .addCase(loadFolders.rejected, (state, action) => {
        if (state.foldersRequestId && state.foldersRequestId !== action.meta.requestId) return;
        state.foldersLoading = false;
        state.foldersOutdated = false;
        // The tree on screen is still good when a refresh in the background fails
        if (action.meta.arg?.background && state.foldersLoaded) return;
        state.foldersError = action.payload || action.error.message;
      })
      .addCase(loadDetachedFolders.fulfilled, (state, action) => {
        Object.entries(action.payload).forEach(([id, folder]) => {
          if (folder) state.detachedFolders[id] = folder;
          else delete state.detachedFolders[id];
        });
        const gone = Object.keys(action.payload).filter(id => !action.payload[id]);
        if (gone.length) {
          state.favoriteFolders = state.favoriteFolders.filter(id => !gone.includes(id));
          saveFavorites(state.favoriteFolders);
        }
      })
      .addCase(loadChildFolders.fulfilled, (state, action) => {
        state.folders = mapFolders(state.folders, f => f.id === action.payload.parentId ?
          { ...f, childFolders: sortFolders(action.payload.folders) } : f);
      })
      .addCase(createFolder.fulfilled, (state, action) => {
        const { folder, parentId } = action.payload;
        folderLoadOutdated(state);
        if (parentId) {
          state.folders = mapFolders(state.folders, f => f.id === parentId ?
            { ...f, childFolderCount: (f.childFolderCount || 0) + 1, childFolders: sortFolders([...(f.childFolders || []).filter(c => c.id !== folder.id), folder]) } : f);
          if (!state.expandedFolders.includes(parentId)) {
            state.expandedFolders.push(parentId);
            saveExpanded(state.expandedFolders);
          }
        } else {
          state.folders = sortFolders([...state.folders, folder]);
        }
      })
      .addCase(renameFolder.fulfilled, (state, action) => {
        folderLoadOutdated(state);
        state.folders = sortFolders(mapFolders(state.folders, f => f.id === action.payload.id ? { ...f, displayName: action.payload.displayName } : f));
      })
      .addCase(deleteFolder.fulfilled, (state, action) => {
        folderLoadOutdated(state);
        // Subfolders go with it and keep their ids below Deleted Items
        const gone = new Set([action.payload, ...subtreeIds(findFolder(state.folders, action.payload))]);
        state.folders = removeFolder(state.folders, action.payload);
        gone.forEach(id => {
          delete state.detachedFolders[id];
          delete state.lists[listKey(id)];
          delete state.sync[id];
          delete state.folderSorts[id];
        });
        saveFolderSorts(state.folderSorts);
        state.favoriteFolders = state.favoriteFolders.filter(id => !gone.has(id));
        state.expandedFolders = state.expandedFolders.filter(id => !gone.has(id));
        saveFavorites(state.favoriteFolders);
        saveExpanded(state.expandedFolders);
      })
      .addCase(moveFolder.fulfilled, (state, action) => {
        const { id, destinationId } = action.meta.arg;
        const folder = findFolder(state.folders, id);
        if (!folder) return;
        folderLoadOutdated(state);
        const moved = { ...folder, id: action.payload.id || id, parentFolderId: action.payload.parentFolderId || destinationId };
        state.folders = removeFolder(state.folders, id);
        if (destinationId === ROOT_FOLDER) {
          state.folders = sortFolders([...state.folders, moved]);
          return;
        }
        // Children that were never loaded arrive when the target is expanded
        state.folders = mapFolders(state.folders, f => f.id !== destinationId ? f : {
          ...f,
          childFolderCount: (f.childFolderCount || 0) + 1,
          childFolders: f.childFolders?.length || !f.childFolderCount ? sortFolders([...(f.childFolders || []), moved]) : f.childFolders,
        });
      })
      .addCase(loadAllFolders.fulfilled, (state, action) => {
        const loaded = action.payload;
        if (Object.keys(loaded).length === 0) return;
        const attach = (list: ExtendedMailFolder[]): ExtendedMailFolder[] => list.map(f => {
          const children = (!f.childFolders?.length && loaded[f.id!]) || f.childFolders;
          return children ? { ...f, childFolders: sortFolders(attach(children)) } : f;
        });
        state.folders = attach(state.folders);
      })
      .addCase(markFolderRead.pending, (state, action) => {
        state.busyFolders.push(action.meta.arg);
      })
      .addCase(markFolderRead.rejected, (state, action) => {
        state.busyFolders = state.busyFolders.filter(id => id !== action.meta.arg);
      })
      .addCase(markFolderRead.fulfilled, (state, action) => {
        state.busyFolders = state.busyFolders.filter(id => id !== action.payload);
        folderLoadOutdated(state);
        state.folders = mapFolders(state.folders, f => f.id === action.payload ? { ...f, unreadItemCount: 0 } : f);
        // Search results and conversation members too, not only the folder's list
        Object.values(state.messages).forEach(m => { if (m.parentFolderId === action.payload) m.isRead = true; });
      })
      .addCase(emptyFolder.pending, (state, action) => {
        state.busyFolders.push(action.meta.arg);
      })
      .addCase(emptyFolder.rejected, (state, action) => {
        state.busyFolders = state.busyFolders.filter(id => id !== action.meta.arg);
      })
      .addCase(emptyFolder.fulfilled, (state, action) => {
        state.busyFolders = state.busyFolders.filter(id => id !== action.payload);
        const list = state.lists[listKey(action.payload)];
        if (list) {
          forgetMessages(state, [...list.ids, ...(list.pinnedIds || [])]);
          list.ids = [];
          list.pinnedIds = undefined;
          list.total = 0;
          list.nextLink = undefined;
        }
        // Subfolders are deleted along with the messages
        const emptied = new Set(subtreeIds(findFolder(state.folders, action.payload)));
        const pins = state.pinned.filter(id => emptied.has(state.pinFolders[id]));
        if (pins.length) {
          dropPins(state, pins);
          storePins(state);
        }
        state.folders = mapFolders(state.folders, f => f.id === action.payload ?
          { ...f, unreadItemCount: 0, totalItemCount: 0, childFolderCount: 0, childFolders: [] } : f);
      })
      .addCase(loadMessages.pending, (state, action) => {
        const key = listKey(action.meta.arg.folderId, action.meta.arg.search);
        const existing = state.lists[key];
        const list = existing || emptyList(key, action.meta.arg.folderId, action.meta.arg.search, action.meta.arg.filter || "all",
          action.meta.arg.sort || storedSort(state, action.meta.arg) || DEFAULT_SORT);
        const { filter, inference, sort } = list;
        if (action.meta.arg.filter) list.filter = action.meta.arg.filter;
        if (action.meta.arg.inference !== undefined) list.inference = action.meta.arg.inference ?? undefined;
        if (action.meta.arg.sort) list.sort = action.meta.arg.sort;
        list.sort = effectiveSort(list);
        // A different view: its rows replace the shown ones, don't keep those meanwhile
        if (filter !== list.filter || inference !== list.inference || !sameSort(sort, list.sort)) clearRows(state, list);
        list.loading = true;
        list.error = undefined;
        list.loadMoreError = undefined;
        list.requestId = action.meta.requestId;
        state.lists[key] = list;
      })
      .addCase(loadMessages.fulfilled, (state, action) => {
        const list = state.lists[action.payload.key];
        // Drop results of a superseded request
        if (!list || list.requestId !== action.meta.requestId) return;
        const removed = new Set(state.removedIds);
        const messages = action.payload.messages.filter(m => m.id && !removed.has(m.id));
        mergeMessages(state, messages);
        const shown = new Set([...list.ids, ...(list.pinnedIds || [])]);
        list.ids = messages.map(m => m.id!);
        list.pinnedIds = applyPinLookup(state, list, action.payload.pins);
        list.nextLink = action.payload.nextLink;
        list.total = action.payload.total;
        list.loading = false;
        list.loadingMore = false;
        list.loaded = true;
        list.checkedAt = Date.now();
        // Only rows this reload dropped lose their check mark, other lists keep theirs
        const kept = new Set([...list.ids, ...list.pinnedIds]);
        state.selection = state.selection.filter(id => !shown.has(id) || kept.has(id));
      })
      .addCase(loadMessages.rejected, (state, action) => {
        const list = state.lists[listKey(action.meta.arg.folderId, action.meta.arg.search)];
        if (list && list.requestId === action.meta.requestId) {
          list.loading = false;
          // Cancelled because the view moved on, the next visit loads again
          if (action.meta.aborted) return;
          list.loaded = true;
          list.error = action.payload || action.error.message;
        }
      })
      .addCase(loadMoreMessages.pending, (state, action) => {
        const list = state.lists[action.meta.arg];
        if (list) {
          list.loadingMore = true;
          list.loadMoreError = undefined;
        }
      })
      .addCase(loadMoreMessages.fulfilled, (state, action) => {
        const list = state.lists[action.payload.key];
        if (!list) return;
        list.loadingMore = false;
        if (list.requestId !== action.payload.requestId) return;
        // Messages removed while the page was loading stay out
        const removed = new Set(state.removedIds);
        const messages = action.payload.messages.filter(m => m.id && !removed.has(m.id));
        mergeMessages(state, messages);
        const known = new Set(list.ids);
        messages.forEach(m => { if (!known.has(m.id!)) list.ids.push(m.id!); });
        // Removals and insertions during the request shifted the offset too
        list.nextLink = shiftNextLink(action.payload.nextLink, skipOf(list.nextLink) - skipOf(action.payload.requested));
      })
      .addCase(loadMoreMessages.rejected, (state, action) => {
        const list = state.lists[action.meta.arg];
        if (list) {
          list.loadingMore = false;
          // Stops the list from asking again until the user retries
          list.loadMoreError = action.payload || action.error.message || "Error";
        }
      })
      .addCase(revalidateList.pending, (state, action) => {
        const list = state.lists[action.meta.arg];
        if (list) list.refreshing = true;
      })
      .addCase(revalidateList.rejected, (state, action) => {
        const list = state.lists[action.meta.arg];
        if (list) list.refreshing = false;
      })
      .addCase(revalidateList.fulfilled, (state, action) => {
        const list = state.lists[action.payload.key];
        if (!list) return;
        list.refreshing = false;
        // Reloaded meanwhile, that result is newer
        if (list.loading || list.requestId !== action.payload.requestId) return;
        list.checkedAt = Date.now();
        const removed = new Set(state.removedIds);
        const messages = action.payload.messages.filter(m => m.id && !removed.has(m.id));
        mergeMessages(state, messages);
        const shown = [...list.ids];
        const fresh = messages.map(m => m.id!);
        // Rows a sync inserted while the page was loading are not on it yet
        const expected = new Set([...action.payload.known, ...fresh]);
        const late = list.ids.filter(id => !expected.has(id));
        if (late.length) list.ids = list.ids.filter(id => expected.has(id));
        const missing = reconcileFirstPage(list, fresh, action.payload.nextLink);
        if (late.length) list.ids = list.sort.direction === "desc" ? [...late, ...list.ids] : [...list.ids, ...late];
        if (action.payload.total !== undefined) list.total = action.payload.total;
        const kept = new Set(list.ids);
        const dropped = new Set(shown.filter(id => !kept.has(id)));
        state.selection = state.selection.filter(id => !dropped.has(id));
        // Ids change on move, so a message missing from its plain date-sorted folder is gone.
        // In other views it may just no longer match or sort elsewhere.
        if (missing.length && list.filter === "all" && !list.inference && list.sort.field === "receivedDateTime") {
          forgetMessages(state, missing);
        }
      })
      .addCase(syncFolder.pending, (state, action) => {
        state.sync[action.meta.arg] = { ...state.sync[action.meta.arg], syncing: true };
      })
      .addCase(syncFolder.rejected, (state, action) => {
        if (state.sync[action.meta.arg]) state.sync[action.meta.arg].syncing = false;
      })
      .addCase(syncFolder.fulfilled, (state, action) => {
        const { folderId, changed, removed, arrivals, deltaLink, initial } = action.payload;
        state.sync[folderId] = { deltaLink, since: Date.now(), syncing: false };
        state.lastSync = Date.now();
        if (initial) return;
        const removedIds = new Set(state.removedIds);
        const added = action.payload.added.filter(m => !removedIds.has(m.id!));
        mergeMessages(state, [...added, ...changed]);
        if (removed.length) forgetMessages(state, removed);
        const list = state.lists[listKey(folderId)];
        if (list?.loaded && !list.loading) {
          const delta = applySyncToList(state, list, added, changed);
          if (list.total !== undefined) list.total = Math.max(0, list.total + delta);
        }
        const fresh = arrivals.filter(id => !state.newArrivals.includes(id) && !removedIds.has(id));
        state.newArrivals.push(...fresh);
        state.recentArrivals = [...[...fresh].reverse(), ...state.recentArrivals.filter(id => !fresh.includes(id))].slice(0, MAX_RECENT_ARRIVALS);
      })
      .addCase(loadMessageDetails.pending, (state, action) => {
        state.loadingDetails[action.meta.arg] = true;
        delete state.detailsError[action.meta.arg];
      })
      .addCase(loadMessageDetails.fulfilled, (state, action) => {
        delete state.loadingDetails[action.meta.arg];
        if (action.payload.id) {
          state.messages[action.payload.id] = { ...state.messages[action.payload.id], ...action.payload };
          state.loadedDetails[action.payload.id] = true;
        }
      })
      .addCase(loadMessageDetails.rejected, (state, action) => {
        delete state.loadingDetails[action.meta.arg];
        state.detailsError[action.meta.arg] = action.payload || action.error.message || "Error";
      })
      .addCase(loadConversation.pending, (state, action) => {
        state.conversations[action.meta.arg] = { loading: true, loaded: Boolean(state.conversations[action.meta.arg]?.loaded) };
      })
      .addCase(loadConversation.fulfilled, (state, action) => {
        mergeMessages(state, action.payload);
        state.conversations[action.meta.arg] = { loading: false, loaded: true };
      })
      .addCase(loadConversation.rejected, (state, action) => {
        state.conversations[action.meta.arg] = { loading: false, loaded: true, error: action.payload || action.error.message };
      })
      .addCase(loadCategories.fulfilled, (state, action) => {
        state.categories = action.payload;
        state.categoriesLoaded = true;
      })
      .addCase(createCategory.fulfilled, (state, action) => {
        state.categories.push(action.payload);
      })
      .addCase(updateCategory.fulfilled, (state, action) => {
        state.categories = state.categories.map(c => c.id === action.payload.id ? action.payload : c);
      })
      .addCase(deleteCategory.fulfilled, (state, action) => {
        state.categories = state.categories.filter(c => c.id !== action.payload);
      })
      .addCase(createComposeState.pending, (state, action) => {
        state.compose = { key: Date.now(), mode: action.meta.arg.mode, status: "creating", initial: emptyDraft(), uploads: [], minimized: false, requestId: action.meta.requestId };
      })
      .addCase(createComposeState.fulfilled, (state, action) => {
        // Ignore the result when the compose was closed or replaced meanwhile
        if (state.compose?.requestId !== action.meta.requestId) return;
        state.compose = { ...action.payload, requestId: action.meta.requestId };
        state.openDrafts = state.openDrafts.filter(draft => draft.draftId !== action.payload.draftId);
      })
      .addCase(createComposeState.rejected, (state, action) => {
        if (state.compose?.requestId === action.meta.requestId) state.compose = null;
        // A draft that cannot be opened any more, e.g. sent from elsewhere
        const { mode, originalId } = action.meta.arg;
        if (mode === "draft") state.openDrafts = state.openDrafts.filter(draft => draft.draftId !== originalId);
      })
      .addCase(saveDraft.pending, (state, action) => {
        if (!state.compose) return;
        // Saving as part of sending must keep the compose busy
        if (state.compose.status !== "sending") state.compose.status = "saving";
        // Right away: a form that is mounted again must not start from older text
        Object.assign(state.compose.initial, action.meta.arg.patch);
      })
      .addCase(saveDraft.fulfilled, (state, action) => {
        if (state.compose && state.compose.key === action.payload.key) {
          state.compose.draftId = action.payload.draftId;
          if (state.compose.status === "saving") state.compose.status = "ready";
          state.compose.lastSaved = Date.now();
        }
      })
      .addCase(saveDraft.rejected, (state, action) => {
        if (state.compose) {
          if (state.compose.status === "saving") state.compose.status = "ready";
          state.compose.error = action.payload;
        }
      })
      .addCase(removeDraftAttachment.fulfilled, (state, action) => {
        if (state.compose && state.compose.key === action.payload.key) {
          state.compose.initial.attachments = state.compose.initial.attachments.filter(a => a.id !== action.payload.attachmentId);
        }
      })
      .addCase(sendCompose.pending, state => { if (state.compose) state.compose.status = "sending"; })
      .addCase(sendCompose.fulfilled, (state, action) => {
        if (state.compose?.key === action.payload) {
          forgetUploads(state.compose);
          state.compose = null;
        }
        // The sent message may belong to an open conversation: reload it
        Object.values(state.conversations).forEach(c => { c.loaded = false; });
      })
      .addCase(sendCompose.rejected, (state, action) => {
        if (state.compose) { state.compose.status = "ready"; state.compose.error = action.payload; }
      })
      .addCase(discardCompose.fulfilled, (state, action) => {
        if (state.compose?.key === action.payload || action.payload === -1) {
          forgetUploads(state.compose);
          state.compose = null;
        }
      });
  },
});

export const {
  messagesReceived, messagesPatched, messagesRemoved, messagesMoved, listsInvalidated, messagesRestored, setSelection, toggleSelection, clearSelection,
  setListFilter, setListSort, clearSearchLists, togglePinned, toggleFolderExpanded, toggleFavoriteFolder, moveFavoriteFolder,
  updatePrefs, toggleFavoritePerson, toggleFavoriteCategory, roamingApplied, composeMinimized, composeClosed, openDraftClosed, uploadRemoved, clearNewArrivals, clearRecentArrivals, adjustUnreadCount, deleteConfirmRequested, deleteConfirmClosed,
} = mailSlice.actions;

export default mailSlice.reducer;
