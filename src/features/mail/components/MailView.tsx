// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, CircularProgress, Drawer, useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { MailOutline } from "@mui/icons-material";
import { KeyboardEvent, MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useStore } from "react-redux";
import type { Message } from "microsoft-graph";
import { RootState, useTypeDispatch, useTypeSelector } from "../../../store";
import { useGlobalSearch, useSearchContext } from "../../../components/layout/SearchContext";
import useKeyboardShortcuts from "../../../hooks/useKeyboardShortcuts";
import useOnline from "../../../hooks/useOnline";
import EmptyState from "../../../components/common/EmptyState";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import FolderPane, { folderLabel } from "./FolderPane";
import SearchOptions from "./SearchOptions";
import DraftTabs from "./DraftTabs";
import MailPopout from "./MailPopout";
import MessageList from "./MessageList";
import MessageView from "./MessageView";
import ConversationView from "./ConversationView";
import type { ConversationAction } from "./ConversationListItem";
import Compose from "./Compose";
import MailToolbar from "./MailToolbar";
import MessageActionsMenu from "./MessageActionsMenu";
import PaneSplitter from "./PaneSplitter";
import useMailActions from "../useMailActions";
import useMarkAsRead from "../useMarkAsRead";
import {
  buildRows, ConversationGroup, conversationRowId, conversationViewApplies, flatRows, ListRow, rowIds, rowMessage,
  selectedRowId as findSelectedRow,
} from "../conversations";
import { flagForPreset, folderSlug, isFlagSet, MESSAGE_DRAG, openPopout, popoutKind } from "../utils";
import { clampWidth, FOLDER_PANE_BREAKPOINT, FOLDER_PANE_WIDTH, LIST_HEIGHT, LIST_WIDTH, READING_PANE_MIN } from "../prefs";
import { makeSelectConversationGroups, makeSelectListMessages, selectFlatFolders } from "../selectors";
import { buildSearchQuery, defaultSearchScope, EMPTY_SEARCH_FILTERS, SearchFilters, SearchScope } from "../search";
import {
  categoryFilter, clearSearchLists, clearSelection, composeMinimized, deleteConfirmClosed, deleteMessages, findFolder, findWellKnownFolder, listKey, loadCategories,
  loadChildFolders, loadFolders, loadMessageDetails, loadMessages, loadMoreMessages, moveMessages, requestDelete, revalidateList,
  setListFilter, setListSort, setSelection, startCompose, syncFolder, toggleSelection, togglePinned, updateMessages, updatePrefs,
} from "../mailSlice";
import { getMailFolder } from "../../../api/folders";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import type { FavoritePerson, Inference, MailFilter, MailSort } from "../types";
import { ExtendedMailFolder, WELL_KNOWN_FOLDERS } from "../../../types/messages";

const SYNC_INTERVAL = 30000;
const HIDDEN_SYNC_INTERVAL = 120000;
const REVALIDATE_INTERVAL = 180000;



// Plural forms used by the delete confirmation:
// t("{{count}} messages will be deleted permanently_one")
// t("{{count}} messages will be deleted permanently_other")
// t("{{count}} messages will be moved to Deleted Items_one")
// t("{{count}} messages will be moved to Deleted Items_other")
const MailView = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const store = useStore<RootState>();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ folder?: string; messageId?: string }>();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  // Three panes do not fit, the folders open as a drawer
  const folderDrawerOnly = useMediaQuery(`(max-width:${FOLDER_PANE_BREAKPOINT - 0.05}px)`);
  const { setQuery } = useSearchContext();

  // Narrow selectors, the whole slice would re-render on every change
  const folders = useTypeSelector(state => state.mail.folders);
  const foldersLoaded = useTypeSelector(state => state.mail.foldersLoaded);
  const prefs = useTypeSelector(state => state.mail.prefs);
  const selection = useTypeSelector(state => state.mail.selection);
  const pinned = useTypeSelector(state => state.mail.pinned);
  const compose = useTypeSelector(state => state.mail.compose);
  const composeOpen = Boolean(compose && !compose.minimized);
  const deleteConfirm = useTypeSelector(state => state.mail.deleteConfirm);
  // Text from the search box, filters are added to it
  const [searchText, setSearchText] = useState("");
  const [searchFilters, setSearchFilters] = useState<SearchFilters>(EMPTY_SEARCH_FILTERS);
  // Until the user picks one the scope follows the folder
  const [scopeChoice, setScopeChoice] = useState<SearchScope>();
  const focusedTab = prefs.focusedTab;
  // Widths while a splitter is dragged, the prefs are written on release
  const [resizing, setResizing] = useState<{ folderPaneWidth?: number; listWidth?: number; listHeight?: number }>({});
  const [contextMenu, setContextMenu] = useState<{ position: { top: number; left: number }; ids: string[] } | null>(null);
  const [more, setMore] = useState<{ anchor: HTMLElement; id: string; bodyHtml?: string } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // Picked from the rows of an expanded conversation
  const [childSelected, setChildSelected] = useState(false);
  // Tagged with the message id so a stale body never gets printed
  const [body, setBody] = useState<{ id: string; html: string } | null>(null);
  const [composeFullscreen, setComposeFullscreen] = useState(false);
  const [folderDrawer, setFolderDrawer] = useState(false);

  const folder = useMemo(() => {
    const slug = params.folder;
    if (!slug) return undefined;
    if ((WELL_KNOWN_FOLDERS as string[]).includes(slug)) return folders.find(f => f.wellKnownName === slug);
    return findFolder(folders, decodeURIComponent(slug));
  }, [folders, params.folder]);
  const inboxId = useMemo(() => findWellKnownFolder(folders, "inbox")?.id || undefined, [folders]);

  const messageId = params.messageId ? decodeURIComponent(params.messageId) : undefined;
  const search = searchText ? buildSearchQuery(searchText, searchFilters) : "";
  const searchScope = scopeChoice ?? defaultSearchScope(folder?.wellKnownName);
  // What the shown list belongs to, the whole mailbox for a search in all folders
  const listFolderId = search && searchScope === "all" ? undefined : folder?.id;
  const key = listKey(listFolderId, search || undefined);
  const list = useTypeSelector(state => state.mail.lists[key]);
  const selectListMessages = useMemo(() => makeSelectListMessages(key), [key]);
  const messages = useTypeSelector(selectListMessages);
  const selectGroups = useMemo(() => makeSelectConversationGroups(key), [key]);
  const groups = useTypeSelector(selectGroups);
  const conversationMode = conversationViewApplies(prefs.conversationView, folder?.wellKnownName, Boolean(search));
  const rows = useMemo(() => conversationMode ? buildRows(groups, expanded) : flatRows(messages), [conversationMode, groups, expanded, messages]);
  const selectedMessage = useTypeSelector(state => messageId ? state.mail.messages[messageId] : undefined);
  const selectedError = useTypeSelector(state => messageId ? state.mail.detailsError[messageId] : undefined);
  const selectedLoading = useTypeSelector(state => messageId ? state.mail.loadingDetails[messageId] : false);

  useEffect(() => {
    dispatch(loadFolders());
    dispatch(loadCategories());
  }, []);

  // Keeps ?q= and ?settings= in the address
  const withSearch = useCallback((pathname: string) => ({ pathname, search: location.search }), [location.search]);

  useEffect(() => {
    if (foldersLoaded && !params.folder) {
      navigate(withSearch("/mail/inbox"), { replace: true });
    }
  }, [foldersLoaded, params.folder]);

  // Nested folder not loaded yet, or a deleted one
  const resolving = useRef<string | null>(null);
  useEffect(() => {
    const slug = params.folder;
    if (!foldersLoaded || !slug || folder || resolving.current === slug) return;
    resolving.current = slug;
    const fallback = () => navigate(withSearch("/mail/inbox"), { replace: true });
    if ((WELL_KNOWN_FOLDERS as string[]).includes(slug)) return fallback();
    const reveal = async (id: string, depth: number): Promise<void> => {
      const info = await getMailFolder(id);
      const parentId = info.parentFolderId;
      if (!parentId || depth > 10) throw new Error("not found");
      if (!findFolder(store.getState().mail.folders, parentId)) await reveal(parentId, depth + 1);
      await dispatch(loadChildFolders(parentId)).unwrap();
    };
    reveal(decodeURIComponent(slug), 0)
      .then(() => { if (!findFolder(store.getState().mail.folders, decodeURIComponent(slug))) fallback(); })
      .catch(fallback);
  }, [foldersLoaded, folder, params.folder]);

  // Navigated here with recipients, from contacts or the calendar
  useEffect(() => {
    const state = location.state as { compose?: { to?: string | string[]; subject?: string } } | null;
    if (state?.compose) {
      const to = [state.compose.to || []].flat().map(address => ({ emailAddress: { address } }));
      dispatch(startCompose({ mode: "new", to, subject: state.compose.subject }));
      navigate(withSearch(location.pathname), { replace: true, state: null });
    }
  }, [location.state]);

  // Focused/Other tab is kept apart from the user's filter so both apply
  const inference: Inference | null = folder?.wellKnownName === "inbox" && prefs.focusedInbox && !search ? focusedTab : null;
  useEffect(() => {
    if (!folder?.id && !search) return;
    const load = dispatch(loadMessages({ folderId: listFolderId, search: search || undefined, inference: search ? undefined : inference }));
    // Another folder or search: the answer to this one is no longer needed
    return () => load.abort();
  }, [listFolderId, folder?.id, search, inference]);

  // Sync only reports recent mail. Check the first page when a loaded folder is opened
  // again, when the tab comes back and every few minutes.
  useEffect(() => {
    if (!folder?.id || search) return;
    const check = () => { if (document.visibilityState === "visible") dispatch(revalidateList(key)); };
    check();
    const timer = setInterval(check, REVALIDATE_INTERVAL);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [key, folder?.id, search]);

  // The inbox is synced app-wide by useBackgroundMailSync
  const syncIds = useMemo(() => (!search && folder?.id && folder.id !== inboxId ? [folder.id] : []), [folder?.id, inboxId, search]);
  const online = useOnline();
  useEffect(() => {
    if (syncIds.length === 0 || !online) return;
    let last = 0;
    const run = () => {
      last = Date.now();
      syncIds.forEach(id => dispatch(syncFolder(id)));
    };
    // Hidden tabs sync slower so desktop notifications still arrive
    const tick = () => {
      if (document.visibilityState !== "visible" && Date.now() - last < HIDDEN_SYNC_INTERVAL) return;
      run();
    };
    const onVisibility = () => { if (document.visibilityState === "visible") run(); };
    run();
    const timer = setInterval(tick, SYNC_INTERVAL);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [syncIds.join("|"), list?.loaded, online]);

  const selectedRowId = conversationMode ? findSelectedRow(rows, messageId, childSelected) : messageId;
  const selectedRow = useMemo(() => rows.find(r => r.id === selectedRowId), [rows, selectedRowId]);
  // The conversation pane marks its expanded messages itself
  const conversationPane = conversationMode && Boolean(selectedMessage?.conversationId);

  // Expansion is per folder view
  useEffect(() => {
    setExpanded(new Set());
    setChildSelected(false);
    anchor.current = null;
  }, [key]);

  // Only on selection change so "mark as unread" sticks
  useMarkAsRead(selectedMessage?.id && !conversationPane ? [selectedMessage.id] : [], selectedMessage?.id);

  // The body callback fires after the open message rendered; tag it with that message
  const openId = useRef(messageId);
  openId.current = messageId;
  const handleBodyHtml = useCallback((html: string) => {
    if (openId.current) setBody({ id: openId.current, html });
  }, []);

  const endSearch = () => {
    setSearchText("");
    setSearchFilters(EMPTY_SEARCH_FILTERS);
    setScopeChoice(undefined);
  };

  const resetSearch = () => {
    endSearch();
    setQuery("");
  };

  const runSearch = (q: string) => {
    dispatch(clearSearchLists());
    // The same query does not change the key, so the load effect would not run again
    if (q && q === searchText) dispatch(loadMessages({ folderId: listFolderId, search, force: true }));
    if (!q) setSearchFilters(EMPTY_SEARCH_FILTERS);
    setSearchText(q);
  };

  useGlobalSearch(t("Search mail"), runSearch, endSearch);

  const folderList = useTypeSelector(selectFlatFolders);
  // Results from the whole mailbox say where each message is
  const folderNames = useMemo(() => search && searchScope === "all" ?
    Object.fromEntries(folderList.map(f => [f.id!, folderLabel(f, t)])) : undefined, [folderList, search, searchScope, t]);

  const handleFindFromSender = (address: string) => {
    const q = `from:${address}`;
    setQuery(q);
    runSearch(q);
    // Show the results where the message hides the list
    if (folder && messageId && (isMobile || prefs.readingPane === "off")) navigate(`/mail/${folderSlug(folder)}`);
  };

  const openMessage = useCallback((id: string, replace = false) => {
    if (folder) navigate(withSearch(`/mail/${folderSlug(folder)}/${encodeURIComponent(id)}`), { replace });
  }, [folder, navigate, withSearch]);

  const handleSelectFolder = useCallback((next: ExtendedMailFolder) => {
    dispatch(clearSelection());
    endSearch();
    setQuery("");
    setFolderDrawer(false);
    navigate(`/mail/${folderSlug(next)}`);
  }, [navigate, setQuery]);

  // Refs keep the memoised list items stable
  const latest = useRef({ rows, selectedRowId, selection, folder, openMessage, messageId });
  latest.current = { rows, selectedRowId, selection, folder, openMessage, messageId };

  // Reading another message keeps the one being written as a bar below the reading pane
  const setComposeAside = (openedId: string) => {
    const current = store.getState().mail.compose;
    if (!current || current.minimized || current.status === "creating" || current.status === "sending") return;
    if (openedId === latest.current.messageId) return;
    dispatch(composeMinimized(true));
  };

  // Row a Shift range starts at: the one last clicked, toggled or opened
  const anchor = useRef<string | null>(null);

  const selectRange = (rowId: string) => {
    const { rows, selectedRowId } = latest.current;
    const b = rows.findIndex(r => r.id === rowId);
    if (b === -1) return false;
    let a = rows.findIndex(r => r.id === anchor.current);
    if (a === -1) a = rows.findIndex(r => r.id === selectedRowId);
    // Nothing to start from: the range is this row and it becomes the anchor
    if (a === -1) {
      a = b;
      anchor.current = rowId;
    }
    dispatch(setSelection(Array.from(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).flatMap(rowIds)))));
    return true;
  };

  // Ctrl+click. The open message counts as selected, so the first one adds to it
  const toggleIds = (ids: string[], rowId: string) => {
    const { rows, selection, selectedRowId } = latest.current;
    anchor.current = rowId;
    const open = rows.find(r => r.id === selectedRowId);
    const current = selection.length === 0 && open && open.id !== rowId ? rowIds(open) : selection;
    const all = ids.every(id => current.includes(id));
    dispatch(setSelection(all ? current.filter(id => !ids.includes(id)) : Array.from(new Set([...current, ...ids]))));
  };

  const handleSelectMessage = useCallback((message: Message, e: MouseEvent | KeyboardEvent) => {
    const { selection, folder, openMessage } = latest.current;
    if (e.ctrlKey || e.metaKey) {
      toggleIds([message.id!], message.id!);
      return;
    }
    if (e.shiftKey && selectRange(message.id!)) return;
    anchor.current = message.id!;
    if (selection.length) dispatch(clearSelection());
    if (message.isDraft && folder?.wellKnownName === "drafts") {
      dispatch(startCompose({ mode: "draft", originalId: message.id! }));
      return;
    }
    setChildSelected(true);
    setComposeAside(message.id!);
    openMessage(message.id!);
  }, []);

  const handleSelectConversation = useCallback((group: ConversationGroup, e: MouseEvent | KeyboardEvent) => {
    const { selection, openMessage } = latest.current;
    if (e.ctrlKey || e.metaKey) {
      toggleIds(group.ids, conversationRowId(group.id));
      return;
    }
    if (e.shiftKey && selectRange(conversationRowId(group.id))) return;
    anchor.current = conversationRowId(group.id);
    if (selection.length) dispatch(clearSelection());
    setChildSelected(false);
    setComposeAside(group.latest.id!);
    openMessage(group.latest.id!);
  }, []);

  // Keyboard navigation replaces the history entry
  const handleNavigate = useCallback((row: ListRow) => {
    anchor.current = row.id;
    if (latest.current.selection.length) dispatch(clearSelection());
    setChildSelected(row.kind === "message" && Boolean(row.nested));
    setComposeAside(rowMessage(row).id!);
    latest.current.openMessage(rowMessage(row).id!, true);
  }, []);

  const handleExtendSelection = useCallback((from: ListRow, to: ListRow) => {
    if (!latest.current.rows.some(r => r.id === anchor.current)) anchor.current = from.id;
    selectRange(to.id);
  }, []);

  const handleToggleExpand = useCallback((group: ConversationGroup) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(group.id)) next.delete(group.id);
    else next.add(group.id);
    return next;
  }), []);

  const handleCheck = useCallback((message: Message) => {
    anchor.current = message.id!;
    dispatch(toggleSelection(message.id!));
  }, []);
  const handleCheckConversation = useCallback((group: ConversationGroup) => {
    const { selection } = latest.current;
    anchor.current = conversationRowId(group.id);
    const all = group.ids.every(id => selection.includes(id));
    dispatch(setSelection(all ? selection.filter(id => !group.ids.includes(id)) : Array.from(new Set([...selection, ...group.ids]))));
  }, []);
  const handleCheckAll = (checked: boolean) => dispatch(checked ? setSelection(messages.map(m => m.id!)) : clearSelection());

  const handleContextMenu = useCallback((message: Message, position: { top: number; left: number }) => {
    const { selection } = latest.current;
    const ids = selection.includes(message.id!) ? selection : [message.id!];
    setContextMenu({ position, ids });
  }, []);

  // The selection if it covers the conversation
  const conversationTargets = (group: ConversationGroup) => {
    const { selection } = latest.current;
    return group.ids.every(id => selection.includes(id)) ? selection : group.ids;
  };

  const handleConversationContextMenu = useCallback((group: ConversationGroup, position: { top: number; left: number }) => {
    setContextMenu({ position, ids: conversationTargets(group) });
  }, []);

  const handleConversationDragStart = useCallback((group: ConversationGroup, e: React.DragEvent) => {
    e.dataTransfer.setData(MESSAGE_DRAG, JSON.stringify(conversationTargets(group)));
    e.dataTransfer.effectAllowed = "move";
  }, []);

  const handleLoadMore = useCallback(() => dispatch(loadMoreMessages(key)), [key]);
  const handleRefresh = () => {
    dispatch(loadMessages({ folderId: listFolderId, search: search || undefined, force: true }));
    dispatch(loadFolders());
  };
  const handleFilter = (filter: MailFilter) => {
    dispatch(setListFilter({ key, filter }));
    dispatch(loadMessages({ folderId: folder?.id, filter, force: true }));
  };
  const handleSort = (sort: MailSort) => {
    dispatch(setListSort({ key, sort }));
    dispatch(loadMessages({ folderId: folder?.id, sort, force: true }));
  };

  const handleDragStart = useCallback((message: Message, e: React.DragEvent) => {
    const { selection } = latest.current;
    const ids = selection.includes(message.id!) ? selection : [message.id!];
    e.dataTransfer.setData(MESSAGE_DRAG, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "move";
  }, []);

  const targetIds = useMemo(() => selection.length ? selection :
    selectedRow?.kind === "conversation" ? selectedRow.group.ids :
      messageId ? [messageId] : [], [selection, messageId, selectedRow]);
  const actions = useMailActions(targetIds);
  // Reply and forward use the open message when a conversation is the target
  const replyIds = useMemo(() => selection.length ? selection : messageId ? [messageId] : [], [selection, messageId]);
  const replyActions = useMailActions(replyIds);

  // Hover actions act on that one message, not the selection
  const itemDelete = useCallback((m: Message) => dispatch(requestDelete([m.id!])), []);
  const itemArchive = useCallback((m: Message) => {
    const archive = findWellKnownFolder(store.getState().mail.folders, "archive");
    if (archive?.id) dispatch(moveMessages({ ids: [m.id!], destinationId: archive.id }));
    // t("This mailbox has no archive folder")
    else dispatch(pushAlertStack({ message: "This mailbox has no archive folder", severity: "warning" }));
  }, []);
  const itemToggleFlag = useCallback((m: Message) => dispatch(updateMessages({ ids: [m.id!], props: { flag: flagForPreset(isFlagSet(m) ? "clear" : "noDate") } })), []);
  const itemToggleRead = useCallback((m: Message) => dispatch(updateMessages({ ids: [m.id!], props: { isRead: !m.isRead } })), []);
  const itemTogglePin = useCallback((m: Message) => dispatch(togglePinned(m.id!)), []);
  // Double click. Drafts open in the editor instead.
  const itemOpenWindow = useCallback((m: Message) => {
    const { folder } = latest.current;
    if (m.isDraft || !folder) return;
    // t("The browser blocked the new window")
    if (!openPopout("message", folderSlug(folder), m.id!)) dispatch(pushAlertStack({ message: "The browser blocked the new window", severity: "warning" }));
  }, []);

  // Hover actions of a conversation row act on all its messages in the folder
  const conversationAction = useCallback((group: ConversationGroup, action: ConversationAction) => {
    const ids = group.ids;
    switch (action) {
    case "delete": dispatch(requestDelete(ids)); break;
    case "archive": {
      const archive = findWellKnownFolder(store.getState().mail.folders, "archive");
      if (archive?.id) dispatch(moveMessages({ ids, destinationId: archive.id }));
      else dispatch(pushAlertStack({ message: "This mailbox has no archive folder", severity: "warning" }));
      break;
    }
    case "flag":
      dispatch(updateMessages({ ids, props: { flag: flagForPreset(group.flagged || group.completed ? "clear" : "noDate") } }));
      break;
    case "read": {
      const isRead = group.unread > 0;
      const changed = group.messages.filter(m => Boolean(m.isRead) !== isRead).map(m => m.id!);
      if (changed.length) dispatch(updateMessages({ ids: changed, props: { isRead } }));
      break;
    }
    }
  }, []);

  // Deep link to a message outside the loaded page
  const prevIds = useRef<string[]>([]);
  useEffect(() => {
    if (!foldersLoaded || !messageId || selectedMessage || selectedError || prevIds.current.includes(messageId)) return;
    dispatch(loadMessageDetails(messageId));
  }, [foldersLoaded, messageId, Boolean(selectedMessage), selectedError]);

  // Move on once the current message disappears or fails to load
  useEffect(() => {
    if (messageId && list?.loaded && !messages.some(m => m.id === messageId) && !selectedMessage &&
      (prevIds.current.includes(messageId) || selectedError)) {
      const idx = prevIds.current.indexOf(messageId);
      const next = idx === -1 ? undefined : messages[Math.min(idx, messages.length - 1)];
      if (folder) navigate(withSearch(`/mail/${folderSlug(folder)}${next ? "/" + encodeURIComponent(next.id!) : ""}`), { replace: true });
    }
    prevIds.current = messages.map(m => m.id!);
  }, [messages, messageId, selectedMessage, list?.loaded, selectedError]);

  const moveSelection = (delta: number) => {
    if (rows.length === 0) return;
    const idx = selectedRowId ? rows.findIndex(r => r.id === selectedRowId) : -1;
    const next = rows[Math.max(0, Math.min(rows.length - 1, idx + delta))];
    if (next) handleNavigate(next);
  };

  useKeyboardShortcuts([
    { key: "n", handler: () => dispatch(startCompose({ mode: "new" })) },
    { key: "r", handler: () => replyIds.length === 1 && replyActions.reply() },
    { key: "a", shift: true, handler: () => replyIds.length === 1 && replyActions.replyAll() },
    { key: "f", handler: () => replyIds.length === 1 && replyActions.forward() },
    { key: "Delete", handler: () => actions.remove() },
    { key: "Delete", shift: true, handler: () => actions.remove(true) },
    { key: "e", handler: () => actions.archive() },
    { key: "u", handler: () => actions.toggleRead() },
    { key: "i", handler: () => actions.toggleFlag() },
    { key: "j", handler: () => moveSelection(1) },
    { key: "k", handler: () => moveSelection(-1) },
    { key: "ArrowDown", handler: () => moveSelection(1) },
    { key: "ArrowUp", handler: () => moveSelection(-1) },
    { key: "a", ctrl: true, handler: () => handleCheckAll(true) },
    { key: "Escape", handler: () => { dispatch(clearSelection()); if (search) resetSearch(); } },
  ], !composeOpen && !contextMenu && !more && !deleteConfirm);

  const paneOpen = Boolean(messageId || composeOpen);
  const showFolderPane = prefs.folderPaneVisible && !folderDrawerOnly;
  const showList = !isMobile || !paneOpen;
  const showPane = prefs.readingPane !== "off" ? (!isMobile || paneOpen) : paneOpen;
  const paneVertical = prefs.readingPane === "bottom" && !isMobile;

  const folderPaneWidth = clampWidth(resizing.folderPaneWidth ?? prefs.folderPaneWidth, FOLDER_PANE_WIDTH);
  const listWidth = clampWidth(resizing.listWidth ?? prefs.listWidth, LIST_WIDTH);
  // Next to the reading pane the list has a width of its own
  const listResizable = !isMobile && prefs.readingPane === "right";
  const listHeight = clampWidth(resizing.listHeight ?? prefs.listHeight, LIST_HEIGHT);
  const commitWidths = (widths: { folderPaneWidth?: number; listWidth?: number; listHeight?: number }) => {
    dispatch(updatePrefs(widths));
    setResizing({});
  };

  // Favorite people open as a search over the whole mailbox
  const handleSelectPerson = (person: FavoritePerson) => {
    const q = `from:${person.address}`;
    setFolderDrawer(false);
    setScopeChoice("all");
    setQuery(q);
    runSearch(q);
    if (folder && messageId && (isMobile || prefs.readingPane === "off")) navigate(`/mail/${folderSlug(folder)}`);
  };

  // Favorite categories filter the open folder
  const handleSelectCategory = (name: string) => {
    if (!folder?.id) return;
    setFolderDrawer(false);
    resetSearch();
    const filter = categoryFilter(name);
    dispatch(setListFilter({ key: listKey(folder.id), filter }));
    dispatch(loadMessages({ folderId: folder.id, filter, force: true }));
  };

  const folderPane = <FolderPane selectedId={folder?.id} onSelect={handleSelectFolder} onSelectPerson={handleSelectPerson} onSelectCategory={handleSelectCategory} />;

  // A reply is written below the mail it answers
  const replyBelow = composeOpen && !isMobile && !composeFullscreen && prefs.readingPane !== "bottom" && Boolean(selectedMessage) &&
    compose?.mode !== "new" && compose?.mode !== "draft" && compose?.originalId === selectedMessage?.id;

  const continueWriting = () => {
    const original = compose?.originalId;
    dispatch(composeMinimized(false));
    if (original && original !== messageId && store.getState().mail.messages[original]) openMessage(original);
  };

  const messagePane = (
    <>
      {selectedMessage && conversationPane ? (
        <ConversationView
          message={selectedMessage}
          currentFolderId={folder?.id || undefined}
          onMore={(anchor, id, html) => setMore({ anchor, id, bodyHtml: html })}
          onBack={isMobile || prefs.readingPane === "off" ? () => folder && navigate(withSearch(`/mail/${folderSlug(folder)}`)) : undefined}
          onBodyHtml={handleBodyHtml}
        />
      ) : selectedMessage ? (
        <MessageView
          message={selectedMessage}
          onReply={replyActions.reply}
          onReplyAll={replyActions.replyAll}
          onForward={replyActions.forward}
          onMore={anchor => setMore({ anchor, id: selectedMessage.id! })}
          onBack={isMobile || prefs.readingPane === "off" ? () => folder && navigate(withSearch(`/mail/${folderSlug(folder)}`)) : undefined}
          onBodyHtml={handleBodyHtml}
        />
      ) : messageId && selectedLoading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}><CircularProgress size={28} /></Box>
      ) : (
        <EmptyState icon={<MailOutline />} title={t("Select an item to read")} description={t("Nothing is selected")} />
      )}
    </>
  );

  const readingPane = (
    <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", bgcolor: "background.paper" }}>
      {(!composeOpen || replyBelow) && (
        <Box key="message" sx={{ flex: replyBelow ? "0 1 38%" : 1, minHeight: replyBelow ? 120 : 0, display: "flex", flexDirection: "column" }}>
          {messagePane}
        </Box>
      )}
      {composeOpen && (
        <Box key="compose" sx={{ flex: 1, minHeight: 0, borderTop: replyBelow ? 1 : 0, borderColor: "divider" }}>
          <Compose fullscreen={composeFullscreen} onToggleFullscreen={() => setComposeFullscreen(!composeFullscreen)} canPopOut />
        </Box>
      )}
    </Box>
  );

  const deleteCount = deleteConfirm?.ids.length || 0;
  // Only when the action targets the message this body belongs to
  const bodyFor = (ids: string[]) => ids.length === 1 && body?.id === ids[0] ? body.html : undefined;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <MailToolbar
        ids={targetIds}
        replyIds={replyIds}
        onNewMessage={() => dispatch(startCompose({ mode: "new" }))}
        onToggleFolders={() => folderDrawerOnly ? setFolderDrawer(true) : dispatch(updatePrefs({ folderPaneVisible: !prefs.folderPaneVisible }))}
        bodyHtml={bodyFor(targetIds)}
        onFindFromSender={handleFindFromSender}
      />
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {showFolderPane && (
          <Box component="nav" aria-label={t("Folders")} sx={{ width: folderPaneWidth, flexShrink: 0, borderRight: 1, borderColor: "divider", bgcolor: "background.paper" }}>
            {folderPane}
          </Box>
        )}
        {showFolderPane && (
          <PaneSplitter
            label={t("Resize folder pane")}
            value={folderPaneWidth}
            limits={FOLDER_PANE_WIDTH}
            onChange={width => setResizing({ folderPaneWidth: width })}
            onCommit={width => commitWidths({ folderPaneWidth: width })}
          />
        )}
        {folderDrawerOnly && (
          <Drawer open={folderDrawer} onClose={() => setFolderDrawer(false)} PaperProps={{ sx: { width: 280 } }}>
            <Box component="nav" aria-label={t("Folders")} sx={{ height: "100%" }}>{folderPane}</Box>
          </Drawer>
        )}
        {composeOpen && composeFullscreen ? readingPane : (
          <Box sx={{ display: "flex", flex: 1, minWidth: 0, flexDirection: paneVertical ? "column" : "row" }}>
            {showList && (
              <Box sx={{
                width: listResizable ? listWidth : "100%",
                // The reading pane keeps its room in narrow windows
                maxWidth: listResizable ? `calc(100% - ${READING_PANE_MIN.width}px)` : undefined,
                height: paneVertical ? listHeight : "100%",
                maxHeight: paneVertical ? `calc(100% - ${READING_PANE_MIN.height}px)` : undefined,
                flexShrink: 0,
                borderRight: paneVertical ? 0 : 1,
                borderBottom: paneVertical ? 1 : 0,
                borderColor: "divider",
                bgcolor: "background.paper",
                // Without a reading pane an open message or compose takes the whole width
                display: prefs.readingPane === "off" && paneOpen && !isMobile ? "none" : "block",
              }}>
                <MessageList
                  folder={folder}
                  list={list}
                  messages={messages}
                  rows={rows}
                  selectedRowId={selectedRowId}
                  expanded={expanded}
                  selection={selection}
                  pinned={pinned}
                  isSearch={Boolean(search)}
                  searchBar={(
                    <SearchOptions
                      scope={searchScope}
                      folderName={folder ? folderLabel(folder, t) : undefined}
                      filters={searchFilters}
                      onScope={setScopeChoice}
                      onFilters={setSearchFilters}
                    />
                  )}
                  folderNames={folderNames}
                  focusedTab={focusedTab}
                  onFocusedTab={tab => dispatch(updatePrefs({ focusedTab: tab }))}
                  onSelect={handleSelectMessage}
                  onOpenWindow={itemOpenWindow}
                  onNavigate={handleNavigate}
                  onExtendSelection={handleExtendSelection}
                  onCheck={handleCheck}
                  onCheckAll={handleCheckAll}
                  onContextMenu={handleContextMenu}
                  onLoadMore={handleLoadMore}
                  onRefresh={handleRefresh}
                  onFilter={handleFilter}
                  onSort={handleSort}
                  onDelete={itemDelete}
                  onArchive={itemArchive}
                  onToggleFlag={itemToggleFlag}
                  onToggleRead={itemToggleRead}
                  onTogglePin={itemTogglePin}
                  onDragStart={handleDragStart}
                  onToggleExpand={handleToggleExpand}
                  onSelectConversation={handleSelectConversation}
                  onCheckConversation={handleCheckConversation}
                  onConversationContextMenu={handleConversationContextMenu}
                  onConversationAction={conversationAction}
                  onConversationDragStart={handleConversationDragStart}
                />
              </Box>
            )}
            {showList && listResizable && (
              <PaneSplitter
                label={t("Resize message list")}
                value={listWidth}
                limits={LIST_WIDTH}
                onChange={width => setResizing({ listWidth: width })}
                onCommit={width => commitWidths({ listWidth: width })}
              />
            )}
            {showList && paneVertical && (
              <PaneSplitter
                horizontal
                label={t("Resize message list")}
                value={listHeight}
                limits={LIST_HEIGHT}
                onChange={height => setResizing({ listHeight: height })}
                onCommit={height => commitWidths({ listHeight: height })}
              />
            )}
            {showPane && readingPane}
          </Box>
        )}
      </Box>
      <DraftTabs onContinue={continueWriting} />
      <MessageActionsMenu
        ids={contextMenu?.ids || []}
        anchorPosition={contextMenu?.position}
        open={Boolean(contextMenu)}
        onClose={() => setContextMenu(null)}
        bodyHtml={bodyFor(contextMenu?.ids || [])}
        onFindFromSender={handleFindFromSender}
      />
      <MessageActionsMenu
        ids={more ? [more.id] : []}
        anchorEl={more?.anchor}
        open={Boolean(more)}
        onClose={() => setMore(null)}
        bodyHtml={more?.bodyHtml ?? bodyFor(more ? [more.id] : [])}
        onFindFromSender={handleFindFromSender}
        compact
      />
      <ConfirmDialog
        open={Boolean(deleteConfirm)}
        title={deleteConfirm?.hard ? t("Delete permanently?") : t("Delete messages?")}
        description={deleteConfirm?.hard ?
          t("{{count}} messages will be deleted permanently", { count: deleteCount }) + " " + t("This cannot be undone.") :
          t("{{count}} messages will be moved to Deleted Items", { count: deleteCount })}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => deleteConfirm && dispatch(deleteMessages({ ids: deleteConfirm.ids, permanent: deleteConfirm.permanent }))}
        onClose={() => dispatch(deleteConfirmClosed())}
      />
    </Box>
  );
};

// Windows opened for a single message or draft get that instead of the three panes
const MailRoute = () => {
  const kind = popoutKind(useLocation().search);
  return kind ? <MailPopout kind={kind} /> : <MailView />;
};

export default MailRoute;
