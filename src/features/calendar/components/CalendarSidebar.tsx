// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Collapse, Divider, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip, Typography } from "@mui/material";
import { Add, CreateNewFolderOutlined, FileUploadOutlined, DeleteOutline, DriveFileRenameOutline, ErrorOutline, ExpandMore, ChevronRight, MoreHoriz, Palette, PersonAddAlt1Outlined, Share } from "@mui/icons-material";
import { DateCalendar } from "@mui/x-date-pickers/DateCalendar";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { PickersDay, PickersDayProps } from "@mui/x-date-pickers/PickersDay";
import { alpha, useTheme } from "@mui/material/styles";
import { KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Calendar } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { CALENDAR_COLORS, calendarColor, CalendarSection, createCalendar, createCalendarGroup, deleteCalendar, deleteCalendarGroup, groupCalendars, removeSharedCalendar, renameCalendarGroup, setSharedCalendarColor, toggleCalendarVisible, updateCalendar } from "../calendarSlice";
import { isSharedCalendarId } from "../prefs";
import { isPersonalAccount } from "../account";
import AddSharedCalendarDialog from "./AddSharedCalendarDialog";
import ImportCalendarDialog from "./ImportCalendarDialog";
import { dayjs, Dayjs } from "../dates";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import ShareCalendarDialog from "./ShareCalendarDialog";

type CalendarSidebarProps = {
  date: Date;
  onDateChange: (date: Date) => void;
  // First and last day the main view shows
  shown: { start: Date; end: Date };
};

// Sections without a group id only exist while the groups are unknown
const sectionKey = (section: CalendarSection) => section.id || "own";

function DayInRange(props: PickersDayProps<Dayjs> & { shownStart?: Dayjs; shownEnd?: Dayjs }) {
  const { shownStart, shownEnd, day, ...other } = props;
  const inRange = Boolean(shownStart && shownEnd) && !day.isBefore(shownStart, "day") && !day.isAfter(shownEnd, "day");
  const first = inRange && day.isSame(shownStart, "day");
  const last = inRange && day.isSame(shownEnd, "day");
  return (
    <Box
      sx={{
        bgcolor: theme => inRange && !(first && last) ? alpha(theme.palette.primary.main, 0.14) : undefined,
        borderTopLeftRadius: first ? "50%" : 0, borderBottomLeftRadius: first ? "50%" : 0,
        borderTopRightRadius: last ? "50%" : 0, borderBottomRightRadius: last ? "50%" : 0,
      }}
    >
      <PickersDay {...other} day={day} />
    </Box>
  );
}

const CalendarSidebar = ({ date, onDateChange, shown }: CalendarSidebarProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const { calendars, groups, visibleCalendarIds, prefs, calendarErrors } = useTypeSelector(state => state.calendar);
  const ownAddress = useTypeSelector(state => state.session.me.mail || state.session.me.userPrincipalName);
  // Personal accounts get shared calendars in their own groups once they accept the invitation
  const canOpenShared = !isPersonalAccount(ownAddress);
  const [sharedOpen, setSharedOpen] = useState(true);
  const [addMenu, setAddMenu] = useState<HTMLElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [addingShared, setAddingShared] = useState(false);
  const sections = useMemo(() => groupCalendars(groups, calendars.filter(c => !isSharedCalendarId(c.id))), [groups, calendars]);
  const sharedCalendars = calendars.filter(c => isSharedCalendarId(c.id));
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [groupMenu, setGroupMenu] = useState<{ anchor: HTMLElement; section: CalendarSection } | null>(null);
  // Without an id a new group is being named
  const [editingGroup, setEditingGroup] = useState<{ id?: string; value: string } | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<CalendarSection | null>(null);
  const newRow = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; calendar: Calendar } | null>(null);
  const [colorMenu, setColorMenu] = useState<{ anchor: HTMLElement; calendar: Calendar } | null>(null);
  // Without an id a new calendar is being named, in the section it was started from
  const [editing, setEditing] = useState<{ id?: string; section?: string; groupId?: string; value: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Calendar | null>(null);
  const [sharing, setSharing] = useState<Calendar | null>(null);

  // A menu takes the focus back while it closes, so name fields only open once it is gone
  const afterMenu = useRef<(() => void) | null>(null);
  const closeMenuThen = (close: () => void, action: () => void) => {
    afterMenu.current = action;
    close();
  };
  const menuTransition = {
    onExited: () => {
      const action = afterMenu.current;
      afterMenu.current = null;
      action?.();
    },
  };

  const selected = useMemo(() => dayjs(date), [date.getTime()]);
  const shownStart = useMemo(() => dayjs(shown.start), [shown.start.getTime()]);
  const shownEnd = useMemo(() => dayjs(shown.end), [shown.end.getTime()]);

  const commitEdit = () => {
    if (!editing) return;
    const name = editing.value.trim();
    if (name) {
      if (editing.id) dispatch(updateCalendar({ id: editing.id, name }));
      else dispatch(createCalendar({ name, groupId: editing.groupId }));
    }
    setEditing(null);
  };

  const commitGroup = () => {
    if (!editingGroup) return;
    const name = editingGroup.value.trim();
    if (name) {
      if (editingGroup.id) dispatch(renameCalendarGroup({ id: editingGroup.id, name }));
      else dispatch(createCalendarGroup(name));
    }
    setEditingGroup(null);
  };

  const onGroupKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commitGroup();
    if (e.key === "Escape") setEditingGroup(null);
  };

  const showNewRow = () => newRow.current?.scrollIntoView?.({ block: "nearest" });

  const addCalendar = (section: CalendarSection) => {
    setClosed(c => ({ ...c, [sectionKey(section)]: false }));
    setEditing({ section: sectionKey(section), groupId: section.id, value: "" });
  };

  const adding = editing && !editing.id ? editing.section : undefined;
  const addingGroup = Boolean(editingGroup && !editingGroup.id);

  // A section that has to expand first scrolls once it is open
  useEffect(() => {
    if (adding || addingGroup) showNewRow();
  }, [adding, addingGroup]);

  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commitEdit();
    if (e.key === "Escape") setEditing(null);
  };

  const openMenu = (calendar: Calendar) => (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setMenu({ anchor: e.currentTarget, calendar });
  };

  const renderCalendar = (calendar: Calendar) => {
    const color = calendarColor(calendar, theme.palette.primary.main, calendars);
    const visible = visibleCalendarIds.includes(calendar.id!);
    const isEditing = editing?.id === calendar.id;
    return (
      <Box
        key={calendar.id}
        onClick={() => !isEditing && dispatch(toggleCalendarVisible(calendar.id!))}
        sx={{ display: "flex", alignItems: "center", pl: 1, pr: 0.5, height: 34, mx: 1, borderRadius: 1.5, cursor: "pointer", "&:hover": { bgcolor: "action.hover" }, "&:hover .cal-more, &:focus-within .cal-more": { opacity: 1 } }}
      >
        <Checkbox
          size="small"
          checked={visible}
          onChange={() => dispatch(toggleCalendarVisible(calendar.id!))}
          onClick={e => e.stopPropagation()}
          sx={{ p: 0.5, color, "&.Mui-checked": { color } }}
          inputProps={{ "aria-label": calendar.name || "" }}
        />
        {isEditing ? (
          <InputBase autoFocus value={editing?.value || ""} onChange={e => setEditing({ id: calendar.id!, value: e.target.value })} onKeyDown={onEditKey} onBlur={commitEdit} onClick={e => e.stopPropagation()} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
        ) : (
          <Typography variant="body2" noWrap sx={{ flex: 1, ml: 0.5 }}>{calendar.name}</Typography>
        )}
        {calendarErrors[calendar.id!] && (
          <Tooltip title={isSharedCalendarId(calendar.id) ? t("This calendar could not be loaded. It may not be shared with you.") : t("This calendar could not be loaded.")}>
            <ErrorOutline fontSize="small" color="error" sx={{ mr: 0.5 }} />
          </Tooltip>
        )}
        <IconButton className="cal-more" size="small" onClick={openMenu(calendar)} sx={{ opacity: 0 }} aria-label={t("Calendar options")}>
          <MoreHoriz fontSize="small" />
        </IconButton>
      </Box>
    );
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflowY: "auto" }}>
      <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
        <DateCalendar
          value={selected}
          onChange={value => value && onDateChange(value.toDate())}
          showDaysOutsideCurrentMonth
          displayWeekNumber={prefs.showWeekNumbers}
          fixedWeekNumber={6}
          slots={{ day: DayInRange as any }}
          slotProps={{ day: { shownStart, shownEnd } as any }}
          // Stock cells are 40px wide, seven of them (eight with week numbers) don't fit the sidebar
          sx={{
            width: "100%", height: "auto", maxHeight: "none", flexShrink: 0,
            "& .MuiPickersDay-root, & .MuiDayCalendar-weekDayLabel, & .MuiDayCalendar-weekNumber, & .MuiDayCalendar-weekNumberLabel": { width: 32, height: 32, margin: 0 },
            "& .MuiPickersDay-root": { fontSize: 12 },
            "& .MuiDayCalendar-weekDayLabel, & .MuiDayCalendar-weekNumber, & .MuiDayCalendar-weekNumberLabel": { fontSize: 11 },
            "& .MuiDayCalendar-slideTransition": { minHeight: 6 * 36 },
            "& .MuiPickersCalendarHeader-root": { pl: 2.5, pr: 1 },
          }}
        />
      </LocalizationProvider>
      <Divider />
      {sections.map((section, index) => {
        const key = sectionKey(section);
        const open = !closed[key];
        return (
          <Box key={key} sx={{ mt: index ? 1 : 0 }}>
            <Box sx={{ display: "flex", alignItems: "center", px: 1, py: 0.5, "&:hover .group-more, &:focus-within .group-more": { opacity: 1 } }}>
              <IconButton size="small" onClick={() => setClosed({ ...closed, [key]: open })} aria-label={open ? t("Collapse") : t("Expand")} aria-expanded={open}>
                {open ? <ExpandMore fontSize="small" /> : <ChevronRight fontSize="small" />}
              </IconButton>
              {section.id && editingGroup?.id === section.id ? (
                <InputBase autoFocus value={editingGroup.value} onChange={e => setEditingGroup({ id: section.id, value: e.target.value })} onKeyDown={onGroupKey} onBlur={commitGroup} inputProps={{ "aria-label": t("Group name") }} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
              ) : (
                <Typography variant="subtitle2" noWrap sx={{ flex: 1 }}>{section.name || t("My calendars")}</Typography>
              )}
              {section.id && (
                <IconButton className="group-more" size="small" onClick={e => setGroupMenu({ anchor: e.currentTarget, section })} sx={{ opacity: 0 }} aria-label={t("Group options")} aria-haspopup="menu">
                  <MoreHoriz fontSize="small" />
                </IconButton>
              )}
              <Tooltip title={t("Add calendar")}>
                <IconButton size="small" onClick={() => addCalendar(section)} aria-label={t("Add calendar")}><Add fontSize="small" /></IconButton>
              </Tooltip>
            </Box>
            <Collapse in={open} onEntered={showNewRow}>
              {section.calendars.map(renderCalendar)}
              {adding === key && editing && (
                <Box ref={newRow} sx={{ display: "flex", alignItems: "center", pl: 1, pr: 0.5, height: 34, mx: 1 }}>
                  <Box sx={{ width: 28 }} />
                  <InputBase autoFocus placeholder={t("Calendar name")} value={editing.value} onChange={e => setEditing({ ...editing, value: e.target.value })} onKeyDown={onEditKey} onBlur={commitEdit} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
                </Box>
              )}
            </Collapse>
          </Box>
        );
      })}
      {addingGroup && editingGroup && (
        <Box ref={newRow} sx={{ display: "flex", alignItems: "center", px: 1, py: 0.5, mt: 1 }}>
          <Box sx={{ width: 30 }} />
          <InputBase autoFocus placeholder={t("Group name")} value={editingGroup.value} onChange={e => setEditingGroup({ value: e.target.value })} onKeyDown={onGroupKey} onBlur={commitGroup} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
        </Box>
      )}
      {(canOpenShared || sharedCalendars.length > 0) && (
        <>
          <Box sx={{ display: "flex", alignItems: "center", px: 1, py: 0.5, mt: 1 }}>
            <IconButton size="small" onClick={() => setSharedOpen(!sharedOpen)} aria-label={sharedOpen ? t("Collapse") : t("Expand")}>
              {sharedOpen ? <ExpandMore fontSize="small" /> : <ChevronRight fontSize="small" />}
            </IconButton>
            <Typography variant="subtitle2" sx={{ flex: 1 }}>{t("Shared calendars")}</Typography>
            {canOpenShared && (
              <Tooltip title={t("Add a shared calendar")}>
                <IconButton size="small" onClick={() => setAddingShared(true)} aria-label={t("Add a shared calendar")}><PersonAddAlt1Outlined fontSize="small" /></IconButton>
              </Tooltip>
            )}
          </Box>
          <Collapse in={sharedOpen}>
            {sharedCalendars.map(renderCalendar)}
            {sharedCalendars.length === 0 && (
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 2.5, py: 0.5 }}>{t("Open calendars that others shared with you.")}</Typography>
            )}
          </Collapse>
        </>
      )}
      <Box sx={{ flex: 1 }} />
      <Divider />
      <Button startIcon={<Add />} onClick={e => setAddMenu(e.currentTarget)} aria-haspopup="menu" sx={{ m: 1, justifyContent: "flex-start", color: "text.secondary" }}>{t("Add calendar")}</Button>

      <Menu anchorEl={addMenu} open={Boolean(addMenu)} onClose={() => setAddMenu(null)} TransitionProps={menuTransition}>
        <MenuItem onClick={() => closeMenuThen(() => setAddMenu(null), () => addCalendar(sections.find(section => section.isDefault) || sections[0]))}>
          <ListItemIcon><Add fontSize="small" /></ListItemIcon><ListItemText>{t("Create blank calendar")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { setImporting(true); setAddMenu(null); }}>
          <ListItemIcon><FileUploadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Upload from file")}</ListItemText>
        </MenuItem>
      </Menu>

      <Menu anchorEl={groupMenu?.anchor} open={Boolean(groupMenu)} onClose={() => setGroupMenu(null)} TransitionProps={menuTransition}>
        <MenuItem onClick={() => closeMenuThen(() => setGroupMenu(null), () => setEditingGroup({ value: "" }))}>
          <ListItemIcon><CreateNewFolderOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("New calendar group")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { const { id, name } = groupMenu!.section; closeMenuThen(() => setGroupMenu(null), () => setEditingGroup({ id, value: name || "" })); }} disabled={groupMenu?.section.isDefault}>
          <ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Rename group")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { setConfirmDeleteGroup(groupMenu!.section); setGroupMenu(null); }} disabled={groupMenu?.section.isDefault || Boolean(groupMenu?.section.calendars.length)}>
          <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon>
          <ListItemText secondary={!groupMenu?.section.isDefault && groupMenu?.section.calendars.length ? t("Only empty groups can be deleted") : undefined}>{t("Delete group")}</ListItemText>
        </MenuItem>
      </Menu>

      <Menu anchorEl={menu?.anchor} open={Boolean(menu) && isSharedCalendarId(menu?.calendar.id)} onClose={() => setMenu(null)}>
        <MenuItem onClick={e => { setColorMenu({ anchor: e.currentTarget, calendar: menu!.calendar }); setMenu(null); }}>
          <ListItemIcon><Palette fontSize="small" /></ListItemIcon><ListItemText>{t("Color")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { dispatch(removeSharedCalendar(menu!.calendar.id!)); setMenu(null); }}>
          <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Remove from my calendars")}</ListItemText>
        </MenuItem>
      </Menu>
      <Menu anchorEl={menu?.anchor} open={Boolean(menu) && !isSharedCalendarId(menu?.calendar.id)} onClose={() => setMenu(null)} TransitionProps={menuTransition}>
        <MenuItem onClick={() => { const { id, name } = menu!.calendar; closeMenuThen(() => setMenu(null), () => setEditing({ id: id!, value: name || "" })); }} disabled={menu?.calendar.isDefaultCalendar || menu?.calendar.canEdit === false}>
          <ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Rename")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={e => { setColorMenu({ anchor: e.currentTarget, calendar: menu!.calendar }); setMenu(null); }}>
          <ListItemIcon><Palette fontSize="small" /></ListItemIcon><ListItemText>{t("Color")}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { setSharing(menu!.calendar); setMenu(null); }} disabled={menu?.calendar.canShare === false}>
          <ListItemIcon><Share fontSize="small" /></ListItemIcon><ListItemText>{t("Sharing and permissions")}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={() => { setConfirmDelete(menu!.calendar); setMenu(null); }} disabled={menu?.calendar.isDefaultCalendar || menu?.calendar.isRemovable === false}>
          <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete")}</ListItemText>
        </MenuItem>
      </Menu>
      <Menu anchorEl={colorMenu?.anchor} open={Boolean(colorMenu)} onClose={() => setColorMenu(null)}>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 1, p: 1.5 }}>
          {CALENDAR_COLORS.map(c => (
            <Tooltip key={c.name} title={t(c.label)}>
              <Box component="button" type="button" aria-label={t(c.label)} onClick={() => { const id = colorMenu!.calendar.id!; dispatch(isSharedCalendarId(id) ? setSharedCalendarColor({ id, color: c.hex }) : updateCalendar({ id, color: c.name })); setColorMenu(null); }}
                sx={{ width: 28, height: 28, borderRadius: "50%", bgcolor: c.hex, border: "2px solid", borderColor: colorMenu?.calendar.color === c.name ? "text.primary" : "transparent", cursor: "pointer", p: 0 }} />
            </Tooltip>
          ))}
        </Box>
      </Menu>
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("Delete calendar")}
        description={t("The calendar \"{{name}}\" and all its events will be deleted.", { name: confirmDelete?.name })}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => confirmDelete && dispatch(deleteCalendar(confirmDelete.id!))}
        onClose={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={Boolean(confirmDeleteGroup)}
        title={t("Delete group")}
        description={t("The calendar group \"{{name}}\" will be deleted.", { name: confirmDeleteGroup?.name })}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => confirmDeleteGroup?.id && dispatch(deleteCalendarGroup(confirmDeleteGroup.id))}
        onClose={() => setConfirmDeleteGroup(null)}
      />
      {sharing && <ShareCalendarDialog calendar={sharing} onClose={() => setSharing(null)} />}
      <AddSharedCalendarDialog open={addingShared} onClose={() => setAddingShared(false)} />
      {importing && <ImportCalendarDialog onClose={() => setImporting(false)} />}
    </Box>
  );
};

export default CalendarSidebar;
