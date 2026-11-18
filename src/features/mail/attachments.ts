// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Attachment, ItemAttachment, Message } from "microsoft-graph";
import { client, normalizeError } from "../../api/graph";
import { getAttachment, getAttachments } from "../../api/messages";
import { base64ToBytes, inlineCandidates, normalizeCid } from "./utils";

// Item attachments come back as MIME, iCalendar or vCard
export async function getAttachmentRaw(messageId: string, attachmentId: string): Promise<Blob> {
  try {
    return await client().api(`/me/messages/${messageId}/attachments/${attachmentId}/$value`).responseType("blob" as any).get();
  } catch (err) {
    throw normalizeError(err);
  }
}

export type ItemKind = "message" | "event" | "contact";

// What an item attachment holds, known once its item was expanded
export function itemKind(attachment: Attachment): ItemKind | undefined {
  const type = ((attachment as ItemAttachment).item as { "@odata.type"?: string } | null | undefined)?.["@odata.type"] || "";
  // eventMessage is a message
  if (/message$/i.test(type)) return "message";
  if (/event$/i.test(type)) return "event";
  if (/contact$/i.test(type)) return "contact";
  return undefined;
}

const readText = (blob: Blob) => new Promise<string>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = () => resolve("");
  reader.readAsText(blob);
});

const ITEM_EXTENSIONS: Record<ItemKind, string> = { message: ".eml", event: ".ics", contact: ".vcf" };

// File extension for the raw format of an item attachment. Without a known kind the content decides.
export async function itemFileExtension(blob: Blob, kind?: ItemKind): Promise<string> {
  if (kind) return ITEM_EXTENSIONS[kind];
  const type = blob.type.toLowerCase();
  if (type.includes("calendar")) return ".ics";
  if (type.includes("vcard")) return ".vcf";
  const start = (await readText(blob.slice(0, 64))).replace(/^\ufeff/, "").trimStart().toUpperCase();
  if (start.startsWith("BEGIN:VCALENDAR")) return ".ics";
  if (start.startsWith("BEGIN:VCARD")) return ".vcf";
  return ".eml";
}

// Keyed by normalised Content-ID, caller revokes the URLs
export async function loadInlineImageUrls(messageId: string): Promise<Map<string, string>> {
  const list = await getAttachments(messageId);
  const files = await Promise.all(inlineCandidates(list).map(a => getAttachment(messageId, a.id!).catch(() => null)));
  const urls = new Map<string, string>();
  files.forEach(file => {
    if (!file?.contentId || !file.contentBytes) return;
    const blob = new Blob([base64ToBytes(file.contentBytes)], { type: file.contentType || "image/png" });
    urls.set(normalizeCid(file.contentId), URL.createObjectURL(blob));
  });
  return urls;
}

// Attachment lists of opened messages, with the content of inline images.
// Re-opening a message must not load them again and re-render the body.
const CACHE_SIZE = 30;
const attachmentCache = new Map<string, Attachment[]>();

// Only drafts change their attachments
export const attachmentCacheKey = (message: Message) => message.isDraft ? `${message.id}|${message.lastModifiedDateTime || ""}` : message.id || "";

export function cachedAttachments(key: string): Attachment[] | undefined {
  return attachmentCache.get(key);
}

export function cacheAttachments(key: string, list: Attachment[]) {
  attachmentCache.delete(key);
  attachmentCache.set(key, list);
  // Oldest entries first
  while (attachmentCache.size > CACHE_SIZE) attachmentCache.delete(attachmentCache.keys().next().value as string);
}
