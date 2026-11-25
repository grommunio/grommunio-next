// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { MailFolder } from "microsoft-graph";
import { ApiError, batch, BatchRequest, del, get, getAll, getNextPage, getPage, patch, post, ReadOptions } from "./graph";
import { ExtendedMailFolder, WELL_KNOWN_FOLDERS, WellKnownFolderName } from "../types/messages";

// Outlook hides these while they are empty
const SYSTEM_FOLDERS = ["syncissues", "conflicts", "localfailures", "serverfailures"];

const FOLDER_SELECT = ["id", "displayName", "parentFolderId", "childFolderCount", "unreadItemCount", "totalItemCount", "isHidden"];

// Graph pages expanded childFolders at this size
const EXPAND_PAGE_SIZE = 10;
const CHILDREN_NEXT_LINK = "childFolders@odata.nextLink";

type FolderIds = { wellKnown: Record<string, WellKnownFolderName>; system: Set<string> };

// Folders missing in the mailbox, like archive, are left out
async function resolveFolderIds(): Promise<FolderIds> {
  const responses = await batch<MailFolder>([...WELL_KNOWN_FOLDERS, ...SYSTEM_FOLDERS].map(name => ({
    id: name,
    method: "GET",
    url: `/me/mailFolders/${name}?$select=id`,
  })));
  const result: FolderIds = { wellKnown: {}, system: new Set() };
  responses.forEach(response => {
    if (response.status !== 200 || !response.body?.id) return;
    if (SYSTEM_FOLDERS.includes(response.id)) result.system.add(response.body.id);
    else result.wellKnown[response.body.id] = response.id as WellKnownFolderName;
  });
  return result;
}

// Named property on the inbox that carries settings shared between browsers
const ROAMING_PROPERTY = "String {7c2b6c0e-5d0b-4f3a-9c57-2f1b8e4a6d93} Name GrommunioNextMailSettings";

export async function getRoamingSettings(): Promise<string | null> {
  const folder = await get<MailFolder>("/me/mailFolders/inbox", {
    select: ["id"],
    expand: `singleValueExtendedProperties($filter=id eq '${ROAMING_PROPERTY}')`,
    background: true,
  });
  return folder.singleValueExtendedProperties?.[0]?.value ?? null;
}

export async function setRoamingSettings(value: string): Promise<void> {
  await patch("/me/mailFolders/inbox", { singleValueExtendedProperties: [{ id: ROAMING_PROPERTY, value }] });
}

export async function getWellKnownFolderIds(): Promise<Record<string, WellKnownFolderName>> {
  return (await resolveFolderIds()).wellKnown;
}

// Remembered for child folder requests, they don't resolve the names again
let known: FolderIds = { wellKnown: {}, system: new Set() };

function decorate(folders: MailFolder[], wellKnown: Record<string, WellKnownFolderName>): ExtendedMailFolder[] {
  return folders.map(folder => ({
    ...folder,
    wellKnownName: (folder.id && wellKnown[folder.id]) || "custom",
    childFolders: folder.childFolders ? decorate(folder.childFolders, wellKnown) : folder.childFolders,
  }));
}

// Outbox, Scheduled and the sync issue folders only show up while they hold something
export function hideEmptySystemFolders(folders: ExtendedMailFolder[], system: ReadonlySet<string>): ExtendedMailFolder[] {
  const result: ExtendedMailFolder[] = [];
  folders.forEach(folder => {
    const children = folder.childFolders ? hideEmptySystemFolders(folder.childFolders, system) : folder.childFolders;
    const hideable = folder.wellKnownName === "outbox" || folder.wellKnownName === "scheduled" || system.has(folder.id!);
    if (hideable && !folder.totalItemCount && !children?.length) return;
    const hidden = (folder.childFolders?.length || 0) - (children?.length || 0);
    result.push(hidden ? { ...folder, childFolders: children, childFolderCount: Math.max(0, (folder.childFolderCount || 0) - hidden) } : folder);
  });
  return result;
}

const isTruncated = (folder: MailFolder) => {
  const loaded = folder.childFolders?.length || 0;
  return Boolean((folder as Record<string, unknown>)[CHILDREN_NEXT_LINK]) ||
    (loaded >= EXPAND_PAGE_SIZE && loaded < (folder.childFolderCount || 0));
};

// The next link of an expanded list is not followed by the SDK: fetch those lists in full
async function completeChildFolders(folders: MailFolder[], options?: ReadOptions): Promise<MailFolder[]> {
  return Promise.all(folders.map(async folder => {
    if (!isTruncated(folder)) return folder;
    const complete: MailFolder & Record<string, unknown> = {
      ...folder,
      childFolders: await getAll<MailFolder>(`/me/mailFolders/${folder.id}/childFolders`, { select: FOLDER_SELECT, top: 100, ...options }),
    };
    delete complete[CHILDREN_NEXT_LINK];
    return complete;
  }));
}

// Graph expands the first level, deeper ones load via getChildFolders()
export async function getMailFolders(options?: ReadOptions): Promise<{ value: ExtendedMailFolder[]; count: number }> {
  const [folders, ids] = await Promise.all([
    getAll<MailFolder>("/me/mailFolders", {
      select: FOLDER_SELECT,
      expand: `childFolders($select=${FOLDER_SELECT.join(",")})`,
      top: 100,
      ...options,
    }).then(list => completeChildFolders(list, options)),
    resolveFolderIds(),
  ]);
  known = ids;
  const decorated = hideEmptySystemFolders(decorate(folders, ids.wellKnown), ids.system);
  const count = decorated.reduce((sum, folder) => sum + (folder.totalItemCount || 0), 0);
  return { value: decorated, count };
}

export async function getChildFolders(parentFolderId: string, options?: ReadOptions): Promise<ExtendedMailFolder[]> {
  const folders = await getAll<MailFolder>(`/me/mailFolders/${parentFolderId}/childFolders`, {
    select: FOLDER_SELECT,
    expand: `childFolders($select=${FOLDER_SELECT.join(",")})`,
    top: 100,
    ...options,
  }).then(list => completeChildFolders(list, options));
  return hideEmptySystemFolders(decorate(folders, known.wellKnown), known.system);
}

// Folders outside the loaded tree, like favorites in a collapsed branch. null: the folder is gone
export async function getFoldersById(ids: string[]): Promise<Record<string, ExtendedMailFolder | null>> {
  const responses = await batch<MailFolder>(ids.map((id, i) => ({
    id: String(i),
    method: "GET",
    url: `/me/mailFolders/${id}?$select=${FOLDER_SELECT.join(",")}`,
  })));
  const result: Record<string, ExtendedMailFolder | null> = {};
  responses.forEach((response, i) => {
    if (response.status === 200 && response.body?.id) result[ids[i]] = { ...response.body, wellKnownName: "custom", childFolders: undefined };
    else if (response.status === 404) result[ids[i]] = null;
  });
  return result;
}

export async function getMailFolder(folderId: string): Promise<MailFolder> {
  return get<MailFolder>(`/me/mailFolders/${folderId}`, { select: FOLDER_SELECT });
}

export async function postMailFolder(folder: MailFolder, parentFolderId?: string): Promise<ExtendedMailFolder> {
  const created = await post<MailFolder>(
    "/me/mailFolders" + (parentFolderId ? `/${parentFolderId}/childFolders` : ""),
    { displayName: folder.displayName, isHidden: false },
  );
  return { ...created, wellKnownName: "custom", childFolders: [] };
}

export async function renameMailFolder(folderId: string, displayName: string): Promise<MailFolder> {
  return patch<MailFolder>(`/me/mailFolders/${folderId}`, { displayName });
}

export async function deleteMailFolder(folderId: string): Promise<void> {
  return del(`/me/mailFolders/${folderId}`);
}

export async function moveMailFolder(folderId: string, destinationId: string): Promise<MailFolder> {
  return post<MailFolder>(`/me/mailFolders/${folderId}/move`, { destinationId });
}

async function collectMessageIds(folderId: string, filter?: string, limit = 2000): Promise<string[]> {
  // Paged by hand: stopping at the limit is intended here, the caller comes back for the rest
  let page = await getPage<{ id: string }>(`/me/mailFolders/${folderId}/messages`, { select: "id", filter, top: 500 });
  const ids = page.value.map(m => m.id);
  while (page.nextLink && ids.length < limit) {
    page = await getNextPage<{ id: string }>(page.nextLink);
    ids.push(...page.value.map(m => m.id));
  }
  return ids.slice(0, limit);
}

const RETRYABLE = new Set([429, 503, 504]);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Retries throttled items once after Retry-After, returns the failure count
async function runBatch(requests: BatchRequest[]): Promise<number> {
  const responses = await batch(requests);
  const retry = responses.filter(r => RETRYABLE.has(r.status));
  // 404 means already gone
  const isFailure = (status: number) => status >= 400 && status !== 404;
  let failed = responses.filter(r => isFailure(r.status) && !RETRYABLE.has(r.status)).length;
  if (retry.length) {
    const after = Math.max(...retry.map(r => Number(r.headers?.["Retry-After"] ?? r.headers?.["retry-after"]) || 1));
    await sleep(Math.min(after, 10) * 1000);
    const ids = new Set(retry.map(r => r.id));
    const second = await batch(requests.filter(r => ids.has(r.id)));
    failed += second.filter(r => isFailure(r.status)).length;
  }
  return failed;
}

// t("Some messages could not be processed")
// Rounds of 2000 ids. Each round has to shrink the match set or we give up.
async function forAllMessages(folderId: string, filter: string | undefined, toRequest: (id: string, i: number) => BatchRequest): Promise<number> {
  let done = 0;
  let previous = new Set<string>();
  for (let round = 0; round < 100; round++) {
    const ids = await collectMessageIds(folderId, filter);
    // Stop when nothing matches any more, or the same items keep coming back
    if (ids.length === 0 || ids.every(id => previous.has(id))) return done;
    previous = new Set(ids);
    const failed = await runBatch(ids.map((id, i) => toRequest(id, i)));
    done += ids.length - failed;
    if (failed > 0) {
      throw new ApiError("Some messages could not be processed", 0, "PartialFailure");
    }
  }
  return done;
}

export async function markFolderAsRead(folderId: string): Promise<number> {
  return forAllMessages(folderId, "isRead eq false", (id, i) => ({
    id: String(i),
    method: "PATCH",
    url: `/me/messages/${id}`,
    body: { isRead: true },
  }));
}

// Deleted Items gets purged, anything else is moved there first
export async function emptyFolder(folderId: string, permanent: boolean): Promise<number> {
  const done = await deleteAllMessages(folderId, permanent);
  const children = await getAll<{ id: string }>(`/me/mailFolders/${folderId}/childFolders`, { select: "id", top: 100 });
  if (children.length) {
    const failed = await runBatch(children.map((child, i) => ({ id: String(i), method: "DELETE" as const, url: `/me/mailFolders/${child.id}` })));
    if (failed > 0) throw new ApiError("Some messages could not be processed", 0, "PartialFailure");
  }
  return done;
}

function deleteAllMessages(folderId: string, permanent: boolean): Promise<number> {
  return forAllMessages(folderId, undefined, (id, i) => permanent ? ({
    id: String(i),
    method: "DELETE" as const,
    url: `/me/messages/${id}`,
  }) : ({
    id: String(i),
    method: "POST" as const,
    url: `/me/messages/${id}/move`,
    body: { destinationId: "deleteditems" },
  }));
}
