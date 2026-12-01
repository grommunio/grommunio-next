// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import DOMPurify, { type DOMPurify as DOMPurifyInstance } from "dompurify";
import type { Attachment, EventMessage, FileAttachment, FollowupFlag, Message, Recipient } from "microsoft-graph";
import i18n from "../../i18n";
import type { ExtendedMailFolder } from "../../types/messages";
import type { FlagPreset, SweepMode } from "./types";
import { convertHtmlMailToDarkmode } from "../../htmlUtils";
import { mailboxHour12, mailboxShortDate } from "../settings/formats";

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

// The mailbox setting decides between 12 and 24 hours
const clock = (): Intl.DateTimeFormatOptions => ({ hour: "numeric", minute: "2-digit", hour12: mailboxHour12() });

export function formatTime(date: Date): string {
  return new Intl.DateTimeFormat(i18n.language, clock()).format(date);
}

export function formatListDate(iso?: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  const days = Math.round((startOfDay(now).getTime() - startOfDay(date).getTime()) / DAY);
  if (days <= 0) return formatTime(date);
  if (days < 7) return new Intl.DateTimeFormat(i18n.language, { weekday: "short", ...clock() }).format(date);
  if (date.getFullYear() === now.getFullYear()) return new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" }).format(date);
  return mailboxShortDate(date) || new Intl.DateTimeFormat(i18n.language, { dateStyle: "short" }).format(date);
}

export function formatFullDate(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "numeric", month: "short", year: "numeric", ...clock() }).format(date);
}

// The zone of the browser by its IANA name, empty if it has none of use
function browserTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    return zone === "UTC" || zone.startsWith("Etc/") ? "" : zone;
  } catch {
    return "";
  }
}

// Local midnight with the zone it is in: the store keeps the local day of a
// flag next to its instant, and Outlook shows the day. Without a zone name
// the instant goes as UTC.
function flagDate(date: Date) {
  const timeZone = browserTimeZone();
  if (!timeZone) return { dateTime: date.toISOString().slice(0, 19), timeZone: "UTC" };
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return { dateTime: `${day}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`, timeZone };
}

// Start and due dates like Outlook's follow-up presets, weeks end on Friday
export function flagForPreset(preset: FlagPreset, now: Date = new Date()): FollowupFlag {
  if (preset === "clear") return { flagStatus: "notFlagged" };
  if (preset === "complete") return { flagStatus: "complete" };
  if (preset === "noDate") return { flagStatus: "flagged" };
  const day = (offset: number) => {
    const d = startOfDay(now);
    d.setDate(d.getDate() + offset);
    return d;
  };
  // Monday is 0
  const weekday = (now.getDay() + 6) % 7;
  const [start, due] =
    preset === "today" ? [0, 0] :
      preset === "tomorrow" ? [1, 1] :
        preset === "thisWeek" ? [0, Math.max(0, 4 - weekday)] :
          [7 - weekday, 11 - weekday];
  return { flagStatus: "flagged", startDateTime: flagDate(day(start)), dueDateTime: flagDate(day(due)) };
}

export const SWEEP_AGE_DAYS = 10;

// Which of a sender's messages a sweep takes out of the folder
export function sweepTargets(messages: Message[], mode: SweepMode, now: Date = new Date()): string[] {
  const time = (m: Message) => new Date(m.receivedDateTime || 0).getTime();
  const newestFirst = [...messages].sort((a, b) => time(b) - time(a));
  const picked =
    mode === "keepLatest" ? newestFirst.slice(1) :
      mode === "olderThan10Days" ? newestFirst.filter(m => time(m) < now.getTime() - SWEEP_AGE_DAYS * DAY) :
        newestFirst;
  return picked.map(m => m.id!).filter(Boolean);
}

export const isFlagSet = (message: Message) => message.flag?.flagStatus === "flagged" || message.flag?.flagStatus === "complete";

export function flagDueDate(message: Message): string {
  const due = message.flag?.flagStatus === "flagged" ? message.flag.dueDateTime : undefined;
  if (!due?.dateTime) return "";
  const date = new Date(/Z$|[+-]\d\d:\d\d$/.test(due.dateTime) || (due.timeZone && due.timeZone !== "UTC") ? due.dateTime : due.dateTime + "Z");
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(date);
}

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Today")
// t("Yesterday")
// t("This week")
// t("Last week")
// t("Two weeks ago")
// t("Three weeks ago")
// t("Earlier this month")
// t("Last month")
// t("Older")
// t("Pinned")
// t("Unknown sender")
export type DateGroup =
  | "Today" | "Yesterday" | "This week" | "Last week" | "Two weeks ago" | "Three weeks ago" | "Earlier this month" | "Last month"
  | "Older" | "Pinned";

// Same buckets as Outlook
export function dateGroup(iso?: string | null, now: Date = new Date()): DateGroup {
  if (!iso) return "Older";
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "Older";
  const today = startOfDay(now);
  const days = Math.floor((today.getTime() - startOfDay(date).getTime()) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  // Weeks start on Monday
  const weekday = (today.getDay() + 6) % 7;
  const startOfWeek = new Date(today.getTime() - weekday * DAY);
  const diffFromWeekStart = Math.floor((startOfWeek.getTime() - startOfDay(date).getTime()) / DAY);
  if (diffFromWeekStart <= 0) return "This week";
  if (diffFromWeekStart <= 7) return "Last week";
  if (diffFromWeekStart <= 14) return "Two weeks ago";
  if (diffFromWeekStart <= 21) return "Three weeks ago";
  if (date >= new Date(today.getFullYear(), today.getMonth(), 1)) return "Earlier this month";
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  if (date >= lastMonth) return "Last month";
  return "Older";
}

export function recipientName(recipient?: Recipient | null): string {
  return recipient?.emailAddress?.name || recipient?.emailAddress?.address || "";
}

export function recipientAddress(recipient?: Recipient | null): string {
  return recipient?.emailAddress?.address || "";
}

export function senderName(message: Message): string {
  return recipientName(message.from) || recipientName(message.sender) || i18n.t("Unknown sender");
}

export function senderAddress(message: Message): string {
  return recipientAddress(message.from) || recipientAddress(message.sender);
}

export function recipientsSummary(message: Message): string {
  const names = (message.toRecipients || []).map(recipientName).filter(Boolean);
  return names.join(", ");
}

// Graph always names the derived type, its properties are missing when $select is used
export function isMeetingMessage(message: Message): boolean {
  const type = (message as EventMessage).meetingMessageType;
  if (type) return type !== "none";
  return ((message as { "@odata.type"?: string })["@odata.type"] || "").startsWith("#microsoft.graph.eventMessage");
}

// Time and place are only there once the meeting properties were loaded
export function hasMeetingDetails(message: Message): boolean {
  const type = (message as EventMessage).meetingMessageType;
  return Boolean(type && type !== "none");
}

export function previewText(message: Message, length = 160): string {
  const text = (message.bodyPreview || "").replace(/\s+/g, " ").trim();
  return text.length > length ? text.slice(0, length - 1) + "…" : text;
}

export function isValidEmail(address: string): boolean {
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address.trim());
}

// Split at , ; and line breaks, but not inside quotes or <>
export function splitAddresses(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (c === "<" && !quoted) angle = true;
    else if (c === ">" && !quoted) angle = false;
    if (!quoted && !angle && (c === "," || c === ";" || c === "\n" || c === "\r")) {
      parts.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts.map(s => s.trim()).filter(Boolean);
}

export function toRecipient(input: string): Recipient {
  const match = input.trim().match(/^"?([^"<]*)"?\s*<([^>]+)>$/);
  if (match) return { emailAddress: { name: match[1].trim() || match[2].trim(), address: match[2].trim() } };
  return { emailAddress: { address: input.trim(), name: "" } };
}

export function formatRecipient(recipient: Recipient): string {
  const name = recipient.emailAddress?.name;
  const address = recipient.emailAddress?.address || "";
  return name && name !== address ? `${name} <${address}>` : address;
}

export type PreparedBody = {
  html: string;
  missingInline: number;
  blockedRemote: number;
};

const BASE_STYLE = `
  html, body { margin: 0; padding: 0; }
  body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.45; word-wrap: break-word; overflow-wrap: anywhere; padding: 4px 2px 12px 2px; }
  img { max-width: 100%; height: auto; }
  blockquote { border-left: 2px solid #ccc; margin: 0.5em 0; padding-left: 0.8em; }
  pre { white-space: pre-wrap; }
  table { max-width: 100%; }
  a { color: #1d4b99; }
`;

const LIGHT_STYLE = `
  :root { color-scheme: light; }
`;

// A frame whose color scheme differs from the page gets an opaque canvas
const DARK_STYLE = `
  :root { color-scheme: dark; }
  body { color: #e7e9ec; background: transparent; }
  a { color: #7fb2ff; }
  blockquote { border-left-color: #555; }
`;

// Unchanged mail on a dark page: the paper it was written for
const ORIGINAL_STYLE = `
  :root { color-scheme: light; }
  html { background: #fff; }
  body { background: #fff; color: #000; padding: 12px; }
`;

// Keeps the layout until the attachment content is there
const PENDING_IMAGE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

const SRCDOC_URL = "about:srcdoc";

// The fragment of a link that points into the mail itself, null for every other link
export function inMailAnchor(href?: string | null): string | null {
  const value = (href || "").trim();
  const fragment = value.startsWith("#") ? value.slice(1) : value.startsWith(SRCDOC_URL + "#") ? value.slice(SRCDOC_URL.length + 1) : null;
  if (fragment === null) return null;
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

export type MailtoLink = {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  body: string;
};

const decodeMailtoPart = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

// RFC 6068, null when the link is not a mailto: link
export function parseMailto(href?: string | null): MailtoLink | null {
  const match = (href || "").trim().match(/^mailto:([^?#]*)(?:\?([^#]*))?/i);
  if (!match) return null;
  const addresses = (value: string) => splitAddresses(value).map(toRecipient).filter(r => isValidEmail(r.emailAddress?.address || ""));
  const link: MailtoLink = { to: addresses(decodeMailtoPart(match[1])), cc: [], bcc: [], subject: "", body: "" };
  (match[2] || "").split("&").forEach(pair => {
    const index = pair.indexOf("=");
    if (index < 0) return;
    const key = decodeMailtoPart(pair.slice(0, index)).toLowerCase();
    const value = decodeMailtoPart(pair.slice(index + 1));
    if (key === "to") link.to.push(...addresses(value));
    else if (key === "cc") link.cc.push(...addresses(value));
    else if (key === "bcc") link.bcc.push(...addresses(value));
    else if (key === "subject") link.subject = value;
    else if (key === "body") link.body = value;
  });
  return link;
}

// Ids of the messages being dragged, as JSON
export const MESSAGE_DRAG = "application/x-message-ids";

// Plain text as the HTML the editor starts with
export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r\n|\r|\n/g, "<br>");
}

export type UnsubscribeInfo = {
  mailto?: MailtoLink;
  url?: string;
  // RFC 8058: a POST to the URL is enough, no page has to be visited
  oneClick: boolean;
};

// Reads List-Unsubscribe and List-Unsubscribe-Post, null when the sender offers nothing usable
export function parseListUnsubscribe(headers?: { name?: string | null; value?: string | null }[] | null): UnsubscribeInfo | null {
  const header = (name: string) => (headers || []).find(h => (h.name || "").toLowerCase() === name)?.value || "";
  const info: UnsubscribeInfo = { oneClick: false };
  for (const match of header("list-unsubscribe").matchAll(/<([^>]+)>/g)) {
    const target = match[1].replace(/\s+/g, "");
    if (!info.mailto && /^mailto:/i.test(target)) {
      const mailto = parseMailto(target);
      if (mailto?.to.length) info.mailto = mailto;
    } else if (!info.url && /^https:\/\//i.test(target)) {
      info.url = target;
    }
  }
  if (!info.mailto && !info.url) return null;
  info.oneClick = Boolean(info.url) && /list-unsubscribe\s*=\s*one-click/i.test(header("list-unsubscribe-post"));
  return info;
}

// Separate instance so the new-tab link hook doesn't leak into compose sanitizing
let readPurifier: DOMPurifyInstance | null = null;
function purifier(): DOMPurifyInstance {
  if (readPurifier) return readPurifier;
  readPurifier = DOMPurify(window);
  // New tab, no opener access
  readPurifier.addHook("afterSanitizeAttributes", node => {
    if (node.tagName === "A") {
      const href = (node.getAttribute("href") || "").trim();
      if (href.startsWith("#")) {
        // A bare fragment would resolve against the app's URL and load it into the frame
        node.setAttribute("href", SRCDOC_URL + href);
        node.removeAttribute("target");
      } else {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
    if ((node.tagName === "IMG" || node.tagName === "IFRAME") && node.hasAttribute("src")) {
      const src = node.getAttribute("src") || "";
      if (/^\s*javascript:/i.test(src)) node.removeAttribute("src");
    }
  });
  return readPurifier;
}

const REMOTE_URL = /^\s*(https?:)?\/\//i;
const CSS_REMOTE_URL = /url\(\s*(['"]?)\s*(https?:)?\/\/[^)]*\)/gi;
const CSS_REMOTE_STRING = /(['"])\s*(https?:)?\/\/[^'"]*\1/gi;
const CSS_IMPORT = /@import[^;]*(;|$)/gi;
const REMOTE_ATTRS = ["src", "href", "xlink:href", "poster", "data"];
const REMOTE_SELECTOR = "img, image, use, feImage, video, audio, source, track, input, embed, object, iframe, frame";

// \68ttps:// is a valid url() token too
const CSS_ESCAPE = /\\([0-9a-f]{1,6})[ \t\n\f\r]?|\\([^\n\r\f0-9a-f])/gi;
function cssUnescape(css: string): string {
  if (!css.includes("\\")) return css;
  return css.replace(CSS_ESCAPE, (_m, hex: string | undefined, char: string | undefined) => {
    if (char !== undefined) return char;
    const code = parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
  });
}

const hasRemoteCss = (css: string) => /url\(\s*['"]?\s*(https?:)?\/\//i.test(css) || /(['"])\s*(https?:)?\/\/[^'"]*\1/i.test(css);

// The frame's own policy: whatever the DOM pass misses still cannot load
const CSP_BLOCKED = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data:; font-src data:";
const CSP_IMAGES = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: http: https:; media-src data: http: https:; font-src data:";

// null when nothing was remote
function blockRemoteCss(source: string, isStylesheet: boolean): string | null {
  // Escaped schemes only show after decoding
  const css = hasRemoteCss(source) ? source : cssUnescape(source);
  const hasImport = isStylesheet && /@import/i.test(css);
  const hasUrl = CSS_REMOTE_URL.test(css);
  CSS_REMOTE_URL.lastIndex = 0;
  const hasString = CSS_REMOTE_STRING.test(css);
  CSS_REMOTE_STRING.lastIndex = 0;
  if (!hasImport && !hasUrl && !hasString) return null;
  let result = isStylesheet ? css.replace(CSS_IMPORT, "") : css;
  result = result.replace(CSS_REMOTE_URL, "none").replace(CSS_REMOTE_STRING, '""');
  return result;
}

// Drops tracking pixels and other remote resources, returns the count
function blockRemoteContent(doc: Document): number {
  let blocked = 0;
  doc.querySelectorAll(REMOTE_SELECTOR).forEach(el => {
    REMOTE_ATTRS.forEach(attr => {
      const value = el.getAttribute(attr);
      if (value && REMOTE_URL.test(value)) {
        el.removeAttribute(attr);
        blocked++;
      }
    });
    // Any remote srcset candidate loads, drop the whole attribute
    const srcset = el.getAttribute("srcset");
    if (srcset && srcset.split(",").some(c => REMOTE_URL.test(c))) {
      el.removeAttribute("srcset");
      blocked++;
    }
  });
  doc.querySelectorAll("[background]").forEach(el => {
    if (REMOTE_URL.test(el.getAttribute("background") || "")) {
      el.removeAttribute("background");
      blocked++;
    }
  });
  doc.querySelectorAll("[style]").forEach(el => {
    const style = blockRemoteCss(el.getAttribute("style") || "", false);
    if (style !== null) {
      el.setAttribute("style", style);
      blocked++;
    }
  });
  doc.querySelectorAll("style").forEach(el => {
    const css = blockRemoteCss(el.textContent || "", true);
    if (css !== null) {
      el.textContent = css;
      blocked++;
    }
  });
  return blocked;
}

// contentId is missing from the list response
export function inlineCandidates(list: Attachment[]): Attachment[] {
  const inline = list.filter(a => a.isInline);
  return inline.length ? inline : list.filter(a => (a.contentType || "").toLowerCase().startsWith("image/"));
}

// Content-IDs the body shows as images
export function referencedCids(html: string): Set<string> {
  const ids = new Set<string>();
  for (const match of html.matchAll(/cid:([^"'\s)>]+)/gi)) ids.add(normalizeCid(match[1]));
  return ids;
}

// The attachment well: everything the body does not already show. Senders mark plain files
// as inline too, so isInline alone says nothing. contentLoaded: the inline candidates were fetched.
export function listedAttachments(list: Attachment[], body: string, contentLoaded: boolean): Attachment[] {
  const referenced = referencedCids(body);
  if (referenced.size === 0) return list;
  return list.filter(a => {
    const contentId = (a as FileAttachment).contentId;
    if (contentId) return !referenced.has(normalizeCid(contentId));
    return !a.isInline || contentLoaded;
  });
}

const htmlText = (html: string) => html
  .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;|&#160;/gi, " ")
  .replace(/\s+/g, " ")
  .trim();

// The part of a reply that is new, or null when Graph has nothing shorter than the whole body
export function uniqueBodyContent(message: Message): string | null {
  const unique = message.uniqueBody?.content;
  const body = message.body?.content;
  if (!unique || !body || (message.uniqueBody?.contentType || "html").toLowerCase() !== "html") return null;
  const uniqueLength = htmlText(unique).length;
  const bodyLength = htmlText(body).length;
  if (uniqueLength === 0 || bodyLength - uniqueLength < 40 || uniqueLength > bodyLength * 0.9) return null;
  return unique;
}

export function normalizeCid(cid: string): string {
  let key = cid;
  try {
    key = decodeURIComponent(cid);
  } catch {
    // Not URL encoded, use as is
  }
  return key.replace(/[<>]/g, "");
}

// cid: images become data URLs once the attachment content is loaded
export function prepareMailHtml(content: string, options: {
  contentType?: string | null; dark?: boolean; inlineAttachments?: Attachment[]; keepColors?: boolean; blockRemote?: boolean;
  // Inline attachments are still loading, unresolved images are not missing yet
  inlinePending?: boolean;
}): PreparedBody {
  const isHtml = (options.contentType || "html").toLowerCase() === "html";
  let raw = isHtml ? content : `<pre>${escapeHtml(content)}</pre>`;
  let missingInline = 0;

  if (/cid:/i.test(raw)) {
    const byCid = new Map<string, FileAttachment>();
    (options.inlineAttachments || []).forEach(a => {
      const file = a as FileAttachment;
      if (file.contentId && file.contentBytes) byCid.set(normalizeCid(file.contentId), file);
    });
    raw = raw.replace(/(src\s*=\s*["'])cid:([^"']+)(["'])/gi, (_m, pre, cid, post) => {
      const file = byCid.get(normalizeCid(cid)) || byCid.get(cid.replace(/[<>]/g, ""));
      if (!file) {
        if (options.inlinePending) return `${pre}${PENDING_IMAGE}${post}`;
        missingInline++;
        return `${pre}${post}`;
      }
      return `${pre}data:${file.contentType || "image/png"};base64,${file.contentBytes}${post}`;
    });
  }

  const clean = purifier().sanitize(raw, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: ["script", "object", "embed", "link", "meta", "base", "form", "input", "button", "textarea", "select"],
    FORBID_ATTR: ["onerror", "onload", "srcset"],
    ADD_ATTR: ["target"],
  });

  let doc = document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML = clean;
  const blockedRemote = options.blockRemote ? blockRemoteContent(doc) : 0;
  const converted = Boolean(options.dark && !options.keepColors);
  if (converted) {
    doc = convertHtmlMailToDarkmode(doc.documentElement).ownerDocument as Document;
  }
  const style = doc.createElement("style");
  style.textContent = BASE_STYLE + (converted ? DARK_STYLE : options.dark ? ORIGINAL_STYLE : LIGHT_STYLE);
  doc.head.appendChild(style);
  // Mails cannot bring a policy of their own, meta is removed above
  const policy = doc.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", options.blockRemote ? CSP_BLOCKED : CSP_IMAGES);
  doc.head.insertBefore(policy, doc.head.firstChild);
  return { html: "<!DOCTYPE html>" + doc.documentElement.outerHTML, missingInline, blockedRemote };
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export function buildPrintDocument(message: Message, bodyHtml: string): string {
  const rows = [
    [i18n.t("From"), formatRecipient(message.from || {})],
    [i18n.t("To"), (message.toRecipients || []).map(formatRecipient).join(", ")],
    [i18n.t("Cc"), (message.ccRecipients || []).map(formatRecipient).join(", ")],
    [i18n.t("Date"), formatFullDate(message.receivedDateTime || message.sentDateTime)],
  ].filter(([, v]) => v);
  const header = `<h2 style="font-family:sans-serif">${escapeHtml(message.subject || "")}</h2>
    <table style="font-family:sans-serif;font-size:13px;border-collapse:collapse;margin-bottom:16px">
    ${rows.map(([k, v]) => `<tr><td style="color:#666;padding:2px 12px 2px 0">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("")}
    </table><hr style="border:none;border-top:1px solid #ccc;margin-bottom:16px">`;
  // A replacer, so $ sequences in the subject are not read as patterns
  return bodyHtml.replace(/<body([^>]*)>/i, (_m, attrs: string) => `<body${attrs}>${header}`);
}

// Sandboxed without scripts like the reading frame, printing is started from outside
export function printHtml(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const bytes = atob(base64);
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
  return buffer;
}

export function downloadAttachment(attachment: FileAttachment) {
  if (!attachment.contentBytes) return;
  downloadBlob(new Blob([base64ToBytes(attachment.contentBytes)], { type: attachment.contentType || "application/octet-stream" }), attachment.name || "attachment");
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// File name for a saved message, without characters file systems reject
export function emlFileName(subject?: string | null): string {
  // eslint-disable-next-line no-control-regex
  const name = (subject || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100).trim();
  return (name || "message") + ".eml";
}

// Well-known name where possible, otherwise the id
export type PopoutKind = "message" | "compose";

const POPOUT_PARAM = "popout";

// Set in windows that show a single message or draft without the rest of the app
export function popoutKind(search: string): PopoutKind | null {
  const kind = new URLSearchParams(search).get(POPOUT_PARAM);
  return kind === "message" || kind === "compose" ? kind : null;
}

export function popoutUrl(kind: PopoutKind, slug: string, id: string, base: string = import.meta.env.BASE_URL): string {
  return `${base.replace(/\/$/, "")}/mail/${slug}/${encodeURIComponent(id)}?${POPOUT_PARAM}=${kind}`;
}

const POPOUT_FEATURES = "popup,width=960,height=720";

export const openPopout = (kind: PopoutKind, slug: string, id: string) => window.open(popoutUrl(kind, slug, id), "_blank", POPOUT_FEATURES);

// Where a task points to for its message. A grommunio server has no web page
// for a message, there the app shows it in a window of its own.
export function messageLink(message: Message, slug = "inbox", origin: string = window.location.origin): string | undefined {
  if (message.webLink) return message.webLink;
  return message.id ? new URL(popoutUrl("message", slug, message.id), origin).href : undefined;
}

// Whether the address is such a window of this app
export function isOwnPopout(url: string, origin: string = window.location.origin): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === origin && Boolean(popoutKind(parsed.search));
  } catch {
    return false;
  }
}

// Opened like the other popouts: the new window takes the session of this one along
export const openOwnPopout = (url: string) => window.open(url, "_blank", POPOUT_FEATURES);

// For content that is only known after a request: browsers block windows opened later
export const openPendingPopout = () => window.open("", "_blank", POPOUT_FEATURES);

export function folderSlug(folder: ExtendedMailFolder): string {
  return folder.wellKnownName !== "custom" ? folder.wellKnownName : encodeURIComponent(folder.id || "");
}
