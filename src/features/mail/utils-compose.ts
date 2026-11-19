// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import DOMPurify from "dompurify";
import { normalizeCid, textToHtml } from "./utils";
import type { Event, Message } from "microsoft-graph";
import type { ComposeDraft, ComposeMode } from "./types";
import { MessageSensitivity, SENSITIVITIES, SENSITIVITY_PROPERTY } from "../../types/messages";
export { isValidEmail } from "./utils";

export function messageSensitivity(message: Pick<Message, "singleValueExtendedProperties">): MessageSensitivity {
  const value = message.singleValueExtendedProperties?.find(p => p.id?.toLowerCase() === SENSITIVITY_PROPERTY.toLowerCase())?.value;
  return SENSITIVITIES[Number(value)] || "normal";
}

export const sensitivityProperty = (sensitivity: MessageSensitivity) =>
  ({ id: SENSITIVITY_PROPERTY, value: String(SENSITIVITIES.indexOf(sensitivity)) });

export function purify(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, ADD_ATTR: ["target"] });
}

// Packs in public/tinymce/langs
const TINYMCE_LANGUAGES = new Set([
  "ar-DZ", "ar-SA", "ca-ES", "cs-CZ", "da-DK", "de-DE", "el-GR", "es-ES", "fi-FI", "fr-FR", "hu-HU", "it-IT", "ja-JP",
  "nb-NO", "nl-NL", "pl-PL", "pt-BR", "pt-PT", "ru-RU", "sl-SL", "tr-TR", "uk-UA", "zh-CN", "zh-TW",
]);

// UI locales whose pack has another name
const TINYMCE_ALIASES: Record<string, string> = { "sl-SI": "sl-SL" };

export function tinymceLanguage(locale: string): string | undefined {
  const pack = TINYMCE_ALIASES[locale] || locale;
  return TINYMCE_LANGUAGES.has(pack) ? pack : undefined;
}

// blob:/data: URLs of uploaded inline images back to cid:
export function replaceInlineImageSources(html: string, sources: Map<string, string>): string {
  if (sources.size === 0) return html;
  return html.replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi, (match, pre, src, post) => {
    const cid = sources.get(src);
    return cid ? `${pre}${cid}${post}` : match;
  });
}

// Also returns a URL -> cid: map for replaceInlineImageSources
export function resolveCidSources(html: string, urls: Map<string, string>): { html: string; sources: Map<string, string> } {
  const sources = new Map<string, string>();
  if (urls.size === 0) return { html, sources };
  const result = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])cid:([^"']+)(["'])/gi, (match, pre, cid, post) => {
    const url = urls.get(normalizeCid(cid));
    if (!url) return match;
    sources.set(url, `cid:${cid}`);
    return `${pre}${url}${post}`;
  });
  return { html: result, sources };
}

// Where the caret starts: replies are written, forwards need a recipient first
export function composeFocusTarget(mode: ComposeMode, initial: Pick<ComposeDraft, "toRecipients" | "subject">): "to" | "subject" | "body" {
  if (mode === "reply" || mode === "replyAll") return "body";
  if (initial.toRecipients.length === 0) return "to";
  return initial.subject ? "body" : "subject";
}

// Files dragged from the desktop, not text or images moved inside the editor
export function carriesFiles(transfer: Pick<DataTransfer, "types"> | null | undefined): boolean {
  return Boolean(transfer && Array.from(transfer.types || []).includes("Files"));
}

// The editor embeds dropped images itself, everything else becomes an attachment
export function dropsAsAttachments(files: ArrayLike<Pick<File, "type">>): boolean {
  return Array.from(files).some(file => !file.type.startsWith("image/"));
}

// 0 exact address, 1 address or name starts with the term, 2 a later word starts with it, 3 found somewhere, -1 no match
export function matchRank(address: string, name: string, term: string): number {
  const a = address.toLowerCase();
  const n = name.toLowerCase();
  if (a === term) return 0;
  if (a.startsWith(term) || n.startsWith(term)) return 1;
  if (n.split(/[\s,.\-_]+/).some(word => word.startsWith(term))) return 2;
  return a.includes(term) || n.includes(term) ? 3 : -1;
}

const QUOTE_START = /<hr\b|<blockquote\b|id\s*=\s*["']?(divRplyFwdMsg|appendonsend|mail-editor-reference-message-container)|class\s*=\s*["'][^"']*\b(gmail_quote|signature)\b/i;
const ATTACHMENT_WORDS = ["attach", "enclosed", "anhang", "anhäng", "angehängt", "angehangen", "beigefügt", "anbei"];

// Looks only at what was written, not at the quoted mail or the signature
export function mentionsAttachment(html: string): boolean {
  const cut = html.search(QUOTE_START);
  const text = (cut === -1 ? html : html.slice(0, cut)).replace(/<[^>]+>/g, " ").toLowerCase();
  return ATTACHMENT_WORDS.some(word => text.includes(word));
}

// Local date and time as a datetime-local input takes it
export function toDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Tomorrow morning, the usual reason to hold a mail back
export function defaultSendTime(now: Date = new Date()): Date {
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(8, 0, 0, 0);
  return date;
}

// A template outlives the message: its inline images are attachments of that draft and stay behind
export function templateHtml(html: string): string {
  const doc = new DOMParser().parseFromString(purify(html), "text/html");
  doc.querySelectorAll("img").forEach(img => {
    const src = img.getAttribute("src") || "";
    if (!src || /^(cid|blob):/i.test(src)) img.remove();
  });
  return doc.body.innerHTML.trim();
}

const TEXT_BLOCKS = "p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre, table, ul, ol";

// What a message written without formatting is sent as
export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("style, script, head, title").forEach(el => el.remove());
  doc.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
  doc.querySelectorAll(TEXT_BLOCKS).forEach(el => el.append("\n"));
  return (doc.body.textContent || "").replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function nextHalfHour(now: Date = new Date()): Date {
  const date = new Date(now);
  date.setMinutes(date.getMinutes() < 30 ? 30 : 60, 0, 0);
  return date;
}

// start and end as a datetime-local input gives them, wall time in timeZone
export function eventFromMessage(message: Message, subject: string, start: string, end: string, timeZone: string): Event {
  const html = message.body?.contentType !== "text";
  return {
    subject: subject || message.subject || "",
    body: message.body?.content ?
      { contentType: html ? "html" : "text", content: html ? purify(message.body.content) : message.body.content } :
      { contentType: "text", content: message.bodyPreview || "" },
    start: { dateTime: `${start.slice(0, 16)}:00`, timeZone },
    end: { dateTime: `${end.slice(0, 16)}:00`, timeZone },
  };
}

// For the event editor. Text only, the editor would load the remote content of the message
export function eventTextFromMessage(message: Message): { subject: string; body: string } {
  const content = message.body?.content;
  const text = !content ? message.bodyPreview || "" : message.body?.contentType === "text" ? content : htmlToPlainText(content);
  return { subject: message.subject || "", body: textToHtml(text) };
}

// Paragraphs a reader shows and reads out one at a time
export function readingParagraphs(html: string, contentType?: string | null): string[] {
  const text = contentType === "text" ? html : htmlToPlainText(html);
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean);
}
