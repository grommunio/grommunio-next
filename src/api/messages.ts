// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { PageCollection } from "@microsoft/microsoft-graph-client";
import {
  Attachment, EmailAddress, EventMessage, FileAttachment, ItemAttachment, LinkedResource, Message, OutlookCategory, TodoTask, TodoTaskList,
} from "microsoft-graph";
import { fileToBase64 } from "../utils";
import { getFileContent } from "./fileContent";
import { MessageCategory, MessageListParams, SENSITIVITY_PROPERTY } from "../types/messages";
import { timeZoneHeaders } from "./calendar";
import { ApiError, batch, BatchRequest, BatchResponse, client, del, get, getAll, getBlob, getNextPage, getPage, normalizeError, odataString, Page, patch, post, putChunk, quoteSearch, ReadOptions, request, schedule, uploadTarget } from "./graph";

// A tall window in compact density shows more than 25 rows
export const MESSAGE_PAGE_SIZE = 50;

// List view only, the body is loaded on demand
export const MESSAGE_LIST_SELECT = [
  "id", "subject", "bodyPreview", "from", "sender", "toRecipients", "ccRecipients",
  "receivedDateTime", "sentDateTime", "isRead", "isDraft", "hasAttachments", "importance",
  "flag", "categories", "conversationId", "conversationIndex", "parentFolderId", "webLink",
  "inferenceClassification", "lastModifiedDateTime", "internetMessageId",
];

export const MESSAGE_DETAIL_SELECT = [
  ...MESSAGE_LIST_SELECT,
  "body", "uniqueBody", "bccRecipients", "replyTo", "isDeliveryReceiptRequested", "isReadReceiptRequested",
  "internetMessageHeaders",
];

const HTML_BODY_HEADER = { Prefer: 'outlook.body-content-type="html"' };

// The days in a search text (received>=2024-01-01) are days of this zone
const searchHeaders = () => timeZoneHeaders(Intl.DateTimeFormat().resolvedOptions().timeZone);
const isSearchLink = (link: string) => /[?&](\$|%24)search=/i.test(link);

const SENSITIVITY_EXPAND = `singleValueExtendedProperties($filter=id eq '${SENSITIVITY_PROPERTY}')`;

export async function getMessagesPage(folderId = "inbox", params: MessageListParams = {}, options?: ReadOptions): Promise<Page<Message>> {
  const { filter, search, orderby, skip, top } = params;
  if (search) {
    // $search cannot be combined with $orderby, $skip or $count
    return getPage<Message>(`/me/mailFolders/${folderId}/messages`, {
      select: MESSAGE_LIST_SELECT,
      search: quoteSearch(search),
      top: top ?? MESSAGE_PAGE_SIZE,
      headers: searchHeaders(),
      ...options,
    });
  }
  return getPage<Message>(`/me/mailFolders/${folderId}/messages`, {
    select: MESSAGE_LIST_SELECT,
    filter,
    orderby: orderby || "receivedDateTime desc",
    skip,
    top: top ?? MESSAGE_PAGE_SIZE,
    count: true,
    ...options,
  });
}

export async function searchMessages(search: string, top = MESSAGE_PAGE_SIZE, options?: ReadOptions): Promise<Page<Message>> {
  return getPage<Message>("/me/messages", {
    select: MESSAGE_LIST_SELECT,
    search: quoteSearch(search),
    top,
    headers: searchHeaders(),
    ...options,
  });
}

// Unsorted: some backends reject $orderby with this filter
export async function getConversationMessages(conversationId: string, limit = 250): Promise<Message[]> {
  return getAll<Message>("/me/messages", {
    select: MESSAGE_LIST_SELECT,
    filter: `conversationId eq ${odataString(conversationId)}`,
    top: 50,
  }, limit);
}

// Everything a sender has in a folder, ids and dates only
// Paged to the end, a sweep must not leave part of them behind. The limit only guards against endless paging.
export async function getSenderMessages(folderId: string, address: string, limit = 20000): Promise<Message[]> {
  let page = await getPage<Message>(`/me/mailFolders/${folderId}/messages`, {
    select: ["id", "receivedDateTime", "parentFolderId"],
    filter: `from/emailAddress/address eq ${odataString(address)}`,
    top: 500,
  });
  const messages = [...page.value];
  while (page.nextLink && messages.length < limit) {
    page = await getNextPage<Message>(page.nextLink);
    messages.push(...page.value);
  }
  return messages;
}

export async function getMessagesNextPage(nextLink: string): Promise<Page<Message>> {
  return getNextPage<Message>(nextLink, isSearchLink(nextLink) ? searchHeaders() : undefined);
}

/** @deprecated kept for the old message list, use getMessagesPage */
export async function getUserMessages(folderid = 'inbox', params: MessageListParams = {}): Promise<PageCollection> {
  const page = await getMessagesPage(folderid, params);
  return { value: page.value, "@odata.count": page.count, "@odata.nextLink": page.nextLink };
}

const EVENT_MESSAGE_PROPERTIES = ["meetingMessageType", "startDateTime", "endDateTime", "location", "isAllDay", "type", "recurrence", "isOutOfDate"] as const;

export function isEventMessage(message: Message): boolean {
  return ((message as { "@odata.type"?: string })["@odata.type"] || "").startsWith("#microsoft.graph.eventMessage");
}

// $select only takes base message properties, the meeting ones need a second, unselected request
export async function getMessage(id: string): Promise<Message> {
  const message = await get<Message>(`/me/messages/${id}`, { select: MESSAGE_DETAIL_SELECT, headers: HTML_BODY_HEADER });
  if (!isEventMessage(message)) return message;
  const full = await get<EventMessage>(`/me/messages/${id}`).catch(() => null);
  if (!full) return message;
  const meeting: Partial<EventMessage> = {};
  EVENT_MESSAGE_PROPERTIES.forEach(key => {
    if (full[key] !== undefined) (meeting as Record<string, unknown>)[key] = full[key];
  });
  return { ...message, ...meeting };
}

// A draft to go on writing: the body in the format it was saved in, and its sensitivity
export async function getDraft(id: string): Promise<Message> {
  try {
    return await get<Message>(`/me/messages/${id}`, { select: MESSAGE_DETAIL_SELECT, expand: SENSITIVITY_EXPAND });
  } catch (err) {
    // Not every server expands extended properties
    if (!(err instanceof ApiError) || err.status !== 400) throw err;
    return get<Message>(`/me/messages/${id}`, { select: MESSAGE_DETAIL_SELECT });
  }
}

export async function getMessageSource(id: string): Promise<string> {
  try {
    const response = await schedule(() => client().api(`/me/messages/${id}/$value`).responseType("text" as any).get());
    return typeof response === "string" ? response : String(response);
  } catch (err) {
    throw normalizeError(err);
  }
}

// Binary, reading the MIME as text would damage 8-bit parts
export async function getMessageMime(id: string): Promise<Blob> {
  return getBlob(`/me/messages/${id}/$value`);
}

export type DeltaResult = {
  value: Message[];
  removed: string[];
  deltaLink?: string;
  // Delta link expired and sync restarted, changes in between are unknown
  reset?: boolean;
};

// Graph answers an expired sync state with 410 or 400 SyncStateInvalid
const isExpiredSyncState = (err: unknown) =>
  err instanceof ApiError && (err.status === 410 || err.code === "SyncStateNotFound" || err.code === "SyncStateInvalid");

// Polled, so it must not hold up what the user asked for
const POLLING: ReadOptions = { background: true };

// Without a delta link the first call returns the whole folder
export async function getMessagesDelta(folderId: string, deltaLink?: string, top = 50): Promise<DeltaResult> {
  const value: Message[] = [];
  const removed: string[] = [];
  let page: Page<Message>;
  // The links carry no page size, without it the server falls back to its default
  const headers = { Prefer: `odata.maxpagesize=${top}` };
  if (deltaLink) {
    try {
      page = await getNextPage<Message>(deltaLink, headers, POLLING);
    } catch (err) {
      if (!isExpiredSyncState(err)) throw err;
      // Start over, the full folder content is not a change set
      const fresh = await getMessagesDelta(folderId, undefined, top);
      return { value: [], removed: [], deltaLink: fresh.deltaLink, reset: true };
    }
  } else {
    // Only recent mail, else the first round enumerates the whole folder
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    page = await getPage<Message>(`/me/mailFolders/${folderId}/messages/delta`, {
      select: MESSAGE_LIST_SELECT,
      filter: `receivedDateTime ge ${since}`,
      top,
      headers,
      ...POLLING,
    });
  }
  for (;;) {
    page.value.forEach((message: any) => {
      if (message["@removed"]) {
        removed.push(message.id);
      } else {
        value.push(message);
      }
    });
    if (page.nextLink) {
      page = await getNextPage<Message>(page.nextLink, headers, POLLING);
      continue;
    }
    return { value, removed, deltaLink: page.deltaLink };
  }
}

export async function createDraft(message: Message): Promise<Message> {
  return post<Message>("/me/messages", message);
}

export async function updateDraft(id: string, message: Partial<Message>): Promise<Message> {
  return patch<Message>(`/me/messages/${id}`, message);
}

export async function sendDraft(id: string): Promise<void> {
  await post(`/me/messages/${id}/send`);
}

// PidTagDeferredSendTime: the sent message waits in the outbox until then
const DEFERRED_SEND_TIME = "SystemTime 0x3FEF";

export async function setDeferredSendTime(id: string, sendAt: string): Promise<void> {
  await patch(`/me/messages/${id}`, { singleValueExtendedProperties: [{ id: DEFERRED_SEND_TIME, value: sendAt }] });
}

// A draft keeps the time through a failed send and a move out of the outbox
export async function clearDeferredSendTime(id: string): Promise<void> {
  await patch(`/me/messages/${id}`, { singleValueExtendedProperties: [{ id: DEFERRED_SEND_TIME, value: null }] });
}

export async function sendMail(message: Message, saveToSentItems = true): Promise<void> {
  await post("/me/sendMail", { message, saveToSentItems });
}

// A To Do task in the default list that links back to the message. webUrl is
// where the message opens, for a server that has no page of its own for it.
export async function createTaskFromMessage(message: Message, webUrl: string | null | undefined = message.webLink): Promise<TodoTask> {
  const lists = await getAll<TodoTaskList>("/me/todo/lists", { top: 100 });
  const list = lists.find(l => l.wellknownListName === "defaultList") || lists[0];
  if (!list?.id) throw new Error("No task list");
  const base = `/me/todo/lists/${list.id}/tasks`;
  const task = await post<TodoTask>(base, {
    title: message.subject || message.bodyPreview?.slice(0, 80) || "",
    body: { contentType: "text", content: message.bodyPreview || "" },
    importance: message.importance || "normal",
  });
  if (webUrl || message.id) {
    // The task is there either way, the link is a convenience
    await post<LinkedResource>(`${base}/${task.id}/linkedResources`, {
      ...(webUrl ? { webUrl } : {}), applicationName: "Mail", displayName: message.subject || "", externalId: message.id,
    }).catch(() => undefined);
  }
  return task;
}

export async function createReply(id: string, replyAll: boolean, comment?: string): Promise<Message> {
  const draft = await post<Message>(`/me/messages/${id}/${replyAll ? "createReplyAll" : "createReply"}`, comment ? { comment } : undefined);
  return getMessage(draft.id!);
}

export async function createForward(id: string, comment?: string): Promise<Message> {
  const draft = await post<Message>(`/me/messages/${id}/createForward`, comment ? { comment } : undefined);
  return getMessage(draft.id!);
}

/** @deprecated use createDraft/sendMail; kept for the old compose view */
export async function postMessage(message: Message, send: boolean, filelist?: FileList | File[] | []): Promise<Message> {
  const files = Array.from(filelist || []);
  const attachments: Attachment[] = [];

  for(let i = 0; i < files.length; i++) {
    const attachmentData = {
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: files[i].name,
      contentType: files[i].type || undefined,
      contentBytes: (await fileToBase64(files[i])).split("base64,")[1],
    }
    attachments.push(attachmentData);
  }

  const finalMessage: Message = {
    ...message,
    hasAttachments: attachments.length > 0,
    attachments: attachments.length > 0 ? attachments : undefined,
  }

  return post('/me/' + (send ? 'sendMail' : 'messages'), send ? { message: finalMessage } : finalMessage);
}

export async function patchMessage(message: Message, specificProps?: Partial<Message>): Promise<Message> {
  return patch<Message>('/me/messages/' + message.id, specificProps || message);
}

const RETRYABLE = new Set([429, 503, 504]);
const MAX_RETRIES = 3;
const BATCH_SIZE = 20;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function retryAfter(headers?: Record<string, string>): number {
  const value = headers && Object.entries(headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
  const seconds = Number(value);
  return value !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds : 1;
}

// A failed chunk only marks its own requests failed (status 0).
// 429/503/504 get retried after Retry-After.
export async function messageBatch<T = any>(requests: BatchRequest[]): Promise<BatchResponse<T>[]> {
  const results = new Map<string, BatchResponse<T>>();
  let pending = requests;
  let wait = 0;
  for (let attempt = 0; pending.length && attempt <= MAX_RETRIES; attempt++) {
    if (attempt) await sleep(Math.min(wait, 10) * 1000);
    const retry: BatchRequest[] = [];
    wait = 0;
    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
      const chunk = pending.slice(i, i + BATCH_SIZE);
      try {
        const responses = await batch<T>(chunk);
        const byId = new Map(responses.map(r => [r.id, r]));
        chunk.forEach(request => {
          const response = byId.get(request.id) || { id: request.id, status: 0 };
          results.set(request.id, response);
          if (RETRYABLE.has(response.status)) {
            retry.push(request);
            wait = Math.max(wait, retryAfter(response.headers));
          }
        });
      } catch (err) {
        chunk.forEach(request => results.set(request.id, { id: request.id, status: 0 }));
        if (err instanceof ApiError && RETRYABLE.has(err.status)) {
          retry.push(...chunk);
          wait = Math.max(wait, 1);
        }
      }
    }
    pending = retry;
  }
  return requests.map(r => results.get(r.id) || { id: r.id, status: 0 });
}

export async function patchMessages(ids: string[], props: Partial<Message>): Promise<BatchResponse<Message>[]> {
  return messageBatch<Message>(ids.map((id, i) => ({ id: String(i), method: "PATCH", url: `/me/messages/${id}`, body: props })));
}

// List properties of single messages. null: the message is gone
export async function getMessagesById(ids: string[]): Promise<Record<string, Message | null>> {
  const responses = await messageBatch<Message>(ids.map((id, i) => ({
    id: String(i),
    method: "GET",
    url: `/me/messages/${id}?$select=${MESSAGE_LIST_SELECT.join(",")}`,
  })));
  const result: Record<string, Message | null> = {};
  responses.forEach((response, i) => {
    if (response.status === 200 && response.body?.id) result[ids[i]] = response.body;
    else if (response.status === 404) result[ids[i]] = null;
  });
  return result;
}

// Future mail of this sender goes to Focused or Other. An existing override is updated.
export async function createInferenceOverride(sender: EmailAddress, classifyAs: "focused" | "other"): Promise<void> {
  await post("/me/inferenceClassification/overrides", { classifyAs, senderEmailAddress: { name: sender.name, address: sender.address } });
}

export async function deleteMessage(id: string, force = false): Promise<void> {
  if (force) {
    await del('/me/messages/' + id);
  } else {
    await post('/me/messages/' + id + "/move", { destinationId: "deleteditems" });
  }
}

export async function deleteMessages(ids: string[], permanent: boolean): Promise<BatchResponse[]> {
  return messageBatch(ids.map((id, i) => permanent ?
    ({ id: String(i), method: "DELETE" as const, url: `/me/messages/${id}` }) :
    ({ id: String(i), method: "POST" as const, url: `/me/messages/${id}/move`, body: { destinationId: "deleteditems" } })));
}

export async function moveMessage(id: string, destinationId: string): Promise<Message> {
  return post<Message>('/me/messages/' + id + "/move", { destinationId });
}

export async function moveMessages(ids: string[], destinationId: string): Promise<BatchResponse<Message>[]> {
  return messageBatch<Message>(ids.map((id, i) => ({ id: String(i), method: "POST", url: `/me/messages/${id}/move`, body: { destinationId } })));
}

export async function copyMessage(id: string, destinationId: string): Promise<Message> {
  return post<Message>('/me/messages/' + id + "/copy", { destinationId });
}

export async function copyMessages(ids: string[], destinationId: string): Promise<BatchResponse<Message>[]> {
  return messageBatch<Message>(ids.map((id, i) => ({ id: String(i), method: "POST", url: `/me/messages/${id}/copy`, body: { destinationId } })));
}

export async function mailCategories(): Promise<OutlookCategory[]> {
  const response: PageCollection = await get("/me/outlook/masterCategories");
  return response.value;
}

export async function postMailCategory(category: MessageCategory): Promise<OutlookCategory> {
  return post<OutlookCategory>("/me/outlook/masterCategories", category);
}

export async function patchMailCategory(id: string, color: string): Promise<OutlookCategory> {
  return patch<OutlookCategory>(`/me/outlook/masterCategories/${id}`, { color });
}

export async function deleteMailCategory(id: string): Promise<void> {
  return del(`/me/outlook/masterCategories/${id}`);
}

/** @deprecated polling by count, superseded by getMessagesDelta */
export async function newMessages(folderid = 'inbox', count=1): Promise<PageCollection> {
  return request(`/me/mailFolders/${folderid}/messages`, { select: MESSAGE_LIST_SELECT, top: count, count: true }).get();
}

const ATTACHMENT_SELECT = ["id", "name", "contentType", "size", "isInline", "lastModifiedDateTime"];

export async function messageAttachments(message: Message): Promise<Attachment[]> {
  const response: PageCollection = await get(`/me/messages/${message.id}/attachments`, { select: ATTACHMENT_SELECT, top: 100 });
  return response.value;
}

// contentId/contentBytes only exist on fileAttachment, Graph rejects them in $select
export async function getAttachments(messageId: string, withContent = false): Promise<Attachment[]> {
  const response: PageCollection = await get(`/me/messages/${messageId}/attachments`, { select: ATTACHMENT_SELECT, top: 100 });
  const list: Attachment[] = response.value;
  if (!withContent) return list;
  return Promise.all(list.map(a => isFileAttachment(a) ? getAttachment(messageId, a.id!).catch(() => a) : a));
}

// Item and reference attachments have no contentBytes
export function isFileAttachment(attachment: Attachment): boolean {
  const type = (attachment as { "@odata.type"?: string })["@odata.type"];
  return !type || type === "#microsoft.graph.fileAttachment";
}

export async function getAttachment(messageId: string, attachmentId: string): Promise<FileAttachment> {
  return getFileContent<FileAttachment>(`/me/messages/${messageId}/attachments/${attachmentId}`, [...ATTACHMENT_SELECT, "contentId"]);
}

export function isItemAttachment(attachment: Attachment): boolean {
  return (attachment as { "@odata.type"?: string })["@odata.type"] === "#microsoft.graph.itemAttachment";
}

// The attached message, event or contact itself, the list only has its name
export async function getItemAttachment(messageId: string, attachmentId: string): Promise<ItemAttachment> {
  return get<ItemAttachment>(`/me/messages/${messageId}/attachments/${attachmentId}`, {
    expand: "microsoft.graph.itemAttachment/item",
    headers: HTML_BODY_HEADER,
  });
}

export async function deleteAttachment(messageId: string, attachmentId: string): Promise<void> {
  return del(`/me/messages/${messageId}/attachments/${attachmentId}`);
}

// Graph takes up to 3 MB inline, bigger files need an upload session
const SMALL_ATTACHMENT_LIMIT = 3 * 1024 * 1024;
const UPLOAD_CHUNK = 4 * 1024 * 1024;

// onProgress gets the uploaded fraction, only upload sessions report steps in between
export async function addFileAttachment(
  messageId: string, file: File, isInline = false, contentId?: string, onProgress?: (fraction: number) => void,
): Promise<Attachment> {
  if (file.size <= SMALL_ATTACHMENT_LIMIT) {
    return post<Attachment>(`/me/messages/${messageId}/attachments`, {
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: file.name,
      contentType: file.type || "application/octet-stream",
      isInline,
      contentId,
      contentBytes: (await fileToBase64(file)).split("base64,")[1],
    });
  }

  const session = await post<{ uploadUrl: string }>(`/me/messages/${messageId}/attachments/createUploadSession`, {
    AttachmentItem: {
      attachmentType: "file",
      name: file.name,
      size: file.size,
      contentType: file.type || "application/octet-stream",
      isInline,
      contentId,
    },
  });

  const uploadUrl = uploadTarget(session.uploadUrl);
  let offset = 0;
  let result: Attachment = { name: file.name, size: file.size };
  try {
    while (offset < file.size) {
      const end = Math.min(offset + UPLOAD_CHUNK, file.size);
      const response = await putChunk(uploadUrl, file.slice(offset, end), offset, file.size);
      if (response.status === 201) {
        const location = response.headers.get("Location");
        result = { ...result, id: location?.match(/Attachments\('([^']+)'\)/)?.[1] || location?.split("/").pop() };
      }
      offset = end;
      onProgress?.(offset / file.size);
    }
  } catch (err) {
    // don't leave a dangling upload session on the draft
    await fetch(uploadUrl, { method: "DELETE" }).catch(() => undefined);
    throw err;
  }
  return result;
}
