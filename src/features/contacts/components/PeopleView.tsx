// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Divider, Drawer, IconButton, InputBase, LinearProgress, ListItemIcon, ListItemText, Menu, MenuItem, Skeleton, Tooltip, Typography, useMediaQuery } from "@mui/material";
import {
  Add, Check, CleaningServicesOutlined, ContactPageOutlined, ContactsOutlined, ContentCopyOutlined, CreateNewFolderOutlined, DeleteOutline, DriveFileMoveOutlined, DriveFileRenameOutline, Edit,
  EventOutlined, FileDownloadOutlined, FileUploadOutlined, FolderOutlined, KeyboardArrowDown, LabelOutlined, MailOutline, MenuOpen, MoreHoriz, PeopleAltOutlined,
  PersonOffOutlined, Star, StarBorder,
} from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { ChangeEvent, DragEvent, KeyboardEvent, MouseEvent, PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { Contact, ContactFolder, Event, Message } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { useGlobalSearch, useSearchContext } from "../../../components/layout/SearchContext";
import useKeyboardShortcuts from "../../../hooks/useKeyboardShortcuts";
import EmptyState from "../../../components/common/EmptyState";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import ContactList, { CONTACT_DRAG_TYPE } from "./ContactList";
import ContactCard from "./ContactCard";
import ContactEditor from "./ContactEditor";
import DuplicatesDialog, { MergeGroup } from "./DuplicatesDialog";
import {
  ALL_CONTACTS, categorizeContacts, contactListKey, createContactFolder, DEFAULT_CONTACTS, deleteContactFolder, deleteContacts, loadContact, loadContactFolders,
  loadContacts, makeSelectContactList, mergeDuplicates, moveContacts, renameContactFolder, setContactSelection, setContactsFavorite, toggleContactSelection,
} from "../contactsSlice";
import { loadCategories, startCompose } from "../../mail/mailSlice";
import { presetColor } from "../../mail/categories";
import { contactsToCsv, contactsToVCard, csvToContacts, decodeCsv, downloadText, VCardEntry, VCardPhoto, vcardToContacts } from "../vcard";
import { base64ToBlob, blobToBase64 } from "../photo";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import { getContactPhotoBlob, getContacts, getContactsOfFolders, MAILBOX_CONCURRENCY, postContactsBulk, putContactPhoto } from "../../../api/contacts";
import {
  categoryView, FAVORITES_VIEW, folderWithDescendants, isFavorite, matchesContact, orderFolders, parseView, rangeBetween, recipientsOf, runLimited,
  sortContacts, splitDuplicates,
} from "../contactUtils";
import { clampListWidth, ContactPrefs, loadContactPrefs, saveContactPrefs } from "../prefs";

type Position = { top: number; left: number };
type Progress = { done: number; total: number };

const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const PeopleView = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const params = useParams<{ folder?: string; contactId?: string }>();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isLarge = useMediaQuery(theme.breakpoints.up("lg"));
  const { folders, selection, lists, contacts: contactsById } = useTypeSelector(state => state.contacts);
  const categories = useTypeSelector(state => state.mail.categories);
  const folderTree = useMemo(() => orderFolders(folders), [folders]);
  const [prefs, setPrefs] = useState(loadContactPrefs);
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<ContactFolder | null>(null);
  const [editor, setEditor] = useState<{ contact?: Contact } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [newMenu, setNewMenu] = useState<HTMLElement | null>(null);
  const [toolsMenu, setToolsMenu] = useState<HTMLElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{ position: Position; ids: string[] } | null>(null);
  const [categoryMenu, setCategoryMenu] = useState<{ position: Position; ids: string[] } | null>(null);
  const [moveMenu, setMoveMenu] = useState<{ position: Position; ids: string[]; copy: boolean } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ anchor: Position; folder: ContactFolder } | null>(null);
  const [editingFolder, setEditingFolder] = useState<{ id?: string; parentId?: string; value: string } | null>(null);
  const pendingFolder = useRef<{ id?: string; parentId?: string; value: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Mobile: the folder pane opens as a drawer
  const [folderDrawer, setFolderDrawer] = useState(false);
  const [importing, setImporting] = useState<Progress | null>(null);
  const [exporting, setExporting] = useState<Progress | null>(null);
  const [duplicates, setDuplicates] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const [lookup, setLookup] = useState<{ id: string; missing: boolean } | null>(null);
  const deleted = useRef(new Set<string>());
  // Where a shift range starts
  const anchor = useRef<string>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { setQuery } = useSearchContext();

  const slug = params.folder || ALL_CONTACTS;
  const view = useMemo(() => parseView(slug), [slug]);
  // Only folders hold contacts, the other views filter the whole address book
  const folderId = view.kind === "folder" ? view.folderId : view.kind === "default" ? DEFAULT_CONTACTS : undefined;
  const contactId = params.contactId ? decodeURIComponent(params.contactId) : undefined;
  const search = searchParams.get("q") || "";
  // A search filters the complete address book as well
  const sourceId = search || !folderId ? ALL_CONTACTS : folderId;
  const key = contactListKey(sourceId);
  const list = lists[key];
  const selectList = useMemo(() => makeSelectContactList(key), [key]);
  const listed = useTypeSelector(selectList);
  const contacts = useMemo(() => {
    let items = listed;
    if (view.kind === "favorites") items = items.filter(isFavorite);
    else if (view.kind === "category") items = items.filter(c => c.categories?.includes(view.category));
    else if (search && view.kind === "folder") {
      const scope = folderWithDescendants(folders, view.folderId);
      items = items.filter(c => scope.has(c.parentFolderId || ""));
    } else if (search && view.kind === "default") {
      const others = new Set(folders.map(f => f.id));
      items = items.filter(c => !others.has(c.parentFolderId || ""));
    }
    if (search) items = items.filter(c => matchesContact(c, search));
    return sortContacts(items, prefs.sort);
  }, [listed, search, view, folders, prefs.sort]);
  const selected = useTypeSelector(state => contactId ? state.contacts.contacts[contactId] : undefined);
  const folder = folders.find(f => f.id === folderId);
  const title = view.kind === "all" ? t("All contacts") : view.kind === "default" ? t("Contacts") : view.kind === "favorites" ? t("Favorites")
    : view.kind === "category" ? view.category : folder?.displayName || "";
  const foldersVisible = prefs.folderPaneVisible ?? isLarge;

  const updatePrefs = (patch: Partial<ContactPrefs>) => setPrefs(current => {
    const next = { ...current, ...patch };
    saveContactPrefs(next);
    return next;
  });

  const setSearch = (q: string) => setSearchParams(q ? { q } : {}, { replace: true });
  const path = (id?: string, target = slug) => `/contacts/${encodeURIComponent(target)}${id ? "/" + encodeURIComponent(id) : ""}${search ? "?q=" + encodeURIComponent(search) : ""}`;

  useEffect(() => {
    dispatch(loadContactFolders());
    dispatch(loadCategories());
  }, []);

  useEffect(() => {
    if (!params.folder) navigate("/contacts/all", { replace: true });
  }, [params.folder]);

  useEffect(() => {
    dispatch(loadContacts({ folderId: sourceId }));
  }, [sourceId]);

  // The checked contacts have to stay on screen
  useEffect(() => {
    dispatch(setContactSelection([]));
    anchor.current = undefined;
  }, [slug, search]);

  useGlobalSearch(t("Search people"), setSearch, () => setSearch(""));

  // A reloaded page shows its search term again
  useEffect(() => { if (search) setQuery(search); }, []);

  // An opened contact may not be part of the list that is shown
  useEffect(() => {
    if (!contactId || selected || deleted.current.has(contactId)) return;
    let active = true;
    setLookup({ id: contactId, missing: false });
    dispatch(loadContact(contactId)).then(result => {
      if (active && loadContact.rejected.match(result)) setLookup({ id: contactId, missing: true });
    });
    return () => { active = false; };
  }, [contactId, Boolean(selected)]);

  useEffect(() => { setFolderDrawer(false); }, [slug]);

  const open = (contact: Contact, replace = false) => navigate(path(contact.id!), { replace });
  const selectRange = (target: Contact) => dispatch(setContactSelection(rangeBetween(contacts.map(c => c.id!), anchor.current || contactId, target.id!)));

  const handleSelect = (contact: Contact, e: MouseEvent | KeyboardEvent) => {
    if (e.shiftKey) { selectRange(contact); return; }
    anchor.current = contact.id;
    if (e.ctrlKey || e.metaKey) { dispatch(toggleContactSelection(contact.id!)); return; }
    if (selection.length) dispatch(setContactSelection([]));
    open(contact);
  };

  const handleNavigate = (contact: Contact, extend: boolean) => {
    if (extend) { selectRange(contact); return; }
    anchor.current = contact.id;
    if (selection.length) dispatch(setContactSelection([]));
    // On a phone the card would cover the list
    if (!isMobile) open(contact, true);
  };

  const selectAll = () => dispatch(setContactSelection(contacts.map(c => c.id!)));

  const targetIds = selection.length ? selection : contactId ? [contactId] : [];
  const recipients = (ids: string[]) => recipientsOf(ids.map(id => contactsById[id]).filter(Boolean));
  const targetRecipients = recipients(targetIds);
  const editTarget = targetIds.length === 1 ? contactsById[targetIds[0]] : undefined;

  const handleEmail = (addresses: Array<{ address?: string | null; name?: string | null }>) => {
    if (addresses.length === 0) return;
    dispatch(startCompose({ mode: "new", to: addresses.map(a => ({ emailAddress: { address: a.address || undefined, name: a.name || undefined } })) }));
    navigate("/mail/inbox");
  };
  const handleMeeting = (ids: string[]) => {
    const attendees = recipients(ids).map(emailAddress => ({ emailAddress }));
    if (attendees.length) navigate("/calendar", { state: { newEvent: { attendees } } });
  };

  const openMessage = (message: Message) => navigate(`/mail/${encodeURIComponent(message.parentFolderId || "inbox")}/${encodeURIComponent(message.id!)}`);
  const openEvent = (event: Event) => {
    const start = event.start?.dateTime || "";
    navigate(`/calendar/day/${event.isAllDay ? start.slice(0, 10) : localDay(new Date(start.slice(0, 19) + "Z"))}`);
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    confirmDelete.forEach(id => deleted.current.add(id));
    const result = await dispatch(deleteContacts(confirmDelete));
    if (deleteContacts.fulfilled.match(result) && result.payload.includes(contactId || "")) navigate(path());
  };

  const handleMove = async (ids: string[], target: string, copy: boolean) => {
    // Nothing to do for contacts that already are in the folder
    const moving = copy ? ids : ids.filter(id => {
      const parent = contactsById[id]?.parentFolderId;
      return target === DEFAULT_CONTACTS ? folders.some(f => f.id === parent) : parent !== target;
    });
    if (moving.length === 0) return;
    // A moved contact comes back under a new id
    if (!copy) moving.forEach(id => deleted.current.add(id));
    const result = await dispatch(moveContacts({ ids: moving, folderId: target, copy }));
    if (moveContacts.fulfilled.match(result) && result.payload.removed.includes(contactId || "")) navigate(path(), { replace: true });
  };

  const handleMerge = async (groups: MergeGroup[]) => {
    groups.forEach(group => group.remove.forEach(id => deleted.current.add(id)));
    const result = await dispatch(mergeDuplicates(groups));
    if (!mergeDuplicates.fulfilled.match(result) || !result.payload.removed.includes(contactId || "")) return;
    const keep = groups.find(group => group.remove.includes(contactId!))?.keep;
    navigate(path(keep), { replace: true });
  };

  const exportContacts = async (format: "csv" | "vcf", scope: "selection" | "all", ids: string[] = targetIds) => {
    setToolsMenu(null);
    try {
      let items: Contact[];
      if (scope === "selection") items = ids.map(id => contactsById[id]).filter(Boolean);
      else if (search || !folderId) items = contacts;
      else items = await getContacts(folderId);
      if (items.length === 0) return;
      const date = new Date().toISOString().slice(0, 10);
      if (format === "csv") {
        downloadText(`contacts-${date}.csv`, contactsToCsv(items), "text/csv;charset=utf-8");
        return;
      }
      const photos: Record<string, VCardPhoto> = {};
      let done = 0;
      setExporting({ done, total: items.length });
      await runLimited(items, MAILBOX_CONCURRENCY, async contact => {
        const blob = await getContactPhotoBlob(contact.id!).catch(() => null);
        if (blob) photos[contact.id!] = { type: blob.type || "image/jpeg", base64: await blobToBase64(blob) };
        if (++done % 10 === 0) setExporting({ done, total: items.length });
      });
      downloadText(`contacts-${date}.vcf`, contactsToVCard(items, photos), "text/vcard;charset=utf-8");
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    } finally {
      setExporting(null);
    }
  };

  const handleImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting({ done: 0, total: 0 });
    try {
      const text = decodeCsv(await file.arrayBuffer());
      const isVCard = /\.(vcf|vcard)$/i.test(file.name) || /^\uFEFF?\s*BEGIN:VCARD/i.test(text);
      const entries: VCardEntry[] = isVCard ? vcardToContacts(text) : csvToContacts(text).map(contact => ({ contact }));
      if (entries.length === 0) {
        // t("No contacts found in the file")
        dispatch(pushAlertStack({ message: "No contacts found in the file", severity: "warning" }));
        return;
      }
      const { fresh, duplicates } = splitDuplicates(entries.map(entry => entry.contact), await getContactsOfFolders(folders.map(f => f.id!)));
      if (fresh.length === 0) {
        // t("All contacts in the file already exist")
        dispatch(pushAlertStack({ message: "All contacts in the file already exist", severity: "info" }));
        return;
      }
      setImporting({ done: 0, total: fresh.length });
      const { ok, failed, indexes } = await postContactsBulk(fresh, folderId, done => setImporting({ done, total: fresh.length }));
      const photos = new Map(entries.filter(entry => entry.photo).map(entry => [entry.contact, entry.photo!]));
      await runLimited(ok.map((contact, n) => ({ id: contact.id, photo: photos.get(fresh[indexes?.[n] ?? -1]) })).filter(p => p.id && p.photo), MAILBOX_CONCURRENCY,
        p => putContactPhoto(p.id!, base64ToBlob(p.photo!.base64, p.photo!.type)).catch(() => undefined));
      const params = { count: ok.length, failed, skipped: duplicates.length };
      // t("{{count}} contacts imported") t("{{count}} contacts imported, {{failed}} failed")
      // t("{{count}} contacts imported, {{skipped}} duplicates skipped") t("{{count}} contacts imported, {{skipped}} duplicates skipped, {{failed}} failed")
      const message = "{{count}} contacts imported" + (duplicates.length ? ", {{skipped}} duplicates skipped" : "") + (failed ? ", {{failed}} failed" : "");
      dispatch(pushAlertStack({ message, params, severity: failed ? "warning" : "success" }));
      dispatch(loadContacts({ folderId: ALL_CONTACTS, force: true }));
      if (folderId) dispatch(loadContacts({ folderId, force: true }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    } finally {
      setImporting(null);
    }
  };

  const commitFolder = () => {
    if (!editingFolder) return;
    const value = editingFolder.value.trim();
    if (value) {
      if (!editingFolder.id) dispatch(createContactFolder({ displayName: value, parentFolderId: editingFolder.parentId }));
      else if (value !== folders.find(f => f.id === editingFolder.id)?.displayName) dispatch(renameContactFolder({ id: editingFolder.id, displayName: value }));
    }
    setEditingFolder(null);
  };

  // A closing menu hands the focus back to its opener, which would blur the inline input right away
  const editFolderAfterMenu = () => {
    if (pendingFolder.current) setEditingFolder(pendingFolder.current);
    pendingFolder.current = null;
  };

  const onFolderKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commitFolder();
    if (e.key === "Escape") setEditingFolder(null);
  };

  const resizeList = (e: PointerEvent<HTMLElement>) => {
    const startX = e.clientX;
    const startWidth = prefs.listWidth;
    const direction = theme.direction === "rtl" ? -1 : 1;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    let width = startWidth;
    const move = (ev: globalThis.PointerEvent) => {
      width = clampListWidth(startWidth + (ev.clientX - startX) * direction);
      setPrefs(current => ({ ...current, listWidth: width }));
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      updatePrefs({ listWidth: width });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  useKeyboardShortcuts([
    { key: "n", handler: () => setEditor({}) },
    { key: "a", ctrl: true, handler: selectAll },
    { key: "Delete", handler: () => targetIds.length && setConfirmDelete(targetIds) },
    { key: "Escape", handler: () => { dispatch(setContactSelection([])); if (search) { setQuery(""); setSearch(""); } } },
  ], !editor && !duplicates);

  const folderInput = (depth: number) => (
    <Box key="new-folder" sx={{ display: "flex", alignItems: "center", gap: 1, height: 34, mx: 1, px: 1.5, pl: 1.5 + depth * 2 }}>
      <FolderOutlined fontSize="small" sx={{ color: "text.secondary" }} />
      <InputBase autoFocus placeholder={t("New folder")} value={editingFolder?.value || ""} onChange={e => setEditingFolder({ ...editingFolder, value: e.target.value })} onKeyDown={onFolderKey} onBlur={commitFolder} sx={{ flex: 1, minWidth: 0, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
    </Box>
  );

  // dropId: the folder contacts can be dragged to
  const navItem = (id: string, label: string, icon: JSX.Element, options: { folder?: ContactFolder; depth?: number; dropId?: string } = {}) => {
    const { folder: f, depth = 0, dropId } = options;
    const active = slug === id;
    const isEditing = f && editingFolder?.id === f.id;
    const go = () => { navigate(path(undefined, id)); setFolderDrawer(false); };
    const openMenu = (anchor: Position) => f && setFolderMenu({ anchor, folder: f });
    const drop = dropId ? {
      onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes(CONTACT_DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move"; setDropTarget(dropId); } },
      onDragLeave: () => setDropTarget(current => current === dropId ? null : current),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setDropTarget(null);
        try {
          const ids = JSON.parse(e.dataTransfer.getData(CONTACT_DRAG_TYPE));
          if (Array.isArray(ids)) handleMove(ids.filter(x => typeof x === "string"), dropId, e.ctrlKey);
        } catch {
          // not one of our drags
        }
      },
    } : {};
    return (
      <Box
        key={id}
        role="button"
        tabIndex={isEditing ? -1 : 0}
        aria-current={active ? "page" : undefined}
        onClick={go}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go(); } }}
        onContextMenu={f ? e => { e.preventDefault(); openMenu({ top: e.clientY, left: e.clientX }); } : undefined}
        {...drop}
        sx={{
          display: "flex", alignItems: "center", gap: 1, height: 34, flexShrink: 0, mx: 1, pr: 0.5, pl: 1.5 + depth * 2, borderRadius: 1.5, cursor: "pointer", color: active ? "primary.main" : "text.primary",
          bgcolor: dropTarget === dropId && dropId ? "action.selected" : active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.1)" : "primary.main" + "1a") : "transparent",
          "&:hover": { bgcolor: active ? undefined : "action.hover" },
          "& .folder-more": { opacity: 0 }, "&:hover .folder-more, &:focus-within .folder-more": { opacity: 1 },
          "@media (pointer: coarse)": { "& .folder-more": { opacity: 1 } },
        }}
      >
        <Box sx={{ color: active ? "primary.main" : "text.secondary", display: "flex" }}>{icon}</Box>
        {isEditing ? (
          <InputBase autoFocus value={editingFolder!.value} onChange={e => setEditingFolder({ ...editingFolder!, value: e.target.value })} onKeyDown={onFolderKey} onBlur={commitFolder} onClick={e => e.stopPropagation()} sx={{ flex: 1, minWidth: 0, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
        ) : <Typography variant="body2" noWrap sx={{ flex: 1 }}>{label}</Typography>}
        {f && !isEditing && (
          <IconButton
            className="folder-more"
            size="small"
            aria-label={t("Folder actions for {{name}}", { name: label })}
            aria-haspopup="menu"
            onClick={e => { e.stopPropagation(); const rect = e.currentTarget.getBoundingClientRect(); openMenu({ top: rect.bottom, left: rect.left }); }}
          >
            <MoreHoriz fontSize="small" />
          </IconButton>
        )}
      </Box>
    );
  };

  const folderPane = (
    <Box component="nav" aria-label={t("Folders")} sx={{ width: isMobile ? "100%" : 232, height: isMobile ? "100%" : undefined, flexShrink: 0, borderRight: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.paper", py: 1, display: "flex", flexDirection: "column", overflowY: "auto" }}>
      {navItem(ALL_CONTACTS, t("All contacts"), <PeopleAltOutlined fontSize="small" />)}
      {navItem(FAVORITES_VIEW, t("Favorites"), <StarBorder fontSize="small" />)}
      {navItem(DEFAULT_CONTACTS, t("Contacts"), <ContactsOutlined fontSize="small" />, { dropId: DEFAULT_CONTACTS })}
      {folderTree.flatMap(({ folder: f, depth }) => [
        navItem(f.id!, f.displayName || "", <FolderOutlined fontSize="small" />, { folder: f, depth: depth + 1, dropId: f.id! }),
        editingFolder && !editingFolder.id && editingFolder.parentId === f.id ? folderInput(depth + 2) : null,
      ])}
      {editingFolder && !editingFolder.id && !editingFolder.parentId && folderInput(1)}
      {categories.length > 0 && <>
        <Typography variant="caption" color="text.secondary" sx={{ px: 2.5, pt: 1.5, pb: 0.5 }}>{t("Categories")}</Typography>
        {categories.map(c => navItem(categoryView(c.displayName || ""), c.displayName || "", <LabelOutlined fontSize="small" sx={{ color: presetColor(c.color) }} />))}
      </>}
      <Box sx={{ flex: 1 }} />
      <Divider />
      <Button startIcon={<Add />} onClick={() => setEditingFolder({ value: "" })} sx={{ m: 1, flexShrink: 0, justifyContent: "flex-start", color: "text.secondary" }}>{t("New folder")}</Button>
    </Box>
  );

  const showList = !isMobile || !contactId;
  const showCard = !isMobile || Boolean(contactId);
  const menuIds = contextMenu?.ids || [];
  const menuFavorite = menuIds.length > 0 && menuIds.every(id => contactsById[id] && isFavorite(contactsById[id]));
  const below = (e: MouseEvent<HTMLElement>): Position => { const rect = e.currentTarget.getBoundingClientRect(); return { top: rect.bottom, left: rect.left }; };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <Box role="toolbar" aria-label={t("Contact actions")} sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 48, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper", overflow: "hidden", "& > *": { flexShrink: 0 } }}>
        <Tooltip title={t("Toggle folder pane")}><IconButton size="small" onClick={() => isMobile ? setFolderDrawer(true) : updatePrefs({ folderPaneVisible: !foldersVisible })} aria-label={t("Toggle folder pane")}><MenuOpen /></IconButton></Tooltip>
        {isMobile ? (
          <Tooltip title={t("New contact")}><Button variant="contained" onClick={e => setNewMenu(e.currentTarget)} aria-label={t("New contact")} sx={{ mx: 1, minWidth: 0, px: 1 }}><Add /></Button></Tooltip>
        ) : (
          <Button variant="contained" startIcon={<Add />} endIcon={<KeyboardArrowDown />} onClick={e => setNewMenu(e.currentTarget)} sx={{ mx: 1 }}>{t("New contact")}</Button>
        )}
        <Menu anchorEl={newMenu} open={Boolean(newMenu)} onClose={() => setNewMenu(null)} TransitionProps={{ onExited: editFolderAfterMenu }}>
          <MenuItem onClick={() => { setNewMenu(null); setEditor({}); }}><ListItemIcon><ContactPageOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Contact")}</ListItemText></MenuItem>
          <MenuItem onClick={() => { setNewMenu(null); pendingFolder.current = { value: "" }; if (isMobile) setFolderDrawer(true); else updatePrefs({ folderPaneVisible: true }); }}><ListItemIcon><CreateNewFolderOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Contact folder")}</ListItemText></MenuItem>
        </Menu>
        {/* On a phone the open card has its own actions, only the checked contacts need one here */}
        {!isMobile && <>
          <Divider orientation="vertical" flexItem sx={{ my: 1 }} />
          <Tooltip title={t("Edit")}><span><IconButton size="small" disabled={!editTarget} onClick={() => editTarget && setEditor({ contact: editTarget })} aria-label={t("Edit")}><Edit /></IconButton></span></Tooltip>
        </>}
        {(!isMobile || selection.length > 0) && <Tooltip title={t("Delete")}><span><IconButton size="small" disabled={targetIds.length === 0} onClick={() => setConfirmDelete(targetIds)} aria-label={t("Delete")}><DeleteOutline /></IconButton></span></Tooltip>}
        {(!isMobile || selection.length > 0) && <>
          <Tooltip title={t("Send email")}><span><IconButton size="small" disabled={targetRecipients.length === 0} onClick={() => handleEmail(targetRecipients)} aria-label={t("Send email")}><MailOutline /></IconButton></span></Tooltip>
          <Tooltip title={t("Schedule meeting")}><span><IconButton size="small" disabled={targetRecipients.length === 0} onClick={() => handleMeeting(targetIds)} aria-label={t("Schedule meeting")}><EventOutlined /></IconButton></span></Tooltip>
          <Tooltip title={t("Categorize")}><span><IconButton size="small" disabled={targetIds.length === 0} onClick={e => setCategoryMenu({ position: below(e), ids: targetIds })} aria-label={t("Categorize")} aria-haspopup="menu"><LabelOutlined /></IconButton></span></Tooltip>
          <Tooltip title={t("Move to")}><span><IconButton size="small" disabled={targetIds.length === 0} onClick={e => setMoveMenu({ position: below(e), ids: targetIds, copy: false })} aria-label={t("Move to")} aria-haspopup="menu"><DriveFileMoveOutlined /></IconButton></span></Tooltip>
        </>}
        {isMobile ? (
          <Tooltip title={t("More actions")}><Box component="span" sx={{ ml: "auto" }}><IconButton size="small" onClick={e => setToolsMenu(e.currentTarget)} disabled={Boolean(importing || exporting)} aria-label={t("More actions")}><MoreHoriz /></IconButton></Box></Tooltip>
        ) : (
          <Button size="small" color="inherit" endIcon={<KeyboardArrowDown />} onClick={e => setToolsMenu(e.currentTarget)} disabled={Boolean(importing || exporting)} sx={{ ml: "auto" }}>{t("Manage")}</Button>
        )}
        <Menu anchorEl={toolsMenu} open={Boolean(toolsMenu)} onClose={() => setToolsMenu(null)}>
          <MenuItem onClick={() => { setToolsMenu(null); importInput.current?.click(); }}><ListItemIcon><FileUploadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Import contacts (CSV or vCard)")}</ListItemText></MenuItem>
          <MenuItem onClick={() => { setToolsMenu(null); setDuplicates(true); }}><ListItemIcon><CleaningServicesOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Clean up duplicates")}</ListItemText></MenuItem>
          <Divider />
          <MenuItem onClick={() => exportContacts("csv", "all")}><ListItemIcon><FileDownloadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Export all as CSV")}</ListItemText></MenuItem>
          <MenuItem onClick={() => exportContacts("vcf", "all")}><ListItemIcon><FileDownloadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Export all as vCard")}</ListItemText></MenuItem>
          <MenuItem disabled={targetIds.length === 0} onClick={() => exportContacts("vcf", "selection")}><ListItemIcon><FileDownloadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Export selection as vCard")}</ListItemText></MenuItem>
        </Menu>
        <input ref={importInput} type="file" accept=".csv,.vcf,.vcard,text/csv,text/vcard" hidden onChange={handleImport} />
      </Box>
      {importing && (
        <Box role="status" sx={{ px: 2, py: 0.75, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper" }}>
          <Typography variant="caption" color="text.secondary">
            {importing.total ? t("Importing contacts… {{done}} of {{total}}", importing) : t("Reading the file…")}
          </Typography>
          <LinearProgress variant={importing.total ? "determinate" : "indeterminate"} value={importing.total ? importing.done / importing.total * 100 : undefined} sx={{ mt: 0.5 }} />
        </Box>
      )}
      {exporting && (
        <Box role="status" sx={{ px: 2, py: 0.75, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper" }}>
          <Typography variant="caption" color="text.secondary">{t("Exporting contacts… {{done}} of {{total}}", exporting)}</Typography>
          <LinearProgress variant="determinate" value={exporting.done / exporting.total * 100} sx={{ mt: 0.5 }} />
        </Box>
      )}
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {foldersVisible && !isMobile && folderPane}
        {isMobile && <Drawer open={folderDrawer} onClose={() => setFolderDrawer(false)} PaperProps={{ sx: { width: 280 } }}>{folderPane}</Drawer>}
        {showList && (
          <Box sx={{ position: "relative", width: isMobile ? "100%" : prefs.listWidth, flexShrink: 0, borderRight: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.paper" }}>
            <ContactList
              list={list}
              contacts={contacts}
              title={title}
              search={search}
              selectedId={contactId}
              selection={selection}
              sort={prefs.sort}
              nameOrder={prefs.nameOrder}
              onSortChange={sort => updatePrefs({ sort })}
              onNameOrderChange={nameOrder => updatePrefs({ nameOrder })}
              onSelect={handleSelect}
              onNavigate={handleNavigate}
              onCheck={c => { anchor.current = c.id; dispatch(toggleContactSelection(c.id!)); }}
              onCheckAll={checked => checked ? selectAll() : dispatch(setContactSelection([]))}
              onContextMenu={(c, e) => { e.preventDefault(); setContextMenu({ position: { top: e.clientY, left: e.clientX }, ids: selection.includes(c.id!) ? selection : [c.id!] }); }}
              onRetry={() => dispatch(loadContacts({ folderId: sourceId, force: true }))}
            />
            {!isMobile && (
              <Box
                role="separator"
                aria-orientation="vertical"
                aria-label={t("Resize contact list")}
                aria-valuenow={prefs.listWidth}
                tabIndex={0}
                onPointerDown={resizeList}
                onKeyDown={e => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  updatePrefs({ listWidth: clampListWidth(prefs.listWidth + (e.key === "ArrowRight" ? 16 : -16)) });
                }}
                sx={{ position: "absolute", top: 0, bottom: 0, right: -3, width: 6, zIndex: 2, cursor: "col-resize", touchAction: "none", "&:hover, &:focus-visible": { bgcolor: "primary.main", opacity: 0.4, outline: "none" } }}
              />
            )}
          </Box>
        )}
        {showCard && (
          <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", bgcolor: "background.paper" }}>
            {selected ? (
              <ContactCard
                contact={selected}
                onEdit={() => setEditor({ contact: selected })}
                onDelete={() => setConfirmDelete([selected.id!])}
                onEmail={address => handleEmail([{ address, name: selected.displayName }])}
                onMeeting={() => handleMeeting([selected.id!])}
                onFavorite={favorite => dispatch(setContactsFavorite({ ids: [selected.id!], favorite }))}
                onOpenMessage={openMessage}
                onOpenEvent={openEvent}
                onBack={isMobile ? () => navigate(path()) : undefined}
              />
            ) : contactId && lookup?.id === contactId && !lookup.missing ? (
              <Box sx={{ display: "flex", gap: 2, p: { xs: 2, md: 3 } }} aria-busy>
                <Skeleton variant="circular" width={88} height={88} />
                <Box sx={{ flex: 1 }}><Skeleton width="40%" height={36} /><Skeleton width="60%" /><Skeleton width="30%" /></Box>
              </Box>
            ) : contactId && lookup?.id === contactId ? (
              <EmptyState icon={<PersonOffOutlined />} title={t("Contact not found")} description={t("It may have been deleted or moved.")} action={<Button variant="outlined" onClick={() => navigate(path(), { replace: true })}>{t("Back to contacts")}</Button>} />
            ) : (
              <EmptyState icon={<PeopleAltOutlined />} title={t("Select a contact")} description={t("Choose a contact from the list or create a new one.")} action={<Button variant="outlined" startIcon={<Add />} onClick={() => setEditor({})}>{t("New contact")}</Button>} />
            )}
          </Box>
        )}
      </Box>

      <Menu open={Boolean(contextMenu)} onClose={() => setContextMenu(null)} anchorReference="anchorPosition" anchorPosition={contextMenu?.position} MenuListProps={{ dense: true }}>
        {menuIds.length === 1 && <MenuItem onClick={() => { const c = contactsById[menuIds[0]]; setContextMenu(null); if (c) setEditor({ contact: c }); }}><ListItemIcon><Edit fontSize="small" /></ListItemIcon><ListItemText>{t("Edit")}</ListItemText></MenuItem>}
        <MenuItem disabled={recipients(menuIds).length === 0} onClick={() => { setContextMenu(null); handleEmail(recipients(menuIds)); }}><ListItemIcon><MailOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Send email")}</ListItemText></MenuItem>
        <MenuItem disabled={recipients(menuIds).length === 0} onClick={() => { setContextMenu(null); handleMeeting(menuIds); }}><ListItemIcon><EventOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Schedule meeting")}</ListItemText></MenuItem>
        <Divider />
        <MenuItem onClick={() => { setContextMenu(null); dispatch(setContactsFavorite({ ids: menuIds, favorite: !menuFavorite })); }}>
          <ListItemIcon>{menuFavorite ? <Star fontSize="small" /> : <StarBorder fontSize="small" />}</ListItemIcon><ListItemText>{menuFavorite ? t("Remove from favorites") : t("Add to favorites")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { setCategoryMenu(contextMenu); setContextMenu(null); }}><ListItemIcon><LabelOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Categorize")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setMoveMenu(contextMenu && { ...contextMenu, copy: false }); setContextMenu(null); }}><ListItemIcon><DriveFileMoveOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Move to")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setMoveMenu(contextMenu && { ...contextMenu, copy: true }); setContextMenu(null); }}><ListItemIcon><ContentCopyOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Copy to")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setContextMenu(null); exportContacts("vcf", "selection", menuIds); }}><ListItemIcon><FileDownloadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Export as vCard")}</ListItemText></MenuItem>
        <Divider />
        <MenuItem onClick={() => { setConfirmDelete(menuIds); setContextMenu(null); }}><ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete")}</ListItemText></MenuItem>
      </Menu>
      <Menu open={Boolean(categoryMenu)} onClose={() => setCategoryMenu(null)} anchorReference="anchorPosition" anchorPosition={categoryMenu?.position} MenuListProps={{ dense: true, "aria-label": t("Categorize") }}>
        {categories.length === 0 && <MenuItem disabled>{t("No categories yet")}</MenuItem>}
        {categories.map(c => {
          const ids = categoryMenu?.ids || [];
          const all = ids.length > 0 && ids.every(id => contactsById[id]?.categories?.includes(c.displayName!));
          return (
            <MenuItem key={c.id} onClick={() => { setCategoryMenu(null); dispatch(categorizeContacts({ ids, category: c.displayName!, add: !all })); }}>
              <ListItemIcon><Box sx={{ width: 12, height: 12, borderRadius: "50%", bgcolor: presetColor(c.color) }} /></ListItemIcon>
              <ListItemText>{c.displayName}</ListItemText>
              {all && <Check fontSize="small" sx={{ ml: 2 }} />}
            </MenuItem>
          );
        })}
      </Menu>
      <Menu open={Boolean(moveMenu)} onClose={() => setMoveMenu(null)} anchorReference="anchorPosition" anchorPosition={moveMenu?.position} MenuListProps={{ dense: true, "aria-label": moveMenu?.copy ? t("Copy to") : t("Move to") }}>
        {[{ id: DEFAULT_CONTACTS, label: t("Contacts"), depth: 0 }, ...folderTree.map(({ folder: f, depth }) => ({ id: f.id!, label: f.displayName || "", depth: depth + 1 }))].map(target => (
          <MenuItem key={target.id} onClick={() => { const menu = moveMenu; setMoveMenu(null); if (menu) handleMove(menu.ids, target.id, menu.copy); }} sx={{ pl: 2 + target.depth * 2 }}>
            <ListItemIcon>{target.id === DEFAULT_CONTACTS ? <ContactsOutlined fontSize="small" /> : <FolderOutlined fontSize="small" />}</ListItemIcon>
            <ListItemText>{target.label}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
      <Menu open={Boolean(folderMenu)} onClose={() => setFolderMenu(null)} anchorReference="anchorPosition" anchorPosition={folderMenu?.anchor} MenuListProps={{ dense: true }} TransitionProps={{ onExited: editFolderAfterMenu }}>
        <MenuItem onClick={() => { pendingFolder.current = { parentId: folderMenu!.folder.id!, value: "" }; setFolderMenu(null); }}><ListItemIcon><CreateNewFolderOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("New subfolder")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { pendingFolder.current = { id: folderMenu!.folder.id!, value: folderMenu!.folder.displayName || "" }; setFolderMenu(null); }}><ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Rename")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setConfirmDeleteFolder(folderMenu!.folder); setFolderMenu(null); }}><ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete folder")}</ListItemText></MenuItem>
      </Menu>
      {editor && <ContactEditor contact={editor.contact} folderId={folderId} onClose={() => setEditor(null)} onSaved={c => !editor.contact && c.id && navigate(path(c.id))} />}
      {duplicates && <DuplicatesDialog onMerge={handleMerge} onClose={() => setDuplicates(false)} />}
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={confirmDelete && confirmDelete.length > 1 ? t("Delete {{count}} contacts?", { count: confirmDelete.length }) : t("Delete contact?")}
        description={t("This cannot be undone.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={handleDelete}
        onClose={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={Boolean(confirmDeleteFolder)}
        title={t("Delete folder \"{{name}}\"?", { name: confirmDeleteFolder?.displayName || "" })}
        description={t("The folder, its subfolders and all contacts in them will be deleted. This cannot be undone.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => {
          const f = confirmDeleteFolder;
          if (!f?.id) return;
          dispatch(deleteContactFolder(f.id));
          if (folderId && folderWithDescendants(folders, f.id).has(folderId)) navigate("/contacts/all");
        }}
        onClose={() => setConfirmDeleteFolder(null)}
      />
    </Box>
  );
};

export default PeopleView;
