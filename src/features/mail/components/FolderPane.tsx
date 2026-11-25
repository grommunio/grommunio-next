// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, CircularProgress, Divider, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Skeleton, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import {
  Add, ArchiveOutlined, ChevronRight, ForumOutlined, ScheduleSendOutlined, CreateNewFolderOutlined, DeleteOutline, DeleteSweepOutlined, DraftsOutlined,
  DriveFileMoveOutlined, DriveFileRenameOutline, ExpandMore, FolderOutlined, InboxOutlined, MarkEmailReadOutlined, OutboxOutlined,
  PersonOutline, ReportGmailerrorredOutlined, SendOutlined, StarBorder, Star,
} from "@mui/icons-material";
import { KeyboardEvent, MouseEvent, useEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useTranslation } from "react-i18next";
import type { ExtendedMailFolder, WellKnownFolderName } from "../../../types/messages";
import type { FavoritePerson } from "../types";
import { categoryColor } from "../categories";
import CategoryDot from "./CategoryDot";
import { RootState, useTypeDispatch, useTypeSelector } from "../../../store";
import {
  createFolder, deleteFolder, emptyFolder, loadChildFolders, loadFolders, markFolderRead, renameFolder, toggleFavoriteFolder,
  toggleFolderExpanded, moveMessages, findFolder, findWellKnownFolder, isInsideFolder, moveFavoriteFolder, moveFolder, ROOT_FOLDER,
  toggleFavoriteCategory, toggleFavoritePerson,
} from "../mailSlice";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import MoveToMenu from "./MoveToMenu";
import { MESSAGE_DRAG } from "../utils";

const FOLDER_ICONS: Record<WellKnownFolderName, typeof InboxOutlined> = {
  inbox: InboxOutlined,
  drafts: DraftsOutlined,
  sentitems: SendOutlined,
  deleteditems: DeleteOutline,
  junkemail: ReportGmailerrorredOutlined,
  archive: ArchiveOutlined,
  conversationhistory: ForumOutlined,
  scheduled: ScheduleSendOutlined,
  outbox: OutboxOutlined,
  custom: FolderOutlined,
};

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Inbox")
// t("Drafts")
// t("Sent Items")
// t("Deleted Items")
// t("Junk Email")
// t("Archive")
// t("Conversation History")
// t("Scheduled")
// t("Outbox")
export const FOLDER_LABELS: Record<WellKnownFolderName, string> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sentitems: "Sent Items",
  deleteditems: "Deleted Items",
  junkemail: "Junk Email",
  archive: "Archive",
  conversationhistory: "Conversation History",
  scheduled: "Scheduled",
  outbox: "Outbox",
  custom: "",
};

export function folderLabel(folder: ExtendedMailFolder, t: (s: string) => string): string {
  return folder.wellKnownName !== "custom" ? t(FOLDER_LABELS[folder.wellKnownName]) : (folder.displayName || "");
}

type FolderPaneProps = {
  selectedId?: string;
  onSelect: (folder: ExtendedMailFolder) => void;
  onSelectPerson: (person: FavoritePerson) => void;
  onSelectCategory: (name: string) => void;
};

type MenuState = { anchor: { top: number; left: number }; folder: ExtendedMailFolder; itemKey?: string } | null;

const FOLDER_DRAG = "application/x-folder-id";
const FAVORITE_DRAG = "application/x-favorite-id";
const EXPAND_DELAY = 700;

const FolderPane = ({ selectedId, onSelect, onSelectPerson, onSelectCategory }: FolderPaneProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const store = useStore<RootState>();
  const folders = useTypeSelector(state => state.mail.folders);
  const expandedFolders = useTypeSelector(state => state.mail.expandedFolders);
  const favoriteFolders = useTypeSelector(state => state.mail.favoriteFolders);
  const favoritePeople = useTypeSelector(state => state.mail.favoritePeople);
  const favoriteCategories = useTypeSelector(state => state.mail.favoriteCategories);
  const categories = useTypeSelector(state => state.mail.categories);
  const detachedFolders = useTypeSelector(state => state.mail.detachedFolders);
  const foldersLoaded = useTypeSelector(state => state.mail.foldersLoaded);
  const foldersError = useTypeSelector(state => state.mail.foldersError);
  const busyFolders = useTypeSelector(state => state.mail.busyFolders);
  const [menu, setMenu] = useState<MenuState>(null);
  const [editing, setEditing] = useState<{ type: "rename" | "create"; folderId?: string; parentId?: string; itemKey?: string; value: string } | null>(null);
  const [confirm, setConfirm] = useState<{ type: "delete" | "empty"; folder: ExtendedMailFolder } | null>(null);
  const [moving, setMoving] = useState<MenuState>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  // dataTransfer can't be read while dragging over a row
  const draggedFolder = useRef<string | null>(null);
  const expandTimer = useRef<number | undefined>(undefined);
  // roving tabindex
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const handleContextMenu = (folder: ExtendedMailFolder, itemKey: string) => (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ anchor: { top: e.clientY, left: e.clientX }, folder, itemKey });
  };

  const closeMenu = () => setMenu(null);

  // Closing the menu moves focus back to the tree, which would blur an editor opened in the same tick
  const afterMenu = useRef<(() => void) | null>(null);
  const closeMenuThen = (fn: () => void) => {
    afterMenu.current = fn;
    closeMenu();
  };
  const handleMenuExited = () => {
    afterMenu.current?.();
    afterMenu.current = null;
  };

  // Graph doesn't always expand children
  const ensureChildren = (folder: ExtendedMailFolder) => {
    if (folder.childFolderCount && !folder.childFolders?.length) dispatch(loadChildFolders(folder.id!));
  };

  const toggle = (folder: ExtendedMailFolder) => {
    if (!expandedFolders.includes(folder.id!)) ensureChildren(folder);
    dispatch(toggleFolderExpanded(folder.id!));
  };

  const handleToggle = (folder: ExtendedMailFolder) => (e: MouseEvent) => {
    e.stopPropagation();
    toggle(folder);
  };

  // WAI-ARIA tree pattern, items are found in DOM order
  const handleTreeKey = (folder: ExtendedMailFolder, itemKey: string, hasChildren: boolean, expanded: boolean) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    const tree = e.currentTarget.closest("[role='tree']");
    const items = Array.from(tree?.querySelectorAll<HTMLElement>("[role='treeitem']") || []);
    const index = items.indexOf(e.currentTarget);
    const focusItem = (el?: HTMLElement | null) => { if (el) el.focus(); };
    switch (e.key) {
    case "ArrowDown": focusItem(items[index + 1]); break;
    case "ArrowUp": focusItem(items[index - 1]); break;
    case "Home": focusItem(items[0]); break;
    case "End": focusItem(items[items.length - 1]); break;
    case "ArrowRight":
      if (hasChildren && !expanded) toggle(folder);
      else if (hasChildren) focusItem(items[index + 1]);
      break;
    case "ArrowLeft":
      if (hasChildren && expanded) toggle(folder);
      else focusItem(e.currentTarget.parentElement?.closest<HTMLElement>("[role='treeitem']"));
      break;
    case "Enter":
    case " ":
      onSelect(folder);
      break;
    case "ContextMenu":
    case "F10": {
      if (e.key === "F10" && !e.shiftKey) return;
      const rect = e.currentTarget.getBoundingClientRect();
      setMenu({ anchor: { top: rect.top + 16, left: rect.left + 48 }, folder, itemKey });
      break;
    }
    default:
      return;
    }
    setFocusKey(itemKey);
    e.preventDefault();
    e.stopPropagation();
  };

  const commitEdit = () => {
    if (!editing) return;
    const value = editing.value.trim();
    if (value) {
      if (editing.type === "rename" && editing.folderId) {
        const current = findFolder(folders, editing.folderId) || detachedFolders[editing.folderId];
        if (value !== current?.displayName) dispatch(renameFolder({ id: editing.folderId, displayName: value }));
      } else if (editing.type === "create") {
        dispatch(createFolder({ displayName: value, parentId: editing.parentId }));
      }
    }
    setEditing(null);
  };

  const handleEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commitEdit();
    if (e.key === "Escape") setEditing(null);
    e.stopPropagation();
  };

  const menuFolder = menu?.folder;
  const isWellKnown = menuFolder && menuFolder.wellKnownName !== "custom";
  const menuBusy = Boolean(menuFolder && busyFolders.includes(menuFolder.id!));

  const hasDragType = (e: React.DragEvent, type: string) => Array.from(e.dataTransfer.types).includes(type);

  // Not into itself, its own subfolders or where it already is
  const canMoveInto = (id: string | null | undefined, target: ExtendedMailFolder) => {
    const source = findFolder(folders, id || undefined);
    return Boolean(source) && target.id !== id && source!.parentFolderId !== target.id && !isInsideFolder(folders, target, id);
  };

  const acceptsDrag = (e: React.DragEvent, folder: ExtendedMailFolder, prefix: string) => {
    if (hasDragType(e, MESSAGE_DRAG)) return true;
    if (hasDragType(e, FAVORITE_DRAG)) return prefix === "fav:" && draggedFolder.current !== folder.id;
    return hasDragType(e, FOLDER_DRAG) && canMoveInto(draggedFolder.current, folder);
  };

  const handleDragStart = (folder: ExtendedMailFolder, prefix: string) => (e: React.DragEvent) => {
    draggedFolder.current = folder.id!;
    // Favorites are reordered, folders in the tree are moved
    e.dataTransfer.setData(prefix === "fav:" ? FAVORITE_DRAG : FOLDER_DRAG, folder.id!);
    e.dataTransfer.effectAllowed = "move";
  };

  const stopDragOver = () => {
    window.clearTimeout(expandTimer.current);
    setDragOver(null);
  };

  useEffect(() => () => window.clearTimeout(expandTimer.current), []);

  const handleDragOver = (folder: ExtendedMailFolder, prefix: string) => (e: React.DragEvent) => {
    if (!acceptsDrag(e, folder, prefix)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver === folder.id) return;
    setDragOver(folder.id!);
    window.clearTimeout(expandTimer.current);
    // Resting on a collapsed folder opens it, so its subfolders can be reached
    if (prefix !== "tree:" || !(folder.childFolderCount || folder.childFolders?.length)) return;
    expandTimer.current = window.setTimeout(() => {
      if (store.getState().mail.expandedFolders.includes(folder.id!)) return;
      ensureChildren(folder);
      dispatch(toggleFolderExpanded(folder.id!));
    }, EXPAND_DELAY);
  };

  // Also fires when the pointer moves onto the icon, label or count of the same row
  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    stopDragOver();
  };

  const handleDrop = (folder: ExtendedMailFolder, prefix: string) => (e: React.DragEvent) => {
    e.preventDefault();
    stopDragOver();
    const favoriteId = e.dataTransfer.getData(FAVORITE_DRAG);
    if (favoriteId) {
      if (prefix === "fav:") dispatch(moveFavoriteFolder({ id: favoriteId, beforeId: folder.id! }));
      return;
    }
    const folderId = e.dataTransfer.getData(FOLDER_DRAG);
    if (folderId) {
      if (canMoveInto(folderId, folder)) dispatch(moveFolder({ id: folderId, destinationId: folder.id! }));
      return;
    }
    const data = e.dataTransfer.getData(MESSAGE_DRAG);
    if (!data) return;
    try {
      const messages = store.getState().mail.messages;
      // Messages dropped on their own folder stay where they are
      const ids = (JSON.parse(data) as string[]).filter(id => messages[id]?.parentFolderId !== folder.id);
      if (ids.length) dispatch(moveMessages({ ids, destinationId: folder.id! }));
    } catch { /* ignore */ }
  };

  const confirmText = () => {
    if (!confirm) return "";
    const name = folderLabel(confirm.folder, t);
    const deletedItems = findWellKnownFolder(folders, "deleteditems")?.id;
    if (confirm.type === "delete") {
      // Folders inside Deleted Items are gone, not moved
      return isInsideFolder(folders, confirm.folder, deletedItems) ?
        t("The folder \"{{name}}\" and all its messages will be deleted permanently.", { name }) + " " + t("This cannot be undone.") :
        t("The folder \"{{name}}\" and all its messages will be moved to Deleted Items.", { name });
    }
    const permanent = confirm.folder.wellKnownName === "deleteditems" || confirm.folder.wellKnownName === "junkemail" ||
      isInsideFolder(folders, confirm.folder, deletedItems);
    return permanent ?
      t("All messages and subfolders in \"{{name}}\" will be deleted permanently.", { name }) + " " + t("This cannot be undone.") :
      t("All messages and subfolders in \"{{name}}\" will be moved to Deleted Items.", { name });
  };

  const handleDeleteFolder = async (folder: ExtendedMailFolder) => {
    const result = await dispatch(deleteFolder(folder.id!));
    // The open folder is gone: show the inbox instead of an empty view
    const inbox = findWellKnownFolder(store.getState().mail.folders, "inbox");
    if (deleteFolder.fulfilled.match(result) && folder.id === selectedId && inbox) onSelect(inbox);
  };

  // Keeps exactly one tree item in the tab order
  const visibleKeys = new Set<string>();
  const collect = (list: ExtendedMailFolder[], prefix: string) => list.forEach(f => {
    visibleKeys.add(prefix + f.id);
    if (expandedFolders.includes(f.id!)) collect(f.childFolders || [], prefix);
  });
  collect(folders, "tree:");
  favoriteFolders.forEach(id => visibleKeys.add("fav:" + id));
  const tabKey = focusKey && visibleKeys.has(focusKey) ? focusKey :
    visibleKeys.has("tree:" + selectedId) ? "tree:" + selectedId : "tree:" + (folders[0]?.id || "");

  const renderFolder = (folder: ExtendedMailFolder, depth: number, prefix: string) => {
    const Icon = FOLDER_ICONS[folder.wellKnownName] || FolderOutlined;
    const expanded = expandedFolders.includes(folder.id!);
    const hasChildren = Boolean(folder.childFolderCount) || Boolean(folder.childFolders?.length);
    const selected = folder.id === selectedId;
    const count = folder.wellKnownName === "drafts" || folder.wellKnownName === "junkemail" || folder.wellKnownName === "outbox" ?
      folder.totalItemCount : folder.unreadItemCount;
    const itemKey = prefix + folder.id;
    // A favorite is rendered twice, only the row that was picked gets the input
    const isEditing = editing?.type === "rename" && editing.itemKey === itemKey;
    const tabStop = itemKey === tabKey;
    const busy = busyFolders.includes(folder.id!);

    return (
      <Box
        key={itemKey}
        role="treeitem"
        aria-selected={selected}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-label={folderLabel(folder, t) + (count ? ` (${count})` : "")}
        aria-busy={busy || undefined}
        tabIndex={tabStop ? 0 : -1}
        onFocus={e => { if (e.target === e.currentTarget) setFocusKey(itemKey); }}
        onKeyDown={handleTreeKey(folder, itemKey, hasChildren, expanded)}
        sx={{ outline: "none", "&:focus-visible > .folder-row": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 } }}
      >
        <Box
          className="folder-row"
          onClick={() => onSelect(folder)}
          onContextMenu={handleContextMenu(folder, itemKey)}
          draggable={!isEditing && (prefix === "fav:" || folder.wellKnownName === "custom")}
          onDragStart={handleDragStart(folder, prefix)}
          onDragEnd={() => { draggedFolder.current = null; stopDragOver(); }}
          onDragOver={handleDragOver(folder, prefix)}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop(folder, prefix)}
          sx={{
            display: "flex",
            alignItems: "center",
            height: 32,
            pl: 0.5 + depth * 2,
            pr: 1,
            mx: 1,
            borderRadius: 1.5,
            cursor: "pointer",
            userSelect: "none",
            color: selected ? "primary.main" : "text.primary",
            bgcolor: selected ? (theme => theme.palette.mode === "dark" ? "rgba(255,255,255,0.1)" : alpha(theme.palette.primary.main, 0.1)) : dragOver === folder.id ? "action.selected" : "transparent",
            outline: dragOver === folder.id ? "1px dashed" : "none",
            outlineColor: "primary.main",
            "&:hover": { bgcolor: selected ? undefined : "action.hover" },
          }}
        >
          <IconButton
            size="small"
            onClick={handleToggle(folder)}
            sx={{ p: 0, width: 20, height: 20, mr: 0.25, visibility: hasChildren ? "visible" : "hidden" }}
            aria-label={expanded ? t("Collapse") : t("Expand")}
            tabIndex={-1}
          >
            {expanded ? <ExpandMore fontSize="small" /> : <ChevronRight fontSize="small" />}
          </IconButton>
          <Icon fontSize="small" sx={{ mr: 1, color: selected ? "primary.main" : "text.secondary" }} />
          {isEditing ? (
            <InputBase
              autoFocus
              value={editing.value}
              onChange={e => setEditing({ ...editing, value: e.target.value })}
              onKeyDown={handleEditKey}
              onBlur={commitEdit}
              onClick={e => e.stopPropagation()}
              sx={{ flex: 1, fontSize: 14, px: 0.5, bgcolor: "background.paper", borderRadius: 1, border: 1, borderColor: "primary.main" }}
            />
          ) : (
            <Typography variant="body2" noWrap sx={{ flex: 1, fontWeight: count ? 600 : 400 }}>
              {folderLabel(folder, t)}
            </Typography>
          )}
          {busy && <CircularProgress size={14} aria-label={t("Working…")} sx={{ ml: 1, flexShrink: 0 }} />}
          {!isEditing && !busy && Boolean(count) && (
            <Typography variant="caption" sx={{ ml: 1, fontWeight: 600, color: selected ? "primary.main" : "text.secondary" }}>
              {count}
            </Typography>
          )}
        </Box>
        {editing?.type === "create" && editing.itemKey === itemKey && (
          <Box sx={{ display: "flex", alignItems: "center", height: 32, pl: 0.5 + (depth + 1) * 2, pr: 1, mx: 1 }}>
            <Box sx={{ width: 20, mr: 0.25 }} />
            <FolderOutlined fontSize="small" sx={{ mr: 1, color: "text.secondary" }} />
            <InputBase
              autoFocus
              placeholder={t("New folder")}
              value={editing.value}
              onChange={e => setEditing({ ...editing, value: e.target.value })}
              onKeyDown={handleEditKey}
              onBlur={commitEdit}
              sx={{ flex: 1, fontSize: 14, px: 0.5, bgcolor: "background.paper", borderRadius: 1, border: 1, borderColor: "primary.main" }}
            />
          </Box>
        )}
        {expanded && Boolean(folder.childFolders?.length) && (
          <Box role="group">{folder.childFolders!.map(child => renderFolder(child, depth + 1, prefix))}</Box>
        )}
      </Box>
    );
  };

  // Favorites in a branch that is not loaded come from a separate lookup
  const favorites = favoriteFolders
    .map(id => findFolder(folders, id) || (detachedFolders[id] && { ...detachedFolders[id], childFolderCount: 0 }))
    .filter((f): f is ExtendedMailFolder => Boolean(f));

  // People and categories among the favorites: one click shows their mail
  const renderShortcut = (key: string, icon: JSX.Element, label: string, title: string, open: () => void, remove: () => void) => (
    <Box
      key={key}
      role="listitem"
      sx={{
        display: "flex", alignItems: "center", height: 32, pl: 3.25, pr: 0.5, mx: 1, borderRadius: 1.5,
        "&:hover": { bgcolor: "action.hover" },
        "&:hover .remove-favorite, &:focus-within .remove-favorite": { opacity: 1 },
      }}
    >
      <Box
        role="button"
        tabIndex={0}
        title={title}
        onClick={open}
        onKeyDown={(e: KeyboardEvent<HTMLElement>) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }}
        sx={{ display: "flex", alignItems: "center", flex: 1, minWidth: 0, height: "100%", cursor: "pointer", userSelect: "none", borderRadius: 1, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" } }}
      >
        <Box sx={{ display: "flex", width: 20, justifyContent: "center", mr: 1, color: "text.secondary" }}>{icon}</Box>
        <Typography variant="body2" noWrap>{label}</Typography>
      </Box>
      <Tooltip title={t("Remove from favorites")}>
        <IconButton className="remove-favorite" size="small" onClick={remove} aria-label={t("Remove from favorites")} sx={{ opacity: 0, p: 0.25 }}>
          <Star fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
  const shortcuts = [
    ...favoritePeople.map(person => renderShortcut(
      "person:" + person.address, <PersonOutline fontSize="small" />, person.name || person.address, person.address,
      () => onSelectPerson(person), () => dispatch(toggleFavoritePerson(person)),
    )),
    ...favoriteCategories.map(name => renderShortcut(
      "category:" + name, <CategoryDot color={categoryColor(name, categories)} />, name, name,
      () => onSelectCategory(name), () => dispatch(toggleFavoriteCategory(name)),
    )),
  ];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <Box sx={{ flex: 1, overflowY: "auto", py: 1 }}>
        {(favorites.length > 0 || shortcuts.length > 0) && <>
          <Typography id="mail-favorites-label" variant="overline" sx={{ px: 2, color: "text.secondary", display: "block", lineHeight: 2 }}>{t("Favorites")}</Typography>
          {favorites.length > 0 && (
            <Box role="tree" aria-labelledby="mail-favorites-label">
              {favorites.map(folder => renderFolder(folder, 0, "fav:"))}
            </Box>
          )}
          {shortcuts.length > 0 && <Box role="list" aria-labelledby="mail-favorites-label">{shortcuts}</Box>}
          <Divider sx={{ my: 1, mx: 2 }} />
        </>}
        <Typography id="mail-folders-label" variant="overline" sx={{ px: 2, color: "text.secondary", display: "block", lineHeight: 2 }}>{t("Folders")}</Typography>
        <Box role="tree" aria-labelledby="mail-folders-label">
          {folders.map(folder => renderFolder(folder, 0, "tree:"))}
        </Box>
        {editing?.type === "create" && !editing.parentId && (
          <Box sx={{ display: "flex", alignItems: "center", height: 32, pl: 0.5, pr: 1, mx: 1 }}>
            <Box sx={{ width: 20, mr: 0.25 }} />
            <FolderOutlined fontSize="small" sx={{ mr: 1, color: "text.secondary" }} />
            <InputBase
              autoFocus
              placeholder={t("New folder")}
              value={editing.value}
              onChange={e => setEditing({ ...editing, value: e.target.value })}
              onKeyDown={handleEditKey}
              onBlur={commitEdit}
              sx={{ flex: 1, fontSize: 14, px: 0.5, bgcolor: "background.paper", borderRadius: 1, border: 1, borderColor: "primary.main" }}
            />
          </Box>
        )}
        {!foldersLoaded && !foldersError && Array.from({ length: 7 }).map((_, i) => (
          <Box key={i} sx={{ display: "flex", alignItems: "center", height: 32, pl: 3.25, pr: 2, mx: 1 }}>
            <Skeleton variant="circular" width={18} height={18} sx={{ mr: 1.25 }} />
            <Skeleton width={`${45 + (i * 17) % 40}%`} />
          </Box>
        ))}
        {!foldersLoaded && foldersError && (
          <Box sx={{ px: 2, py: 1 }}>
            <Typography variant="body2" sx={{ color: "text.secondary" }}>{t("Folders could not be loaded")}</Typography>
            <Button size="small" onClick={() => dispatch(loadFolders())} sx={{ ml: -0.5 }}>{t("Try again")}</Button>
          </Box>
        )}
        {foldersLoaded && folders.length === 0 && (
          <Typography variant="body2" sx={{ px: 2, py: 1, color: "text.secondary" }}>{t("No folders")}</Typography>
        )}
      </Box>
      <Divider />
      <Button
        startIcon={<Add />}
        onClick={() => setEditing({ type: "create", value: "" })}
        sx={{ m: 1, justifyContent: "flex-start", color: "text.secondary" }}
      >
        {t("New folder")}
      </Button>

      <Menu
        open={Boolean(menu)}
        onClose={closeMenu}
        anchorReference="anchorPosition"
        anchorPosition={menu?.anchor}
        onTransitionExited={handleMenuExited}
      >
        <MenuItem onClick={() => {
          if (!menuFolder) return closeMenu();
          closeMenuThen(() => setEditing({ type: "create", parentId: menuFolder.id, itemKey: menu?.itemKey, value: "" }));
          if (!expandedFolders.includes(menuFolder.id!)) toggle(menuFolder);
        }}>
          <ListItemIcon><CreateNewFolderOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Create new subfolder")}</ListItemText>
        </MenuItem>
        <MenuItem disabled={isWellKnown} onClick={() => {
          if (!menuFolder) return closeMenu();
          closeMenuThen(() => setEditing({ type: "rename", folderId: menuFolder.id!, itemKey: menu?.itemKey, value: menuFolder.displayName || "" }));
        }}>
          <ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Rename")}</ListItemText>
        </MenuItem>
        <MenuItem disabled={isWellKnown || menuBusy} onClick={() => { closeMenu(); if (menu) setMoving(menu); }}>
          <ListItemIcon><DriveFileMoveOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Move")}</ListItemText>
        </MenuItem>
        <MenuItem disabled={isWellKnown || menuBusy} onClick={() => { closeMenu(); if (menuFolder) setConfirm({ type: "delete", folder: menuFolder }); }}>
          <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Delete folder")}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem disabled={menuBusy} onClick={() => { closeMenu(); if (menuFolder) dispatch(markFolderRead(menuFolder.id!)); }}>
          <ListItemIcon><MarkEmailReadOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Mark all as read")}</ListItemText>
        </MenuItem>
        <MenuItem disabled={menuBusy} onClick={() => { closeMenu(); if (menuFolder) setConfirm({ type: "empty", folder: menuFolder }); }}>
          <ListItemIcon><DeleteSweepOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Empty folder")}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={() => { closeMenu(); if (menuFolder) dispatch(toggleFavoriteFolder(menuFolder.id!)); }}>
          <ListItemIcon>{menuFolder && favoriteFolders.includes(menuFolder.id!) ? <Star fontSize="small" /> : <StarBorder fontSize="small" />}</ListItemIcon>
          <ListItemText>{menuFolder && favoriteFolders.includes(menuFolder.id!) ? t("Remove from favorites") : t("Add to favorites")}</ListItemText>
        </MenuItem>
      </Menu>

      <MoveToMenu
        anchorEl={null}
        anchorPosition={moving?.anchor}
        open={Boolean(moving)}
        onClose={() => setMoving(null)}
        title={t("Move folder to")}
        isExcluded={target => !canMoveInto(moving?.folder.id, target)}
        onSelect={target => moving && dispatch(moveFolder({ id: moving.folder.id!, destinationId: target.id! }))}
        onSelectRoot={moving && !folders.some(f => f.id === moving.folder.id) ?
          () => dispatch(moveFolder({ id: moving.folder.id!, destinationId: ROOT_FOLDER })) : undefined}
      />

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.type === "delete" ? t("Delete folder") : t("Empty folder")}
        description={confirmText()}
        confirmLabel={confirm?.type === "delete" ? t("Delete") : t("Empty")}
        destructive
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.type === "delete") handleDeleteFolder(confirm.folder);
          else dispatch(emptyFolder(confirm.folder.id!));
        }}
        onClose={() => setConfirm(null)}
      />
    </Box>
  );
};

export default FolderPane;
