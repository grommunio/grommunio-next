// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Attachment, Importance, Message, OutlookCategory, Recipient } from "microsoft-graph";
import type { ExtendedMailFolder, MessageSensitivity } from "../../types/messages";

export type MailFilter = "all" | "unread" | "flagged" | "attachments" | "tome" | `category:${string}`;

export type FlagPreset = "today" | "tomorrow" | "thisWeek" | "nextWeek" | "noDate" | "complete" | "clear";

export type Inference = "focused" | "other";

export type SweepMode = "all" | "allAndFuture" | "keepLatest" | "olderThan10Days";

export type MailSortField = "receivedDateTime" | "from" | "subject" | "importance" | "hasAttachments";

export type MailSort = {
  field: MailSortField;
  direction: "asc" | "desc";
};

export type MessageList = {
  key: string;
  folderId?: string;
  search?: string;
  filter: MailFilter;
  inference?: Inference;
  // Graph can't combine other sorts with a filter
  sort: MailSort;
  ids: string[];
  // Pinned messages of the folder that lie outside the loaded pages
  pinnedIds?: string[];
  nextLink?: string;
  total?: number;
  // Results of older loads are dropped
  requestId?: string;
  loading: boolean;
  loadingMore: boolean;
  loadMoreError?: string;
  loaded: boolean;
  error?: string;
  // First page is being compared with the server in the background
  refreshing?: boolean;
  checkedAt?: number;
};

export type ReadingPanePosition = "right" | "bottom" | "off";

export type MailPrefs = {
  readingPane: ReadingPanePosition;
  density: "comfortable" | "compact";
  markAsRead: "onSelect" | "afterDelay" | "never";
  markAsReadDelay: number;
  focusedInbox: boolean;
  focusedTab: Inference;
  showPreview: boolean;
  showAvatars: boolean;
  signature: string;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  confirmDelete: boolean;
  desktopNotifications: boolean;
  // The same for reminders that are due
  reminderNotifications: boolean;
  blockRemoteImages: boolean;
  listWidth: number;
  // Of the list above a reading pane at the bottom
  listHeight: number;
  folderPaneWidth: number;
  folderPaneVisible: boolean;
  conversationView: boolean;
  conversationOrder: ConversationOrder;
  // Seconds a sent message can still be taken back, 0 sends at once
  undoSendDelay: number;
  templates: MailTemplate[];
};

// Text kept for reuse in new messages
export type MailTemplate = {
  id: string;
  title: string;
  html: string;
};

export type ConversationOrder = "newestFirst" | "oldestFirst";

export type ConversationLoadState = {
  loading: boolean;
  loaded: boolean;
  error?: string;
};

export type ComposeMode = "new" | "reply" | "replyAll" | "forward" | "draft";

export type ComposeDraft = {
  toRecipients: Recipient[];
  ccRecipients: Recipient[];
  bccRecipients: Recipient[];
  replyTo: Recipient[];
  subject: string;
  // Always HTML for the editor, plainText says how it is sent
  body: string;
  plainText: boolean;
  importance: Importance;
  sensitivity: MessageSensitivity;
  isReadReceiptRequested: boolean;
  isDeliveryReceiptRequested: boolean;
  attachments: Attachment[];
};

// A file on its way to the draft. progress is 0 to 1, small files only report the end.
export type ComposeUpload = {
  id: string;
  name: string;
  size: number;
  progress: number;
  error?: string;
};

export type ComposeState = {
  key: number;
  mode: ComposeMode;
  draftId?: string;
  originalId?: string;
  status: "creating" | "ready" | "saving" | "sending" | "error";
  // Follows every save, a remounted form starts from it
  initial: ComposeDraft;
  uploads: ComposeUpload[];
  lastSaved?: number;
  requestId?: string;
  error?: string;
  minimized: boolean;
};

// A saved draft that stays at hand while another message is written
export type OpenDraft = {
  draftId: string;
  subject: string;
};

export type FavoritePerson = {
  name: string;
  address: string;
};

// The folder tells which list has to fetch the message
export type PinnedMessage = {
  id: string;
  folderId?: string;
};

export type DeleteRequest = {
  ids: string[];
  permanent: boolean;
  hard: boolean;
};

export type FolderSyncState = {
  deltaLink?: string;
  since?: number;
  syncing?: boolean;
};

export type MailState = {
  folders: ExtendedMailFolder[];
  foldersLoading: boolean;
  foldersLoaded: boolean;
  foldersError?: string;
  // Latest folder load, results of older ones are dropped
  foldersRequestId?: string;
  // Changed locally while a load was running
  foldersOutdated?: boolean;
  // Favorites outside the loaded tree
  detachedFolders: Record<string, ExtendedMailFolder>;
  expandedFolders: string[];
  favoriteFolders: string[];
  // Their mail is one click away, as a search
  favoritePeople: FavoritePerson[];
  favoriteCategories: string[];
  messages: Record<string, Message>;
  loadedDetails: Record<string, boolean>;
  loadingDetails: Record<string, boolean>;
  detailsError: Record<string, string>;
  lists: Record<string, MessageList>;
  categories: OutlookCategory[];
  categoriesLoaded: boolean;
  pinned: string[];
  pinFolders: Record<string, string>;
  selection: string[];
  // Sort the user picked per folder, kept across reloads
  folderSorts: Record<string, MailSort>;
  // Folders being emptied or marked as read
  busyFolders: string[];
  compose: ComposeState | null;
  // Tabs next to the message being written
  openDrafts: OpenDraft[];
  prefs: MailPrefs;
  lastSync: number;
  // Arrived through sync since the list was opened
  newArrivals: string[];
  // The latest of them, newest first, for the notifications in the top bar
  recentArrivals: string[];
  // Kept across list reloads
  sync: Record<string, FolderSyncState>;
  conversations: Record<string, ConversationLoadState>;
  // An in-flight sync must not bring these back
  removedIds: string[];
  // Never announced as new mail
  movedIds: string[];
  deleteConfirm: DeleteRequest | null;
  // The mailbox rejected a deferred send time
  scheduleSendUnsupported: boolean;
};
