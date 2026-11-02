// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import {
  Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, FormControlLabel, IconButton, InputBase,
  Link, ListItemIcon, ListItemText, Menu, MenuItem, Switch, TextField, Tooltip, Typography,
} from "@mui/material";
import {
  AccessTime, AttachFile, Check, Close, EventAvailable, EventBusy, HelpOutline, KeyboardArrowDown, LabelOutlined, LocationOnOutlined,
  LockOutlined, NotificationsOutlined, PendingOutlined, PeopleAltOutlined, Repeat, Subject, Videocam,
} from "@mui/icons-material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { Editor } from "@tinymce/tinymce-react";
import { useTheme } from "@mui/material/styles";
import { ChangeEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Attachment, Attendee, Event, FileAttachment, PatternedRecurrence, Recipient, Sensitivity } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createEvent, deleteEvent, DeleteMode, loadEventDetails, refreshEvents, updateEvent } from "../calendarSlice";
import {
  ALL_DAY_REMINDER, alignRecurrence, attendeePatch, deleteModeFor, eventChanges, isWritableCalendar, onlineMeetingProviderOf, reminderLabel, reminderValues,
  safeHttpUrl, shiftEnd, showAsOptions, toExclusiveAllDayEnd, toInclusiveAllDayEnd,
} from "../eventUtils";
import { dateToGraphDate, dayjs, Dayjs, graphEventRange, roundToStep } from "../dates";
import RecipientField from "../../mail/components/RecipientField";
import AttachmentList from "../../mail/components/AttachmentList";
import RecurrenceEditor, { describeRecurrence } from "./RecurrenceEditor";
import SchedulingAssistant from "./SchedulingAssistant";
import { TINYMCE_SCRIPT_SRC } from "../../../constants";
import { purify, tinymceLanguage } from "../../mail/utils-compose";
import { deleteEventAttachment, eventAttachments, getEventAttachmentContent } from "../../../api/calendar";
import { presetColor } from "../../mail/categories";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import DeclineDeleteDialog from "./DeclineDeleteDialog";
import type { CalendarEvent } from "../types";

// All-day end is exclusive, like in Graph
export type EventEditorTarget =
  | { mode: "create"; start: Date; end: Date; allDay?: boolean; calendarId?: string; attendees?: Recipient[] }
  | { mode: "edit"; event: CalendarEvent; scope: "occurrence" | "series" };

type EventEditorProps = {
  target: EventEditorTarget;
  onClose: () => void;
};

function statusIcon(status: string | null | undefined, t: (key: string) => string) {
  switch (status) {
  case "accepted": return <Tooltip title={t("Accepted")}><EventAvailable fontSize="small" color="success" aria-label={t("Accepted")} /></Tooltip>;
  case "tentativelyAccepted": return <Tooltip title={t("Tentative")}><HelpOutline fontSize="small" color="warning" aria-label={t("Tentative")} /></Tooltip>;
  case "declined": return <Tooltip title={t("Declined")}><EventBusy fontSize="small" color="error" aria-label={t("Declined")} /></Tooltip>;
  default: return <Tooltip title={t("No response")}><PendingOutlined fontSize="small" color="disabled" aria-label={t("No response")} /></Tooltip>;
  }
}

const EventEditor = ({ target, onClose }: EventEditorProps) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const allCalendars = useTypeSelector(state => state.calendar.calendars);
  const details = useTypeSelector(state => target.mode === "edit" ? state.calendar.details[target.scope === "series" && target.event.seriesMasterId ? target.event.seriesMasterId : target.event.id!] : undefined);
  const categories = useTypeSelector(state => state.mail.categories);
  const me = useTypeSelector(state => state.session.me);
  const prefs = useTypeSelector(state => state.calendar.prefs);
  const editorRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // New events only go to own writable calendars; editing shows the event's calendar
  const calendars = useMemo(() => target.mode === "create" ? allCalendars.filter(isWritableCalendar) : allCalendars, [allCalendars, target.mode]);
  const defaultCalendarId = (target.mode === "create" && target.calendarId && calendars.some(c => c.id === target.calendarId) ? target.calendarId : undefined) ||
    calendars.find(c => c.isDefaultCalendar)?.id || calendars[0]?.id || "";

  const editing = target.mode === "edit";
  const editId = editing ? (target.scope === "series" && target.event.seriesMasterId ? target.event.seriesMasterId : target.event.id!) : undefined;
  const source: Event | undefined = editing ? (details || target.event) : undefined;

  const [subject, setSubject] = useState("");
  const [calendarId, setCalendarId] = useState("");
  const [start, setStart] = useState<Dayjs>(dayjs());
  const [end, setEnd] = useState<Dayjs>(dayjs().add(30, "minute"));
  const [allDay, setAllDay] = useState(false);
  const [location, setLocation] = useState("");
  const [attendees, setAttendees] = useState<Recipient[]>([]);
  const [optional, setOptional] = useState<Recipient[]>([]);
  const [showOptional, setShowOptional] = useState(false);
  const [recurrence, setRecurrence] = useState<PatternedRecurrence | null>(null);
  const [recurrenceOpen, setRecurrenceOpen] = useState(false);
  const [reminder, setReminder] = useState<number>(prefs.defaultReminder);
  const [showAs, setShowAs] = useState<string>("busy");
  const [sensitivity, setSensitivity] = useState<Sensitivity>("normal");
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [responseRequested, setResponseRequested] = useState(true);
  const [hideAttendees, setHideAttendees] = useState(false);
  const [onlineMeeting, setOnlineMeeting] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [catAnchor, setCatAnchor] = useState<HTMLElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [initialised, setInitialised] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Date fields the user is still typing in
  const [incomplete, setIncomplete] = useState({ start: false, end: false });
  // Whether the saved event has attendees, the form may differ
  const [savedAttendees, setSavedAttendees] = useState(false);
  // Event saved with partly failed attachments, a retry PATCHes it
  const [createdId, setCreatedId] = useState<string>();
  // The event as the server has it, only differences are sent
  const baseline = useRef<Event | null>(null);
  // The pattern as chosen and the start it was chosen for, date changes realign from here
  const recurrenceAnchor = useRef<{ recurrence: PatternedRecurrence; start: Dayjs } | null>(null);
  const reminderTouched = useRef(false);
  const showAsTouched = useRef(false);
  const initRef = useRef(false);
  const initialSnapshot = useRef<string | null>(null);
  const titleId = useId();

  // Single occurrences/exceptions cannot carry their own recurrence
  const recurrenceEditable = target.mode === "create" || target.scope === "series" ||
    (target.event.type !== "occurrence" && target.event.type !== "exception");

  const savedId = editId || createdId;
  const allDayReminder = prefs.defaultReminder < 0 ? -1 : ALL_DAY_REMINDER;

  useEffect(() => {
    if (savedId) eventAttachments({ id: savedId }).then(setAttachments).catch(() => undefined);
  }, [savedId]);

  // Init once: from the target when creating, from fresh details when editing
  useEffect(() => {
    if (initRef.current) return;
    if (target.mode === "create") {
      initRef.current = true;
      const s = dayjs(target.start);
      const e = dayjs(target.end);
      if (target.allDay) {
        setStart(s.startOf("day"));
        setEnd(toInclusiveAllDayEnd(s, e));
        setReminder(allDayReminder);
        setShowAs("free");
      } else {
        setStart(s);
        setEnd(e.isAfter(s) ? e : s.add(prefs.defaultDuration, "minute"));
      }
      setAllDay(Boolean(target.allDay));
      setAttendees(target.attendees || []);
      setCalendarId(defaultCalendarId);
      setInitialised(true);
      return;
    }
    if (!editId) return;
    let cancelled = false;
    setLoadFailed(false);
    dispatch(loadEventDetails(editId)).then(result => {
      if (cancelled || initRef.current) return;
      // The list payload has no body, saving it would wipe the description
      if (!loadEventDetails.fulfilled.match(result)) {
        setLoadFailed(true);
        return;
      }
      initRef.current = true;
      applyEvent(result.payload);
    });
    return () => { cancelled = true; };
  }, [target, editId, dispatch, prefs.defaultDuration, defaultCalendarId, loadAttempt]);

  // Default calendar for new events, also when calendars arrive late
  useEffect(() => {
    if (target.mode === "create" && !calendarId && defaultCalendarId) setCalendarId(defaultCalendarId);
  }, [target.mode, calendarId, defaultCalendarId]);

  const applyEvent = (ev: Event) => {
    if (target.mode !== "edit") return;
    const range = graphEventRange(ev);
    const s = dayjs(range.start);
    const e = dayjs(range.end);
    setSubject(ev.subject || "");
    setCalendarId(target.event.calendarId);
    setStart(s);
    setEnd(ev.isAllDay ? toInclusiveAllDayEnd(s, e) : e);
    setAllDay(Boolean(ev.isAllDay));
    setLocation(ev.location?.displayName || "");
    recurrenceAnchor.current = ev.recurrence ? { recurrence: ev.recurrence, start: s } : null;
    setSavedAttendees((ev.attendees?.length || 0) > 0);
    const required = (ev.attendees || []).filter(a => a.type !== "optional").map(a => ({ emailAddress: a.emailAddress }));
    const opt = (ev.attendees || []).filter(a => a.type === "optional").map(a => ({ emailAddress: a.emailAddress }));
    setAttendees(required);
    setOptional(opt);
    setShowOptional(opt.length > 0);
    setRecurrence(ev.recurrence || null);
    setReminder(ev.isReminderOn ? (ev.reminderMinutesBeforeStart ?? 15) : -1);
    setShowAs(ev.showAs || "busy");
    setSensitivity(ev.sensitivity || "normal");
    setSelectedCategories(ev.categories || []);
    setResponseRequested(ev.responseRequested !== false);
    setHideAttendees(Boolean(ev.hideAttendees));
    setOnlineMeeting(Boolean(ev.isOnlineMeeting));
    setInitialised(true);
  };

  const isOrganizer = !editing || source?.isOrganizer !== false;
  const hasAttendees = attendees.length + optional.length > 0;
  const deleteMode: DeleteMode = deleteModeFor(source || {}, savedAttendees);
  const cancelsMeeting = deleteMode === "cancel";

  const provider = onlineMeetingProviderOf(allCalendars.find(c => c.id === calendarId));
  const wasOnline = Boolean(source?.isOnlineMeeting);
  const online = onlineMeeting && (wasOnline || Boolean(provider));
  // Graph ignores turning an online meeting off again
  const onlineLocked = wasOnline || Boolean(createdId && online);
  const joinUrl = safeHttpUrl(source?.onlineMeeting?.joinUrl || source?.onlineMeetingUrl);

  const endInvalid = allDay ? end.isBefore(start, "day") : !end.isAfter(start);

  const handleStart = (value: Dayjs | null) => {
    if (!value?.isValid()) {
      setIncomplete(i => ({ ...i, start: true }));
      return;
    }
    setIncomplete({ start: false, end: false });
    setStart(value);
    setEnd(shiftEnd(start, end, value, allDay));
    const anchor = recurrenceAnchor.current;
    if (anchor) setRecurrence(alignRecurrence(anchor.recurrence, value, anchor.start));
  };

  const handleAllDay = (checked: boolean) => {
    setAllDay(checked);
    setIncomplete({ start: false, end: false });
    if (checked) {
      setStart(start.startOf("day"));
      setEnd(toInclusiveAllDayEnd(start, end));
    } else {
      const s = roundToStep(start.hour(dayjs().hour()));
      setStart(s);
      setEnd(s.add(prefs.defaultDuration, "minute"));
    }
    // New events follow Outlook's all-day defaults until the user picks something
    if (savedId) return;
    if (!reminderTouched.current) setReminder(checked ? allDayReminder : prefs.defaultReminder);
    if (!showAsTouched.current) setShowAs(checked ? "free" : "busy");
  };

  // Kept as typed: correcting it here would undo every partial keyboard entry
  const handleEnd = (value: Dayjs | null) => {
    const valid = Boolean(value?.isValid());
    setIncomplete(i => ({ ...i, end: !valid }));
    if (value && valid) setEnd(value);
  };

  const handleRecurrence = (value: PatternedRecurrence | null) => {
    recurrenceAnchor.current = value ? { recurrence: value, start } : null;
    setRecurrence(value);
  };

  // Everything but the body, which only the editor knows to be changed
  const buildEvent = (): Event => {
    const all: Attendee[] = [
      ...attendees.map(a => ({ emailAddress: a.emailAddress, type: "required" as const })),
      ...optional.map(a => ({ emailAddress: a.emailAddress, type: "optional" as const })),
    ];
    const s = allDay ? start.startOf("day") : start;
    const e = allDay ? toExclusiveAllDayEnd(end) : end;
    return {
      subject,
      start: dateToGraphDate(s, allDay),
      end: dateToGraphDate(e, allDay),
      isAllDay: allDay,
      // null clears a value on PATCH, undefined would be dropped
      location: location ? { displayName: location } : (savedId ? null : undefined),
      attendees: all,
      recurrence: recurrence || (savedId ? null : undefined),
      isReminderOn: reminder >= 0,
      reminderMinutesBeforeStart: reminder >= 0 ? reminder : 0,
      showAs: showAs as Event["showAs"],
      sensitivity,
      categories: selectedCategories,
      responseRequested,
      hideAttendees,
      isOnlineMeeting: online || undefined,
      onlineMeetingProvider: online && !wasOnline ? provider : undefined,
    };
  };

  const handleSave = async () => {
    const current = buildEvent();
    const body = editorRef.current ? { contentType: "html" as const, content: purify(editorRef.current.getContent()) } : undefined;
    let changes: Event = {};
    if (savedId) {
      changes = eventChanges(baseline.current || {}, current);
      if (!recurrenceEditable) delete changes.recurrence;
      // Attendees may only change their own properties
      if (!isOrganizer) changes = attendeePatch(changes);
      else if (body && editorRef.current.isDirty?.()) changes.body = body;
      if (!Object.keys(changes).length && !files.length) {
        onClose();
        return;
      }
    }
    setBusy(true);
    const result = savedId ?
      await dispatch(updateEvent({ event: { ...changes, id: savedId }, files })) :
      await dispatch(createEvent({ event: { ...current, body }, calendarId: calendarId || undefined, files }));
    setBusy(false);
    if (!createEvent.fulfilled.match(result) && !updateEvent.fulfilled.match(result)) return;
    // Occurrences of a series are only expanded by the server
    const seriesChanged = savedId ? "recurrence" in changes || (target.mode === "edit" && target.scope === "series" && Object.keys(changes).length > 0) : Boolean(current.recurrence);
    if (isOrganizer && seriesChanged) dispatch(refreshEvents());
    const { event: saved, failed, attendeesPending } = result.payload;
    if (!failed.length && !attendeesPending) {
      onClose();
      return;
    }
    // Keep the dialog open with just the failed files, the event is saved
    if (!savedId && saved.id) setCreatedId(saved.id);
    else if (savedId) eventAttachments({ id: savedId }).then(setAttachments).catch(() => undefined);
    // Attendees that were held back go out with the retry
    const sentAttendees = attendeesPending ? (savedId ? baseline.current?.attendees : []) : current.attendees;
    baseline.current = { ...current, attendees: sentAttendees };
    if (isOrganizer) setSavedAttendees((sentAttendees?.length || 0) > 0);
    editorRef.current?.setDirty?.(false);
    setFiles(files.filter((_f, i) => failed.some(f => f.index === i)));
  };

  const handleDelete = async (mode: DeleteMode = deleteMode, comment?: string) => {
    if (!savedId) return;
    setBusy(true);
    const result = await dispatch(deleteEvent({ id: savedId, mode, comment: comment || undefined }));
    setBusy(false);
    if (deleteEvent.fulfilled.match(result)) onClose();
  };

  const handleFiles = (e: ChangeEvent<HTMLInputElement>) => {
    setFiles([...files, ...Array.from(e.target.files || [])]);
    e.target.value = "";
  };

  const removeAttachment = async (attachment: Attachment) => {
    if (!savedId) return;
    await deleteEventAttachment(savedId, attachment.id!);
    setAttachments(attachments.filter(a => a.id !== attachment.id));
  };

  const fetchContent = async (attachment: Attachment) => {
    return (attachment as FileAttachment).contentBytes ? attachment as FileAttachment : getEventAttachmentContent(savedId!, attachment.id!);
  };

  const pendingAttachments: Attachment[] = useMemo(() => files.map((f, i) => ({ id: `pending-${i}`, name: f.name, size: f.size, contentType: f.type })), [files]);

  const title = editing ? (target.scope === "series" ? t("Edit series") : t("Edit event")) : t("New event");

  const formSnapshot = JSON.stringify([subject, start.valueOf(), end.valueOf(), allDay, location, attendees, optional, recurrence, reminder,
    showAs, sensitivity, selectedCategories, responseRequested, hideAttendees, onlineMeeting]);
  const snapshot = `${formSnapshot}|${files.length}`;
  useEffect(() => {
    if (!initialised || initialSnapshot.current !== null) return;
    initialSnapshot.current = snapshot;
    baseline.current = buildEvent();
  }, [initialised, snapshot]);

  // Confirm before discarding unsaved changes
  const requestClose = () => {
    const dirty = initialised && (snapshot !== initialSnapshot.current || Boolean(editorRef.current?.isDirty?.()));
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  return (
    <Dialog open onClose={requestClose} aria-labelledby={titleId} maxWidth="md" fullWidth PaperProps={{ sx: { height: "min(860px, 95vh)" } }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Typography id={titleId} component="h2" variant="subtitle1" sx={{ fontWeight: 600, mr: 1 }}>{title}</Typography>
        <Button variant="contained" startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <Check />} onClick={handleSave} disabled={busy || !initialised || (isOrganizer && (!subject.trim() || endInvalid || incomplete.start || incomplete.end))}>
          {isOrganizer && hasAttendees ? t("Send") : t("Save")}
        </Button>
        {savedId && (
          <Button color="error" startIcon={<EventBusy />} onClick={() => setConfirmDelete(true)} disabled={busy}>
            {cancelsMeeting ? t("Cancel meeting") : t("Delete")}
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Button size="small" color="inherit" startIcon={<LabelOutlined />} endIcon={<KeyboardArrowDown />} onClick={e => setCatAnchor(e.currentTarget)}>{t("Categorize")}</Button>
        <Menu anchorEl={catAnchor} open={Boolean(catAnchor)} onClose={() => setCatAnchor(null)}>
          {categories.length === 0 && <MenuItem disabled>{t("No categories yet")}</MenuItem>}
          {categories.map(c => (
            <MenuItem key={c.id} onClick={() => setSelectedCategories(selectedCategories.includes(c.displayName!) ? selectedCategories.filter(x => x !== c.displayName) : [...selectedCategories, c.displayName!])}>
              <ListItemIcon><Box sx={{ width: 12, height: 12, borderRadius: "50%", bgcolor: presetColor(c.color) }} /></ListItemIcon>
              <ListItemText>{c.displayName}</ListItemText>
              {selectedCategories.includes(c.displayName!) && <Check fontSize="small" />}
            </MenuItem>
          ))}
        </Menu>
        <Tooltip title={sensitivity === "private" ? t("Private") : t("Mark as private")}>
          <IconButton color={sensitivity === "private" ? "primary" : "default"} onClick={() => setSensitivity(sensitivity === "private" ? "normal" : "private")} aria-pressed={sensitivity === "private"} aria-label={t("Private")}>
            <LockOutlined />
          </IconButton>
        </Tooltip>
        <IconButton onClick={requestClose} aria-label={t("Close")}><Close /></IconButton>
      </Box>

      <DialogContent sx={{ p: 0, display: "flex", flexDirection: "column" }}>
        {loadFailed ? (
          <Box sx={{ p: 4, textAlign: "center" }}>
            <Typography color="error" role="alert" gutterBottom>{t("The event could not be loaded.")}</Typography>
            <Button variant="outlined" onClick={() => setLoadAttempt(loadAttempt + 1)}>{t("Retry")}</Button>
          </Box>
        ) : !initialised ? <Box sx={{ p: 4, textAlign: "center" }}><CircularProgress /></Box> : (
          <Box sx={{ display: "flex", flexDirection: "column", flex: 1 }}>
            <Box sx={{ px: 3, pt: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <TextField
                  select
                  size="small"
                  value={calendarId}
                  onChange={e => setCalendarId(e.target.value)}
                  disabled={Boolean(savedId)}
                  sx={{ minWidth: 180 }}
                  inputProps={{ "aria-label": t("Calendar") }}
                >
                  {calendars.map(c => <MenuItem key={c.id} value={c.id!}>{c.name}</MenuItem>)}
                </TextField>
                {selectedCategories.map(c => (
                  <Chip key={c} size="small" label={c} onDelete={() => setSelectedCategories(selectedCategories.filter(x => x !== c))} icon={<Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: presetColor(categories.find(x => x.displayName === c)?.color), ml: 1 }} />} />
                ))}
              </Box>
              <InputBase
                fullWidth
                autoFocus={!editing}
                placeholder={t("Add a title")}
                value={subject}
                onChange={e => setSubject(e.target.value)}
                disabled={!isOrganizer}
                sx={{ fontSize: 22, fontWeight: 600, my: 1.5, borderBottom: 1, borderColor: "divider", pb: 0.5 }}
                inputProps={{ "aria-label": t("Title") }}
              />
            </Box>

            <Box sx={{ px: 3, display: "flex", flexDirection: "column", gap: 1.5 }}>
              <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2 }}>
                <PeopleAltOutlined sx={{ color: "text.secondary", mt: 1 }} />
                <Box sx={{ flex: 1 }}>
                  <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
                    <RecipientField label={t("Invite")} value={attendees} onChange={setAttendees} endAdornment={
                      !showOptional ? <Button size="small" onClick={() => setShowOptional(true)} sx={{ whiteSpace: "nowrap" }}>{t("Optional")}</Button> : undefined
                    } />
                  </Box>
                  {showOptional && (
                    <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
                      <RecipientField label={t("Optional")} value={optional} onChange={setOptional} />
                    </Box>
                  )}
                  {hasAttendees && (
                    <Button size="small" onClick={() => setShowAssistant(!showAssistant)} sx={{ mt: 0.5 }}>
                      {showAssistant ? t("Hide availability") : t("Show availability")}
                    </Button>
                  )}
                  {showAssistant && hasAttendees && <SchedulingAssistant attendees={[...attendees, ...optional]} ownAddress={me.mail || undefined} start={start} end={allDay ? toExclusiveAllDayEnd(end) : end} />}
                </Box>
              </Box>

              <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
                  <AccessTime sx={{ color: "text.secondary" }} />
                  <DatePicker value={start} onChange={handleStart} disabled={!isOrganizer} slotProps={{ textField: { size: "small", sx: { width: 160 } } }} />
                  {!allDay && <TimePicker value={start} onChange={handleStart} disabled={!isOrganizer} minutesStep={5} slotProps={{ textField: { size: "small", sx: { width: 130 } } }} />}
                  <Typography color="text.secondary">–</Typography>
                  <DatePicker value={end} onChange={handleEnd} minDate={start} disabled={!isOrganizer} slotProps={{ textField: { size: "small", sx: { width: 160 }, ...(endInvalid ? { error: true } : {}) } }} />
                  {!allDay && <TimePicker value={end} onChange={handleEnd} disabled={!isOrganizer} minutesStep={5} slotProps={{ textField: { size: "small", sx: { width: 130 }, ...(endInvalid ? { error: true } : {}) } }} />}
                  <FormControlLabel control={<Switch size="small" checked={allDay} onChange={e => handleAllDay(e.target.checked)} disabled={!isOrganizer} />} label={t("All day")} />
                  {endInvalid && <Typography variant="caption" color="error" role="alert" sx={{ flexBasis: "100%", pl: 5 }}>{t("The end must be after the start")}</Typography>}
                </Box>
              </LocalizationProvider>

              <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
                <Repeat sx={{ color: "text.secondary" }} />
                <Button variant="outlined" size="small" onClick={() => setRecurrenceOpen(true)} disabled={!isOrganizer || !recurrenceEditable}>
                  {describeRecurrence(recurrence, t)}
                </Button>
                {editing && target.scope === "occurrence" && target.event.type === "occurrence" && (
                  <Typography variant="caption" color="text.secondary">{t("You are editing a single occurrence")}</Typography>
                )}
                <NotificationsOutlined sx={{ color: "text.secondary", ml: 2 }} />
                <TextField select size="small" value={reminder} onChange={e => { reminderTouched.current = true; setReminder(Number(e.target.value)); }} sx={{ width: 170 }} inputProps={{ "aria-label": t("Reminder") }}>
                  {reminderValues(reminder).map(value => <MenuItem key={value} value={value}>{reminderLabel(value, t)}</MenuItem>)}
                </TextField>
                <TextField select size="small" value={showAs} onChange={e => { showAsTouched.current = true; setShowAs(e.target.value); }} sx={{ width: 170 }} inputProps={{ "aria-label": t("Show as") }}>
                  {showAsOptions(showAs).map(o => <MenuItem key={o.value} value={o.value}>{t(o.label)}</MenuItem>)}
                </TextField>
              </Box>

              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <LocationOnOutlined sx={{ color: "text.secondary" }} />
                <TextField fullWidth size="small" placeholder={t("Add a location")} value={location} onChange={e => setLocation(e.target.value)} disabled={!isOrganizer} inputProps={{ "aria-label": t("Location") }} />
                {(wasOnline || provider) && (
                  <Tooltip title={t("Online meeting")}>
                    <FormControlLabel control={<Switch size="small" checked={online} onChange={e => setOnlineMeeting(e.target.checked)} disabled={!isOrganizer || onlineLocked} />} label={<Videocam fontSize="small" sx={{ display: "block" }} />} sx={{ mr: 0 }} />
                  </Tooltip>
                )}
              </Box>

              {joinUrl && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                  <Videocam sx={{ color: "text.secondary" }} />
                  <Link href={joinUrl} target="_blank" rel="noopener noreferrer" variant="body2">{t("Join online meeting")}</Link>
                </Box>
              )}

              {hasAttendees && isOrganizer && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 2, pl: 5 }}>
                  <FormControlLabel control={<Checkbox size="small" checked={responseRequested} onChange={e => setResponseRequested(e.target.checked)} />} label={t("Request responses")} />
                  <FormControlLabel control={<Checkbox size="small" checked={hideAttendees} onChange={e => setHideAttendees(e.target.checked)} />} label={t("Hide attendee list")} />
                </Box>
              )}

              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <AttachFile sx={{ color: "text.secondary" }} />
                <Button size="small" onClick={() => fileInputRef.current?.click()} disabled={!isOrganizer}>{t("Attach file")}</Button>
                <input ref={fileInputRef} type="file" hidden multiple onChange={handleFiles} />
                <Box sx={{ flex: 1 }}>
                  <AttachmentList dense attachments={[...attachments, ...pendingAttachments]} fetchContent={fetchContent}
                    onRemove={isOrganizer ? (a => a.id?.startsWith("pending-") ? setFiles(files.filter((_f, i) => `pending-${i}` !== a.id)) : removeAttachment(a)) : undefined} />
                </Box>
              </Box>
            </Box>

            <Box sx={{ display: "flex", gap: 2, px: 3, py: 2, flex: 1, minHeight: 240 }}>
              <Subject sx={{ color: "text.secondary", mt: 1 }} />
              <Box sx={{ flex: 1, display: "flex", flexDirection: "column", "& .tox-tinymce": { flex: 1, borderRadius: 1 } }}>
                <Editor
                  tinymceScriptSrc={TINYMCE_SCRIPT_SRC}
                  onInit={(_e, editor) => { editorRef.current = editor; }}
                  initialValue={source?.body?.content || ""}
                  disabled={!isOrganizer}
                  init={{
                    language: tinymceLanguage(i18n.language),
                    menubar: false, statusbar: false, branding: false, promotion: false,
                    skin: theme.palette.mode === "dark" ? "oxide-dark" : "oxide",
                    content_css: theme.palette.mode === "dark" ? "dark" : "default",
                    plugins: "lists link autolink autoresize",
                    toolbar: "bold italic underline | bullist numlist | link | removeformat",
                    min_height: 200,
                    autoresize_bottom_margin: 8,
                    placeholder: t("Add a description"),
                    content_style: 'body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; }',
                  }}
                />
              </Box>
              {editing && (source?.attendees?.length || 0) > 0 && (
                <Box sx={{ width: 240, borderLeft: 1, borderColor: "divider", pl: 2 }}>
                  <Typography variant="subtitle2" gutterBottom>{t("Tracking")}</Typography>
                  <Typography variant="caption" color="text.secondary">{t("Organizer")}</Typography>
                  <Typography variant="body2" noWrap sx={{ mb: 1 }}>{source?.organizer?.emailAddress?.name || source?.organizer?.emailAddress?.address}</Typography>
                  <Typography variant="caption" color="text.secondary">{t("Attendees")}</Typography>
                  {source?.attendees?.map((a, i) => (
                    <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.25 }}>
                      {statusIcon(a.status?.response, t)}
                      <Typography variant="body2" noWrap title={a.emailAddress?.address || ""}>{a.emailAddress?.name || a.emailAddress?.address}</Typography>
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ display: "none" }} />
      <RecurrenceEditor open={recurrenceOpen} start={start} value={recurrence} onChange={handleRecurrence} onClose={() => setRecurrenceOpen(false)} />
      <ConfirmDialog
        open={confirmDiscard}
        title={t("Discard changes?")}
        description={t("Your changes to this event have not been saved.")}
        confirmLabel={t("Discard")}
        destructive
        onConfirm={onClose}
        onClose={() => setConfirmDiscard(false)}
      />
      <DeclineDeleteDialog
        open={confirmDelete && deleteMode === "decline"}
        series={editing && target.scope === "series"}
        onDecline={comment => handleDelete("decline", comment)}
        onDeleteSilently={() => handleDelete("delete")}
        onClose={() => setConfirmDelete(false)}
      />
      <ConfirmDialog
        open={confirmDelete && deleteMode !== "decline"}
        title={cancelsMeeting ? t("Cancel meeting") : t("Delete event")}
        description={cancelsMeeting ? t("A cancellation will be sent to all attendees.") : (editing && target.scope === "series" ? t("All occurrences of this series will be deleted.") : t("This event will be deleted."))}
        confirmLabel={cancelsMeeting ? t("Cancel meeting") : t("Delete")}
        destructive
        onConfirm={() => handleDelete()}
        onClose={() => setConfirmDelete(false)}
      />
    </Dialog>
  );
};

export default EventEditor;
