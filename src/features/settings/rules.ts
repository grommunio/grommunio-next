// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Importance, MessageActionFlag, MessageRule, MessageRuleActions, MessageRulePredicates, Recipient, Sensitivity } from "microsoft-graph";

export const RECIPIENT_PREDICATES = ["fromAddresses", "sentToAddresses"] as const;
export const PHRASE_PREDICATES = ["senderContains", "recipientContains", "subjectContains", "bodyContains", "bodyOrSubjectContains", "headerContains"] as const;
export const FLAG_PREDICATES = ["hasAttachments", "sentToMe", "sentOnlyToMe", "sentCcMe", "sentToOrCcMe", "notSentToMe", "isMeetingRequest", "isMeetingResponse", "isAutomaticReply"] as const;

type RecipientPredicate = typeof RECIPIENT_PREDICATES[number];
type PhrasePredicate = typeof PHRASE_PREDICATES[number];
type FlagPredicate = typeof FLAG_PREDICATES[number];

// Used for the conditions and for the exceptions of a rule
export type PredicatesDraft = Record<RecipientPredicate, Recipient[]> & Record<PhrasePredicate, string[]> & Record<FlagPredicate, boolean> & {
  importance: Importance | "";
  sensitivity: Sensitivity | "";
  // "any" matches every flagged message
  messageActionFlag: MessageActionFlag | "";
  // Kilobytes, empty for no limit
  sizeMin: string;
  sizeMax: string;
};

export type RuleDraft = {
  displayName: string;
  isEnabled: boolean;
  conditions: PredicatesDraft;
  exceptions: PredicatesDraft;
  moveToFolder: string;
  copyToFolder: string;
  markAsRead: boolean;
  deleteMessage: boolean;
  permanentDelete: boolean;
  forwardTo: Recipient[];
  forwardAsAttachmentTo: Recipient[];
  redirectTo: Recipient[];
  assignCategories: string[];
  markImportance: Importance | "";
  stopProcessingRules: boolean;
};

export const MANAGED_PREDICATES: readonly string[] = [...RECIPIENT_PREDICATES, ...PHRASE_PREDICATES, ...FLAG_PREDICATES, "importance", "sensitivity", "messageActionFlag", "withinSizeRange"];
export const MANAGED_ACTIONS: readonly string[] = ["moveToFolder", "copyToFolder", "markAsRead", "delete", "permanentDelete", "forwardTo", "forwardAsAttachmentTo", "redirectTo", "assignCategories", "markImportance", "stopProcessingRules"];

const isSet = (v: unknown) => v !== undefined && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0);

function unmanagedKeys(obj: object | null | undefined, managed: readonly string[]): string[] {
  return Object.entries(obj || {}).filter(([k, v]) => !k.startsWith("@") && !managed.includes(k) && isSet(v)).map(([k]) => k);
}

function unmanaged<T extends object>(obj: T | null | undefined, managed: readonly string[]): Partial<T> {
  const keys = unmanagedKeys(obj, managed);
  return Object.fromEntries(keys.map(k => [k, (obj as Record<string, unknown>)[k]])) as Partial<T>;
}

const humanize = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

type T = (k: string, o?: any) => string;

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("has a category")
// t("is an approval request")
// t("is an automatic forward")
// t("is encrypted")
// t("is a non-delivery report")
// t("is permission controlled")
// t("is a read receipt")
// t("is signed")
// t("is a voicemail")
const UNMANAGED_LABELS: Record<string, string> = {
  categories: "has a category",
  isApprovalRequest: "is an approval request",
  isAutomaticForward: "is an automatic forward",
  isEncrypted: "is encrypted",
  isNonDeliveryReport: "is a non-delivery report",
  isPermissionControlled: "is permission controlled",
  isReadReceipt: "is a read receipt",
  isSigned: "is signed",
  isVoicemail: "is a voicemail",
};

// Parts Graph may add later have no label yet
const partLabel = (key: string, t: T) => UNMANAGED_LABELS[key] ? t(UNMANAGED_LABELS[key]) : humanize(key);

// t("High")
// t("Normal")
// t("Low")
// t("Personal")
// t("Private")
// t("Confidential")
const VALUE_LABELS: Record<string, string> = { high: "High", normal: "Normal", low: "Low", personal: "Personal", private: "Private", confidential: "Confidential" };

const valueLabel = (value: string, t: T) => VALUE_LABELS[value] ? t(VALUE_LABELS[value]) : value;

export type UnsupportedParts = { conditions: string[]; actions: string[]; exceptions: string[] };

// Kept unchanged on save
export function unsupportedParts(rule: MessageRule | undefined, t: T): UnsupportedParts {
  return {
    conditions: unmanagedKeys(rule?.conditions, MANAGED_PREDICATES).map(k => partLabel(k, t)),
    actions: unmanagedKeys(rule?.actions, MANAGED_ACTIONS).map(k => partLabel(k, t)),
    exceptions: unmanagedKeys(rule?.exceptions, MANAGED_PREDICATES).map(k => partLabel(k, t)),
  };
}

export const hasUnsupported = (p: UnsupportedParts) => p.conditions.length > 0 || p.actions.length > 0 || p.exceptions.length > 0;

const sizeText = (value?: number | null) => typeof value === "number" && value > 0 ? String(value) : "";

export function toPredicatesDraft(p?: MessageRulePredicates | null): PredicatesDraft {
  const source = p || {};
  return {
    ...Object.fromEntries(RECIPIENT_PREDICATES.map(k => [k, source[k] || []])) as Record<RecipientPredicate, Recipient[]>,
    ...Object.fromEntries(PHRASE_PREDICATES.map(k => [k, source[k] || []])) as Record<PhrasePredicate, string[]>,
    ...Object.fromEntries(FLAG_PREDICATES.map(k => [k, Boolean(source[k])])) as Record<FlagPredicate, boolean>,
    importance: source.importance || "",
    sensitivity: source.sensitivity || "",
    messageActionFlag: source.messageActionFlag || "",
    sizeMin: sizeText(source.withinSizeRange?.minimumSize),
    sizeMax: sizeText(source.withinSizeRange?.maximumSize),
  };
}

export function toDraft(rule?: MessageRule): RuleDraft {
  const a = rule?.actions || {};
  return {
    displayName: rule?.displayName || "",
    isEnabled: rule?.isEnabled !== false,
    conditions: toPredicatesDraft(rule?.conditions),
    exceptions: toPredicatesDraft(rule?.exceptions),
    moveToFolder: a.moveToFolder || "",
    copyToFolder: a.copyToFolder || "",
    markAsRead: Boolean(a.markAsRead),
    deleteMessage: Boolean(a.delete),
    permanentDelete: Boolean(a.permanentDelete),
    forwardTo: a.forwardTo || [],
    forwardAsAttachmentTo: a.forwardAsAttachmentTo || [],
    redirectTo: a.redirectTo || [],
    assignCategories: a.assignCategories || [],
    markImportance: a.markImportance || "",
    // On by default for a new rule only, Graph leaves the action out when it is off
    stopProcessingRules: rule?.id ? Boolean(a.stopProcessingRules) : a.stopProcessingRules !== false,
  };
}

const recipients = (list: Recipient[]) => list.map(r => ({ emailAddress: { address: r.emailAddress?.address, name: r.emailAddress?.name || r.emailAddress?.address } }));

// One phrase per entry, whatever characters it contains
export const cleanPhrases = (list: string[]) => [...new Set(list.map(x => x.trim()).filter(Boolean))];

const sizeValue = (text: string) => { const n = Math.floor(Number(text)); return Number.isFinite(n) && n > 0 ? n : null; };

export const validSizeRange = (draft: PredicatesDraft) => {
  const min = sizeValue(draft.sizeMin);
  const max = sizeValue(draft.sizeMax);
  return min === null || max === null || max >= min;
};

export function toPredicates(draft: PredicatesDraft, original?: MessageRulePredicates | null): MessageRulePredicates {
  const result: MessageRulePredicates = unmanaged(original, MANAGED_PREDICATES);
  RECIPIENT_PREDICATES.forEach(k => { if (draft[k].length) result[k] = recipients(draft[k]); });
  PHRASE_PREDICATES.forEach(k => { const list = cleanPhrases(draft[k]); if (list.length) result[k] = list; });
  FLAG_PREDICATES.forEach(k => { if (draft[k]) result[k] = true; });
  if (draft.importance) result.importance = draft.importance;
  if (draft.sensitivity) result.sensitivity = draft.sensitivity;
  if (draft.messageActionFlag) result.messageActionFlag = draft.messageActionFlag;
  const min = sizeValue(draft.sizeMin);
  const max = sizeValue(draft.sizeMax);
  if (min !== null || max !== null) result.withinSizeRange = { ...(min !== null ? { minimumSize: min } : {}), ...(max !== null ? { maximumSize: max } : {}) };
  return result;
}

export const hasPredicates = (draft: PredicatesDraft, original?: MessageRulePredicates | null) => Object.keys(toPredicates(draft, original)).length > 0;

// Graph replaces conditions, actions and exceptions as a whole, so carry over what the editor doesn't manage
export function toRule(draft: RuleDraft, sequence: number, original?: MessageRule): MessageRule {
  const conditions = toPredicates(draft.conditions, original?.conditions);
  const exceptions = toPredicates(draft.exceptions, original?.exceptions);
  const actions: MessageRuleActions = { ...unmanaged(original?.actions, MANAGED_ACTIONS), stopProcessingRules: draft.stopProcessingRules };
  if (draft.moveToFolder) actions.moveToFolder = draft.moveToFolder;
  if (draft.copyToFolder) actions.copyToFolder = draft.copyToFolder;
  if (draft.markAsRead) actions.markAsRead = true;
  if (draft.deleteMessage) actions.delete = true;
  if (draft.permanentDelete) actions.permanentDelete = true;
  if (draft.forwardTo.length) actions.forwardTo = recipients(draft.forwardTo);
  if (draft.forwardAsAttachmentTo.length) actions.forwardAsAttachmentTo = recipients(draft.forwardAsAttachmentTo);
  if (draft.redirectTo.length) actions.redirectTo = recipients(draft.redirectTo);
  if (draft.assignCategories.length) actions.assignCategories = draft.assignCategories;
  if (draft.markImportance) actions.markImportance = draft.markImportance as Importance;
  const rule: MessageRule = { displayName: draft.displayName.trim(), sequence, isEnabled: draft.isEnabled, conditions, actions };
  // An empty object clears the exceptions of an existing rule
  if (Object.keys(exceptions).length > 0 || unmanagedKeys(original?.exceptions, []).length > 0) rule.exceptions = exceptions;
  return rule;
}

export function draftHasCondition(draft: RuleDraft, original?: MessageRule): boolean {
  return hasPredicates(draft.conditions, original?.conditions);
}

export function draftHasAction(draft: RuleDraft, original?: MessageRule): boolean {
  return Boolean(draft.moveToFolder || draft.copyToFolder || draft.markAsRead || draft.deleteMessage || draft.permanentDelete || draft.forwardTo.length
    || draft.forwardAsAttachmentTo.length || draft.redirectTo.length || draft.assignCategories.length || draft.markImportance
    || unmanagedKeys(original?.actions, MANAGED_ACTIONS).length);
}

const names = (list: Recipient[]) => list.map(r => r.emailAddress?.name || r.emailAddress?.address).join(", ");
const addresses = (list: Recipient[]) => list.map(r => r.emailAddress?.address).join(", ");

function describePredicates(p: MessageRulePredicates, t: T): string[] {
  const parts: string[] = [];
  if (p.fromAddresses?.length) parts.push(t("from {{list}}", { list: names(p.fromAddresses) }));
  if (p.sentToAddresses?.length) parts.push(t("to {{list}}", { list: names(p.sentToAddresses) }));
  if (p.senderContains?.length) parts.push(t("sender contains {{list}}", { list: p.senderContains.join(", ") }));
  if (p.recipientContains?.length) parts.push(t("recipient contains {{list}}", { list: p.recipientContains.join(", ") }));
  if (p.subjectContains?.length) parts.push(t("subject contains {{list}}", { list: p.subjectContains.join(", ") }));
  if (p.bodyContains?.length) parts.push(t("body contains {{list}}", { list: p.bodyContains.join(", ") }));
  if (p.bodyOrSubjectContains?.length) parts.push(t("subject or body contains {{list}}", { list: p.bodyOrSubjectContains.join(", ") }));
  if (p.headerContains?.length) parts.push(t("header contains {{list}}", { list: p.headerContains.join(", ") }));
  if (p.importance) parts.push(t("importance is {{value}}", { value: valueLabel(p.importance, t) }));
  if (p.sensitivity) parts.push(t("sensitivity is {{value}}", { value: valueLabel(p.sensitivity, t) }));
  if (p.hasAttachments) parts.push(t("has attachments"));
  if (p.messageActionFlag) parts.push(t("is flagged"));
  if (p.sentToMe) parts.push(t("sent to me"));
  if (p.sentOnlyToMe) parts.push(t("sent only to me"));
  if (p.sentCcMe) parts.push(t("I'm on the Cc line"));
  if (p.sentToOrCcMe) parts.push(t("I'm on the To or Cc line"));
  if (p.notSentToMe) parts.push(t("I'm not on the To line"));
  if (p.isMeetingRequest) parts.push(t("is a meeting invitation"));
  if (p.isMeetingResponse) parts.push(t("is a meeting response"));
  if (p.isAutomaticReply) parts.push(t("is an automatic reply"));
  const min = p.withinSizeRange?.minimumSize;
  const max = p.withinSizeRange?.maximumSize;
  if (min) parts.push(t("at least {{size}} KB", { size: min }));
  if (max) parts.push(t("at most {{size}} KB", { size: max }));
  parts.push(...unmanagedKeys(p, MANAGED_PREDICATES).map(k => partLabel(k, t)));
  return parts;
}

export function describeRule(rule: MessageRule, folderName: (id: string) => string, t: T): string {
  const a = rule.actions || {};
  const conds = describePredicates(rule.conditions || {}, t);
  const acts: string[] = [];
  if (a.moveToFolder) acts.push(t("move to {{folder}}", { folder: folderName(a.moveToFolder) }));
  if (a.copyToFolder) acts.push(t("copy to {{folder}}", { folder: folderName(a.copyToFolder) }));
  if (a.forwardTo?.length) acts.push(t("forward to {{list}}", { list: addresses(a.forwardTo) }));
  if (a.forwardAsAttachmentTo?.length) acts.push(t("forward as attachment to {{list}}", { list: addresses(a.forwardAsAttachmentTo) }));
  if (a.redirectTo?.length) acts.push(t("redirect to {{list}}", { list: addresses(a.redirectTo) }));
  if (a.assignCategories?.length) acts.push(t("categorize as {{list}}", { list: a.assignCategories.join(", ") }));
  if (a.markAsRead) acts.push(t("mark as read"));
  if (a.markImportance) acts.push(t("mark importance {{value}}", { value: valueLabel(a.markImportance, t) }));
  if (a.delete) acts.push(t("delete"));
  if (a.permanentDelete) acts.push(t("delete permanently"));
  acts.push(...unmanagedKeys(a, MANAGED_ACTIONS).map(k => partLabel(k, t)));
  const excepts = describePredicates(rule.exceptions || {}, t);
  const exceptions = excepts.length ? ` (${t("except if {{list}}", { list: excepts.join(" · ") })})` : "";
  return `${conds.join(" · ") || t("all messages")} → ${acts.join(", ")}${exceptions}`;
}

// Folders a rule moves or copies to that are not in the given list, i.e. were deleted
export function missingFolders(rule: MessageRule, folderIds: ReadonlySet<string>): string[] {
  return [rule.actions?.moveToFolder, rule.actions?.copyToFolder].filter((id): id is string => Boolean(id) && !folderIds.has(id!));
}

// What "Always move" and "Block sender" create
export function senderRule(address: string, folderId: string, displayName: string): MessageRule {
  return {
    displayName,
    sequence: 1,
    isEnabled: true,
    conditions: { senderContains: [address] },
    actions: { moveToFolder: folderId, stopProcessingRules: true },
  };
}

// Rules that do nothing but move the mail of some senders to Junk Email
export function isBlockRule(rule: MessageRule, junkFolderId: string | undefined): boolean {
  return Boolean(junkFolderId) && rule.actions?.moveToFolder === junkFolderId
    && unmanagedKeys(rule.actions, ["moveToFolder", "stopProcessingRules"]).length === 0
    && Boolean(rule.conditions?.senderContains?.length) && unmanagedKeys(rule.conditions, ["senderContains"]).length === 0
    && unmanagedKeys(rule.exceptions, []).length === 0;
}

export type BlockedSender = { address: string; rule: MessageRule };

export function blockedSenders(rules: MessageRule[], junkFolderId: string | undefined): BlockedSender[] {
  return rules
    .filter(rule => isBlockRule(rule, junkFolderId))
    .flatMap(rule => rule.conditions!.senderContains!.map(address => ({ address, rule })))
    .sort((a, b) => a.address.localeCompare(b.address));
}
