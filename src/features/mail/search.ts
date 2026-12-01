// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { currentSession } from "../../auth/session";
import type { BackendKind } from "../../auth/types";

export type SearchScope = "all" | "folder";

export type SearchFilters = {
  from: string;
  to: string;
  subject: string;
  hasAttachments: boolean;
  unread: boolean;
  flagged: boolean;
  // Local dates, YYYY-MM-DD
  after: string;
  before: string;
};

export const EMPTY_SEARCH_FILTERS: SearchFilters = {
  from: "", to: "", subject: "", hasAttachments: false, unread: false, flagged: false, after: "", before: "",
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Quotes end a KQL value, so they cannot be part of one
const kqlValue = (text: string) => {
  const value = text.replace(/"/g, " ").trim();
  return /[\s:()]/.test(value) ? `"${value}"` : value;
};

// $search takes neither $filter nor $orderby, so every restriction goes into the query text
export function buildSearchQuery(text: string, filters: SearchFilters = EMPTY_SEARCH_FILTERS): string {
  const parts = [text.trim()];
  if (filters.from.trim()) parts.push(`from:${kqlValue(filters.from)}`);
  if (filters.to.trim()) parts.push(`to:${kqlValue(filters.to)}`);
  if (filters.subject.trim()) parts.push(`subject:${kqlValue(filters.subject)}`);
  if (filters.hasAttachments) parts.push("hasattachments:true");
  if (filters.unread) parts.push("isread:false");
  if (filters.flagged) parts.push("isflagged:true");
  if (ISO_DATE.test(filters.after)) parts.push(`received>=${filters.after}`);
  if (ISO_DATE.test(filters.before)) parts.push(`received<=${filters.before}`);
  return parts.filter(Boolean).join(" ");
}

export function countSearchFilters(filters: SearchFilters): number {
  return [
    filters.from.trim(), filters.to.trim(), filters.subject.trim(), filters.hasAttachments, filters.unread, filters.flagged,
    ISO_DATE.test(filters.after), ISO_DATE.test(filters.before),
  ].filter(Boolean).length;
}

// Outlook searches the whole mailbox from the inbox and stays in any other folder.
// A grommunio server looks at the text of the mails in a folder search only, across
// the mailbox it matches subject and correspondents, so the search stays in the folder there.
export const defaultSearchScope = (wellKnownName?: string, backend: BackendKind | undefined = currentSession()?.kind): SearchScope =>
  wellKnownName === "inbox" && backend !== "grommunio" ? "all" : "folder";
