// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH
import { MailFolder, Message } from 'microsoft-graph';

export type MessageCategory = {
  id?: string;
  displayName: string;
  color: string;
}

export type WellKnownFolderName =
  | "inbox"
  | "drafts"
  | "sentitems"
  | "deleteditems"
  | "junkemail"
  | "archive"
  | "outbox"
  | "conversationhistory"
  | "scheduled"
  | "custom";

// Order doubles as the folder pane order
export const WELL_KNOWN_FOLDERS: Exclude<WellKnownFolderName, "custom">[] = [
  "inbox",
  "drafts",
  "sentitems",
  "deleteditems",
  "junkemail",
  "archive",
  "conversationhistory",
  "scheduled",
  "outbox",
];

// PidTagSensitivity, the message resource has no property for it. The order is the stored number.
export const SENSITIVITY_PROPERTY = "Integer 0x0036";
export const SENSITIVITIES = ["normal", "personal", "private", "confidential"] as const;
export type MessageSensitivity = typeof SENSITIVITIES[number];

export type ExtendedMailFolder = Omit<MailFolder, "childFolders"> & {
  wellKnownName: WellKnownFolderName;
  childFolders?: ExtendedMailFolder[] | null;
};

export type FolderMessage = Message & {
  folderId?: string;
};

export type MessageListParams = {
  filter?: string;
  search?: string;
  orderby?: string;
  skip?: number;
  top?: number;
};
