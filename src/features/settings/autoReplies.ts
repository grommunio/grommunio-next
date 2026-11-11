// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { AutomaticRepliesSetting } from "microsoft-graph";
import { graphDateToDate } from "../calendar/dates";

// `edited` outlives the editor, so hiding the editor doesn't wipe the message
export function externalReplyMessage(sameExternal: boolean, internal: string, edited: string | null, stored?: string | null): string {
  if (sameExternal) return internal;
  return edited ?? stored ?? "";
}

// Personal mailboxes have no organization, "none" would send no replies at all
export const personalAudience = (contactsOnly: boolean): NonNullable<AutomaticRepliesSetting["externalAudience"]> => contactsOnly ? "contactsOnly" : "all";

// A schedule counts only while it is running
export function autoRepliesActive(setting: AutomaticRepliesSetting | null | undefined, now = new Date()): boolean {
  if (!setting || !setting.status || setting.status === "disabled") return false;
  if (setting.status !== "scheduled") return true;
  const start = setting.scheduledStartDateTime?.dateTime ? graphDateToDate(setting.scheduledStartDateTime) : null;
  const end = setting.scheduledEndDateTime?.dateTime ? graphDateToDate(setting.scheduledEndDateTime) : null;
  return (!start || start <= now) && (!end || end > now);
}

// Only the status changes, the messages and the audience stay stored
export function autoRepliesOff(setting: AutomaticRepliesSetting): AutomaticRepliesSetting {
  return {
    status: "disabled",
    externalAudience: setting.externalAudience || "none",
    internalReplyMessage: setting.internalReplyMessage || "",
    externalReplyMessage: setting.externalReplyMessage || "",
  };
}
