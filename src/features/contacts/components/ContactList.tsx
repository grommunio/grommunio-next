// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Divider, IconButton, ListItemIcon, ListItemText, ListSubheader, Menu, MenuItem, Skeleton, Tooltip, Typography } from "@mui/material";
import { Check, ErrorOutline, PeopleAltOutlined, SearchOff, Sort, Star } from "@mui/icons-material";
import { DragEvent, Fragment, KeyboardEvent, memo, MouseEvent, MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Contact } from "microsoft-graph";
import type { ContactList as ContactListState } from "../contactsSlice";
import PersonAvatar from "../../../components/common/PersonAvatar";
import EmptyState from "../../../components/common/EmptyState";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadContactPhoto } from "../contactsSlice";
import { ContactSort, isFavorite, listName, NameOrder, sectionOf } from "../contactUtils";

export const CONTACT_DRAG_TYPE = "application/x-grommunio-contacts";

type ContactListProps = {
  list?: ContactListState;
  // sorted the way they are shown
  contacts: Contact[];
  title: string;
  search: string;
  selectedId?: string;
  selection: string[];
  sort: ContactSort;
  nameOrder: NameOrder;
  onSortChange: (sort: ContactSort) => void;
  onNameOrderChange: (order: NameOrder) => void;
  onSelect: (contact: Contact, e: MouseEvent | KeyboardEvent) => void;
  // Keyboard navigation: the focused contact, with shift held for a range
  onNavigate: (contact: Contact, extend: boolean) => void;
  onCheck: (contact: Contact) => void;
  onCheckAll: (checked: boolean) => void;
  onContextMenu: (contact: Contact, e: MouseEvent) => void;
  onRetry: () => void;
};

type Handlers = Pick<ContactListProps, "onSelect" | "onCheck" | "onContextMenu"> & { onDragStart: (contact: Contact, e: DragEvent) => void };

// Rows are mounted in steps while scrolling, a large address book would block the page otherwise
const ROW_STEP = 200;

type RowProps = {
  contact: Contact;
  name: string;
  photo?: string | null;
  selected: boolean;
  checked: boolean;
  selectionMode: boolean;
  focusable: boolean;
  handlers: MutableRefObject<Handlers>;
  t: TFunction;
};

const ContactRow = memo(({ contact, name, photo, selected, checked, selectionMode, focusable, handlers, t }: RowProps) => {
  const email = contact.emailAddresses?.[0]?.address;
  const secondary = email || [contact.jobTitle, contact.companyName].filter(Boolean).join(" · ") || contact.mobilePhone || contact.businessPhones?.[0] || "";
  return (
    <Box
      role="option"
      data-id={contact.id}
      aria-selected={selected}
      tabIndex={focusable ? 0 : -1}
      draggable
      onDragStart={e => handlers.current.onDragStart(contact, e)}
      onClick={e => handlers.current.onSelect(contact, e)}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handlers.current.onSelect(contact, e); }
      }}
      onContextMenu={e => handlers.current.onContextMenu(contact, e)}
      sx={{
        display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 0.75, cursor: "pointer", borderBottom: 1, borderColor: "divider", userSelect: "none",
        // Rows far off screen are not laid out or painted
        contentVisibility: "auto", containIntrinsicSize: "auto 53px",
        bgcolor: selected ? (theme => theme.palette.mode === "dark" ? "rgba(255,255,255,0.08)" : "primary.main" + "14") : checked ? "action.selected" : "transparent",
        "&:hover": { bgcolor: selected ? undefined : "action.hover" },
        "&:hover .contact-check, &:focus-within .contact-check": { opacity: 1 }, "&:hover .contact-avatar, &:focus-within .contact-avatar": { opacity: 0 },
        "&:focus-visible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 },
      }}
    >
      <Box sx={{ position: "relative", width: 36, height: 36, flexShrink: 0 }}>
        <Box className="contact-avatar" sx={{ opacity: selectionMode ? 0 : 1, transition: "opacity .1s" }}>
          <PersonAvatar name={contact.displayName} email={email} src={photo} size={36} />
        </Box>
        <Checkbox className="contact-check" size="small" checked={checked} onClick={e => e.stopPropagation()} onChange={() => handlers.current.onCheck(contact)} sx={{ position: "absolute", inset: 0, p: 0.75, opacity: selectionMode ? 1 : 0, transition: "opacity .1s" }} inputProps={{ "aria-label": t("Select {{name}}", { name }) }} />
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>{name || t("(No name)")}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{secondary}</Typography>
      </Box>
      {isFavorite(contact) && <Star fontSize="small" sx={{ color: "warning.main", fontSize: 16 }} titleAccess={t("Favorite")} />}
    </Box>
  );
});
ContactRow.displayName = "ContactRow";

const ContactList = ({
  list, contacts, title, search, selectedId, selection, sort, nameOrder, onSortChange, onNameOrderChange,
  onSelect, onNavigate, onCheck, onCheckAll, onContextMenu, onRetry,
}: ContactListProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const photos = useTypeSelector(state => state.contacts.photos);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [sortMenu, setSortMenu] = useState<HTMLElement | null>(null);
  const [limit, setLimit] = useState(ROW_STEP);

  const checked = useMemo(() => new Set(selection), [selection]);
  const selectionMode = selection.length > 0;
  const allChecked = contacts.length > 0 && contacts.every(c => checked.has(c.id!));
  const loading = list?.loading && contacts.length === 0;
  const selectedIndex = contacts.findIndex(c => c.id === selectedId);
  // The open contact is always mounted
  const shown = Math.max(limit, selectedIndex + 1);
  const rows = useMemo(() => shown < contacts.length ? contacts.slice(0, shown) : contacts, [contacts, shown]);

  const handlers = useRef<Handlers>(null!);
  handlers.current = {
    onSelect, onCheck, onContextMenu,
    onDragStart: (contact, e) => {
      e.dataTransfer.setData(CONTACT_DRAG_TYPE, JSON.stringify(checked.has(contact.id!) ? selection : [contact.id]));
      e.dataTransfer.effectAllowed = "copyMove";
    },
  };

  useEffect(() => { setLimit(ROW_STEP); }, [list?.key, sort, search, title]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || shown >= contacts.length) return;
    const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) setLimit(shown + ROW_STEP); }, { root: scrollRef.current, rootMargin: "600px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [shown, contacts.length]);

  // Photos are only fetched for rows that stay on screen for a moment
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const timers = new Map<string, number>();
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      const id = (entry.target as HTMLElement).dataset.id;
      if (!id) return;
      window.clearTimeout(timers.get(id));
      if (!entry.isIntersecting) return;
      timers.set(id, window.setTimeout(() => { observer.unobserve(entry.target); dispatch(loadContactPhoto(id)); }, 200));
    }), { root, rootMargin: "100px" });
    root.querySelectorAll('[role="option"]').forEach(row => observer.observe(row));
    return () => {
      observer.disconnect();
      timers.forEach(timer => window.clearTimeout(timer));
    };
  }, [rows]);

  useEffect(() => {
    scrollRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedId, loading, list?.key]);

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onCheckAll(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const options = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
    if (!options.length) return;
    e.preventDefault();
    const current = options.findIndex(o => o.contains(document.activeElement));
    const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1
      : Math.max(0, Math.min(options.length - 1, current + (e.key === "ArrowDown" ? 1 : -1)));
    options[next]?.focus();
    const contact = rows[next];
    if (contact && next !== current) onNavigate(contact, e.shiftKey);
  };

  const focusIndex = Math.max(0, selectedIndex);
  let lastSection = "";

  const sortItem = (value: ContactSort, label: string) => (
    <MenuItem key={value} selected={sort === value} onClick={() => { setSortMenu(null); onSortChange(value); }}>
      <ListItemIcon>{sort === value && <Check fontSize="small" />}</ListItemIcon><ListItemText>{label}</ListItemText>
    </MenuItem>
  );
  const orderItem = (value: NameOrder, label: string) => (
    <MenuItem key={value} selected={nameOrder === value} onClick={() => { setSortMenu(null); onNameOrderChange(value); }}>
      <ListItemIcon>{nameOrder === value && <Check fontSize="small" />}</ListItemIcon><ListItemText>{label}</ListItemText>
    </MenuItem>
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%" }} aria-label={t("Contact list")}>
      <Box sx={{ display: "flex", alignItems: "center", px: 1, minHeight: 44, borderBottom: 1, borderColor: "divider", gap: 1 }}>
        <Checkbox size="small" checked={allChecked} indeterminate={selectionMode && !allChecked} onChange={e => onCheckAll(e.target.checked)} sx={{ p: 0.5 }} inputProps={{ "aria-label": t("Select all") }} />
        <Typography variant="subtitle2" noWrap sx={{ flex: 1, minWidth: 0 }} aria-live="polite">
          {selectionMode ? t("{{count}} selected", { count: selection.length })
            : search ? t("{{count}} results for \"{{query}}\"", { count: contacts.length, query: search })
              : title}
          {!selectionMode && !search && list?.loaded && !list.error && <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>{contacts.length}</Typography>}
        </Typography>
        <Tooltip title={t("Sort and name format")}><IconButton size="small" onClick={e => setSortMenu(e.currentTarget)} aria-label={t("Sort and name format")} aria-haspopup="menu"><Sort fontSize="small" /></IconButton></Tooltip>
        <Menu anchorEl={sortMenu} open={Boolean(sortMenu)} onClose={() => setSortMenu(null)} MenuListProps={{ dense: true }}>
          <ListSubheader sx={{ lineHeight: "32px" }}>{t("Sort by")}</ListSubheader>
          {sortItem("firstName", t("First name"))}
          {sortItem("lastName", t("Last name"))}
          {sortItem("company", t("Company"))}
          {sortItem("recent", t("Recently added"))}
          <Divider />
          <ListSubheader sx={{ lineHeight: "32px" }}>{t("Name format")}</ListSubheader>
          {orderItem("firstLast", t("First Last"))}
          {orderItem("lastFirst", t("Last, First"))}
        </Menu>
      </Box>
      <Box ref={scrollRef} role="listbox" aria-multiselectable aria-label={title} onKeyDown={handleKeyDown} sx={{ flex: 1, overflowY: "auto" }}>
        {loading && Array.from({ length: 10 }).map((_, i) => (
          <Box key={i} sx={{ display: "flex", gap: 1.5, alignItems: "center", px: 1.5, py: 1 }}>
            <Skeleton variant="circular" width={36} height={36} /><Box sx={{ flex: 1 }}><Skeleton width="50%" /><Skeleton width="70%" /></Box>
          </Box>
        ))}
        {!loading && list?.error && contacts.length === 0 && (
          <EmptyState icon={<ErrorOutline />} title={t("Could not load contacts")} description={t(list.error)} action={<Button variant="outlined" onClick={onRetry}>{t("Retry")}</Button>} />
        )}
        {!loading && list?.loaded && !list.error && contacts.length === 0 && (
          search ? <EmptyState icon={<SearchOff />} title={t("No results")} /> : <EmptyState icon={<PeopleAltOutlined />} title={t("No contacts")} description={t("Contacts you add will show up here.")} />
        )}
        {!loading && rows.map((contact, index) => {
          const section = sectionOf(contact, sort);
          const header = !search && section !== lastSection ? section : null;
          lastSection = section;
          return (
            <Fragment key={contact.id}>
              {header && <Typography variant="caption" sx={{ display: "block", px: 1.5, py: 0.25, fontWeight: 700, color: "primary.main", bgcolor: "background.default", position: "sticky", top: 0, zIndex: 1 }}>{header}</Typography>}
              <ContactRow
                contact={contact}
                name={listName(contact, nameOrder)}
                photo={photos[contact.id!]}
                selected={contact.id === selectedId}
                checked={checked.has(contact.id!)}
                selectionMode={selectionMode}
                focusable={index === focusIndex}
                handlers={handlers}
                t={t}
              />
            </Fragment>
          );
        })}
        <div ref={sentinelRef} style={{ height: 1 }} />
      </Box>
    </Box>
  );
};

export default ContactList;
