// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import {
  Autocomplete, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, FormControlLabel, IconButton, InputBase,
  Link, ListItemIcon, ListItemText, Menu, MenuItem, Switch, TextField, Tooltip, Typography, useMediaQuery,
} from "@mui/material";
import {
  AccessTime, AttachFile, Check, Close, EventAvailable, EventBusy, Forward, HelpOutline, KeyboardArrowDown, LabelOutlined, LocationOnOutlined,
  LockOutlined, NotificationsOutlined, PendingOutlined, PeopleAltOutlined, Public, Repeat, Subject, Videocam,
} from "@mui/icons-material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { Editor } from "@tinymce/tinymce-react";
import { useTheme } from "@mui/material/styles";
import { ChangeEvent, KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Attachment, Attendee, Event, FileAttachment, PatternedRecurrence, Recipient, Sensitivity } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createEvent, deleteEvent, DeleteMode, loadEventDetails, moveToCalendar, refreshEvents, splitSeries, updateEvent } from "../calendarSlice";
import {
  ALL_DAY_REMINDER, alignRecurrence, attendeeList, attendeePatch, deleteModeFor, eventChanges, followingRecurrence, isMovableEvent, isWritableCalendar, occurrenceDate, occurrencesBefore,
  onlineMeetingProviderOf, reminderLabel, reminderValues, restoreTimes, safeHttpUrl, shiftEnd, showAsOptions, toExclusiveAllDayEnd, toInclusiveAllDayEnd,
} from "../eventUtils";
import { browserTimeZone, dateToGraphDate, dayjs, Dayjs, fromZoneWallTime, graphEventRange, ianaTimeZone, roundToStep, timeZoneOptions, toZoneWallTime, utcOffsetLabel } from "../dates";
import RecipientField from "../../mail/components/RecipientField";
import AttachmentList from "../../mail/components/AttachmentList";
import RecurrenceEditor, { describeRecurrence } from "./RecurrenceEditor";
import SchedulingAssistant from "./SchedulingAssistant";
import RsvpBar from "./RsvpBar";
import ForwardEventDialog from "./ForwardEventDialog";
import { TINYMCE_SCRIPT_SRC } from "../../../constants";
import { purify, tinymceLanguage } from "../../mail/utils-compose";
import { deleteEventAttachment, eventAttachments, getEvent, getEventAttachmentContent } from "../../../api/calendar";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import { fileToBase64 } from "../../../utils";
import { presetColor } from "../../mail/categories";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import DeclineDeleteDialog from "./DeclineDeleteDialog";
import CancelMeetingDialog from "./CancelMeetingDialog";
import EventBody from "./EventBody";
import type { CalendarEvent } from "../types";
import { backendOffers } from "../account";
import AddToContactsButton from "../../contacts/components/AddToContacts";

// following: the occurrence and everything after it become a series of their own
export type EditScope = "occurrence" | "series" | "following";

// All-day end is exclusive, like in Graph
export type EventEditorTarget =
  // body is HTML
  | { mode: "create"; start: Date; end: Date; allDay?: boolean; calendarId?: string; attendees?: Recipient[]; subject?: string; body?: string }
  | { mode: "edit"; event: CalendarEvent; scope: EditScope };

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
  const small = useMediaQuery(theme.breakpoints.down("sm"));
  const editing = target.mode === "edit";
  const following = target.mode === "edit" && target.scope === "following" && Boolean(target.event.seriesMasterId);
  // The event the form is filled from: the series master unless a single occurrence is edited
  const loadId = target.mode === "edit" ? (target.scope !== "occurrence" && target.event.seriesMasterId ? target.event.seriesMasterId : target.event.id!) : undefined;
  const allCalendars = useTypeSelector(state => state.calendar.calendars);
  const details = useTypeSelector(state => loadId ? state.calendar.details[loadId] : undefined);
  const categories = useTypeSelector(state => state.mail.categories);
  const me = useTypeSelector(state => state.session.me);
  const prefs = useTypeSelector(state => state.calendar.prefs);
  const editorRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const originalCalendarId = target.mode === "edit" ? target.event.calendarId : undefined;
  // Events only go to own writable calendars; editing also shows the event's calendar
  const calendars = useMemo(() => allCalendars.filter(c => isWritableCalendar(c) || c.id === originalCalendarId), [allCalendars, originalCalendarId]);
  const defaultCalendarId = (target.mode === "create" && target.calendarId && calendars.some(c => c.id === target.calendarId) ? target.calendarId : undefined) ||
    calendars.find(c => c.isDefaultCalendar)?.id || calendars[0]?.id || "";

  // The rest of a series is saved as a new event
  const editId = following ? undefined : loadId;
  const source: Event | undefined = editing ? (details || target.event) : undefined;

  const [subject, setSubject] = useState("");
  const [calendarId, setCalendarId] = useState("");
  // Wall clock times of the event's time zone
  const [start, setStart] = useState<Dayjs>(dayjs());
  const [end, setEnd] = useState<Dayjs>(dayjs().add(30, "minute"));
  const [timeZone, setTimeZone] = useState(browserTimeZone());
  const [showZone, setShowZone] = useState(false);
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
  // Ids of saved attachments that go away with the next save
  const [removed, setRemoved] = useState<string[]>([]);
  const [forwarding, setForwarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [catAnchor, setCatAnchor] = useState<HTMLElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmMove, setConfirmMove] = useState(false);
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
  // Start and end before "All day" was switched on
  const timedRange = useRef<{ start: Dayjs; end: Dayjs } | null>(null);
  const reminderTouched = useRef(false);
  const showAsTouched = useRef(false);
  const initRef = useRef(false);
  const initialSnapshot = useRef<string | null>(null);
  const titleId = useId();

  // Single occurrences/exceptions cannot carry their own recurrence
  const recurrenceEditable = target.mode === "create" || target.scope !== "occurrence" ||
    (target.event.type !== "occurrence" && target.event.type !== "exception");

  const savedId = editId || createdId;
  // The rest of a series starts out with the files of the series
  const attachmentsId = savedId || (following ? loadId : undefined);
  const allDayReminder = prefs.defaultReminder < 0 ? -1 : ALL_DAY_REMINDER;

  useEffect(() => {
    if (attachmentsId) eventAttachments({ id: attachmentsId }).then(setAttachments).catch(() => undefined);
  }, [attachmentsId]);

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
      setSubject(target.subject || "");
      setCalendarId(defaultCalendarId);
      setInitialised(true);
      return;
    }
    if (!loadId) return;
    let cancelled = false;
    setLoadFailed(false);
    dispatch(loadEventDetails(loadId)).then(async result => {
      if (cancelled || initRef.current) return;
      // The list payload has no body, saving it would wipe the description
      if (!loadEventDetails.fulfilled.match(result)) {
        setLoadFailed(true);
        return;
      }
      let before = 0;
      const master = result.payload;
      if (following && master.recurrence?.range?.type === "numbered") {
        let occurrence: Event = target.event;
        // Only the full event knows the day a moved occurrence belongs to
        if (occurrence.type === "exception") {
          try {
            occurrence = await getEvent(occurrence.id!, browserTimeZone());
          } catch {
            if (!cancelled && !initRef.current) setLoadFailed(true);
            return;
          }
          if (cancelled || initRef.current) return;
        }
        // The occurrences that stay with the old series no longer count for the new one
        before = occurrencesBefore(master.recurrence, occurrenceDate(occurrence, master));
      }
      initRef.current = true;
      applyEvent(result.payload, before);
    });
    return () => { cancelled = true; };
  }, [target, loadId, dispatch, prefs.defaultDuration, defaultCalendarId, loadAttempt]);

  // Default calendar for new events, also when calendars arrive late
  useEffect(() => {
    if (target.mode === "create" && !calendarId && defaultCalendarId) setCalendarId(defaultCalendarId);
  }, [target.mode, calendarId, defaultCalendarId]);

  const applyEvent = (ev: Event, before = 0) => {
    if (target.mode !== "edit") return;
    // The occurrence gives the dates of the new series, the old series everything else
    const dated = following ? target.event : ev;
    const range = graphEventRange(dated);
    // All-day events are floating dates, their zone does not matter
    const zone = (!dated.isAllDay && ianaTimeZone(ev.originalStartTimeZone)) || browserTimeZone();
    const s = dated.isAllDay ? dayjs(range.start) : toZoneWallTime(range.start, zone);
    const e = dated.isAllDay ? dayjs(range.end) : toZoneWallTime(range.end, zone);
    const repeats = ev.recurrence && following ? followingRecurrence(ev.recurrence, s, before) : ev.recurrence || null;
    setSubject(ev.subject || "");
    setCalendarId(target.event.calendarId);
    setStart(s);
    setEnd(dated.isAllDay ? toInclusiveAllDayEnd(s, e) : e);
    setAllDay(Boolean(dated.isAllDay));
    setTimeZone(zone);
    setLocation(ev.location?.displayName || "");
    recurrenceAnchor.current = repeats ? { recurrence: repeats, start: s } : null;
    setSavedAttendees((ev.attendees?.length || 0) > 0);
    // Rooms and equipment sit with the required people
    const required = (ev.attendees || []).filter(a => a.type !== "optional").map(a => ({ emailAddress: a.emailAddress }));
    const opt = (ev.attendees || []).filter(a => a.type === "optional").map(a => ({ emailAddress: a.emailAddress }));
    setAttendees(required);
    setOptional(opt);
    setShowOptional(opt.length > 0);
    setRecurrence(repeats);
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
  // Not sent where it would be dropped: every attendee sees the list there
  const canHideAttendees = backendOffers("hideAttendees");
  // One occurrence shows the files of its series where it cannot have its own
  const filesEditable = isOrganizer && (recurrenceEditable || backendOffers("occurrenceAttachments"));
  const deleteMode: DeleteMode = deleteModeFor(source || {}, savedAttendees);
  const cancelsMeeting = deleteMode === "cancel";
  // Graph has no move, so only events that survive being created anew may change their calendar
  const movable = target.mode === "edit" && target.scope === "occurrence" && Boolean(editId) && !target.event.readOnly &&
    isMovableEvent(source || {}, savedAttendees || hasAttendees) && !recurrence;
  const moving = movable && calendarId !== originalCalendarId;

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
      timedRange.current = { start, end };
      setStart(start.startOf("day"));
      setEnd(toInclusiveAllDayEnd(start, end));
    } else if (timedRange.current) {
      const restored = restoreTimes(start, end, timedRange.current);
      setStart(restored.start);
      setEnd(restored.end);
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
    const all: Attendee[] = attendeeList(attendees, optional, source?.attendees || []);
    const s = allDay ? start.startOf("day") : start;
    const e = allDay ? toExclusiveAllDayEnd(end) : end;
    return {
      subject,
      start: dateToGraphDate(s, allDay, timeZone),
      end: dateToGraphDate(e, allDay, timeZone),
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
      hideAttendees: canHideAttendees ? hideAttendees : undefined,
      isOnlineMeeting: online || undefined,
      onlineMeetingProvider: online && (!wasOnline || (following && !savedId)) ? provider : undefined,
    };
  };

  const handleSave = async (moveConfirmed = false) => {
    if (!canSave) return;
    if (moving && !moveConfirmed) {
      setConfirmMove(true);
      return;
    }
    const current = buildEvent();
    const body = editorRef.current ? { contentType: "html" as const, content: purify(editorRef.current.getContent()) } : undefined;
    if (moving && savedId) {
      setBusy(true);
      const copy = { ...current, body: body || source?.body, importance: source?.importance };
      const result = await dispatch(moveToCalendar({ id: savedId, calendarId, event: copy, files, skipAttachments: removed }));
      setBusy(false);
      if (moveToCalendar.fulfilled.match(result)) onClose();
      return;
    }
    let changes: Event = {};
    if (savedId) {
      changes = eventChanges(baseline.current || {}, current);
      if (!recurrenceEditable) delete changes.recurrence;
      // Attendees may only change their own properties
      if (!isOrganizer) changes = attendeePatch(changes);
      else if (body && editorRef.current.isDirty?.()) changes.body = body;
      if (!Object.keys(changes).length && !files.length && !removed.length) {
        onClose();
        return;
      }
    }
    setBusy(true);
    if (savedId && removed.length && !(await removeAttachments(savedId))) {
      setBusy(false);
      return;
    }
    const created = { event: { ...current, body }, calendarId: calendarId || undefined, files };
    const result = savedId ? await dispatch(updateEvent({ event: { ...changes, id: savedId }, files })) :
      target.mode === "edit" && following ? await dispatch(splitSeries({ ...created, occurrenceId: target.event.id!, masterId: target.event.seriesMasterId!, skipAttachments: removed })) :
        await dispatch(createEvent(created));
    setBusy(false);
    if (!createEvent.fulfilled.match(result) && !updateEvent.fulfilled.match(result) && !splitSeries.fulfilled.match(result)) return;
    // Occurrences of a series are only expanded by the server; a split series reloads by itself
    const seriesChanged = savedId ? "recurrence" in changes || (target.mode === "edit" && target.scope === "series" && Object.keys(changes).length > 0) : !following && Boolean(current.recurrence);
    if (isOrganizer && seriesChanged) dispatch(refreshEvents());
    const { event: saved, failed, attendeesPending } = result.payload;
    if (!failed.length && !attendeesPending) {
      onClose();
      return;
    }
    // Keep the dialog open with just the failed files, the event is saved
    if (!savedId && saved.id) setCreatedId(saved.id);
    if (savedId || following) {
      // A split series has its own copies of the files, without the removed ones
      setRemoved([]);
      eventAttachments({ id: savedId || saved.id! }).then(setAttachments).catch(() => undefined);
    }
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

  // Saved files are only deleted with the save; the ones that fail come back into the list
  const removeAttachments = async (id: string): Promise<boolean> => {
    const failed: string[] = [];
    for (const attachmentId of removed) {
      try {
        await deleteEventAttachment(id, attachmentId);
      } catch {
        failed.push(attachmentId);
      }
    }
    setAttachments(attachments.filter(a => failed.includes(a.id!) || !removed.includes(a.id!)));
    setRemoved([]);
    if (!failed.length) return true;
    const names = attachments.filter(a => failed.includes(a.id!)).map(a => a.name).join(", ");
    dispatch(pushAlertStack({ message: "These attachments could not be removed: {{files}}", params: { files: names }, severity: "error" }));
    return false;
  };
  // t("These attachments could not be removed: {{files}}")

  const pendingAttachments: Attachment[] = useMemo(() => files.map((f, i) => ({ id: `pending-${i}`, name: f.name, size: f.size, contentType: f.type })), [files]);
  const shownAttachments = [...attachments.filter(a => !removed.includes(a.id!)), ...pendingAttachments];

  const removeAttachment = (attachment: Attachment) => {
    if (attachment.id?.startsWith("pending-")) setFiles(files.filter((_f, i) => `pending-${i}` !== attachment.id));
    else setRemoved([...removed, attachment.id!]);
  };

  const fetchContent = async (attachment: Attachment): Promise<FileAttachment> => {
    // Files that are not uploaded yet are read from disk
    const pending = pendingAttachments.findIndex(a => a.id === attachment.id);
    if (pending !== -1) return { ...attachment, contentBytes: (await fileToBase64(files[pending])).split("base64,")[1] };
    return (attachment as FileAttachment).contentBytes ? attachment as FileAttachment : getEventAttachmentContent(attachmentsId!, attachment.id!);
  };

  // What the wall clock times of the form are as moments
  const startMoment = allDay ? start : fromZoneWallTime(start, timeZone);
  const endMoment = allDay ? toExclusiveAllDayEnd(end) : fromZoneWallTime(end, timeZone);
  // Another name for the zone of the browser is not worth showing
  const foreignZone = timeZone !== browserTimeZone() && utcOffsetLabel(timeZone, startMoment) !== utcOffsetLabel(browserTimeZone(), startMoment);
  const zoneShown = !allDay && (showZone || foreignZone);
  const zones = useMemo(() => zoneShown ? timeZoneOptions(timeZone) : [timeZone], [zoneShown, timeZone]);

  const title = !editing ? t("New event") : following ? t("Edit this and all following events") : target.scope === "series" ? t("Edit series") : t("Edit event");
  const canRespond = editing && !isOrganizer && initialised && !source?.isCancelled;
  const canForward = Boolean(editId) && initialised && !source?.isCancelled;

  const formSnapshot = JSON.stringify([subject, start.valueOf(), end.valueOf(), allDay, timeZone, removed.length, location, attendees, optional, recurrence, reminder,
    showAs, sensitivity, selectedCategories, responseRequested, hideAttendees, onlineMeeting, moving]);
  const snapshot = `${formSnapshot}|${files.length}`;
  useEffect(() => {
    if (!initialised || initialSnapshot.current !== null) return;
    initialSnapshot.current = snapshot;
    baseline.current = buildEvent();
  }, [initialised, snapshot]);

  const isDirty = () => initialised && (snapshot !== initialSnapshot.current || Boolean(editorRef.current?.isDirty?.()));

  // Confirm before discarding unsaved changes
  const requestClose = () => {
    if (isDirty()) setConfirmDiscard(true);
    else onClose();
  };

  const canSave = !busy && initialised && !(isOrganizer && (!subject.trim() || endInvalid || incomplete.start || incomplete.end));

  // The listeners below are bound once, they reach the current form through this
  const live = useRef({ isDirty, handleSave });
  live.current = { isDirty, handleSave };

  // A reload or closed tab would drop the event without a word
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!live.current.isDirty()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // Ctrl+Enter and Ctrl+S save, like Outlook; keys of the dialogs on top of the editor are not meant
  const handleShortcut = (e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "preventDefault">) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.key !== "Enter" && e.key.toLowerCase() !== "s")) return;
    e.preventDefault();
    live.current.handleSave();
  };

  return (
    <Dialog open onClose={requestClose} onKeyDown={e => e.currentTarget.contains(e.target as Node) && handleShortcut(e)} aria-labelledby={titleId} maxWidth="md" fullWidth fullScreen={small} PaperProps={{ sx: small ? undefined : { height: "min(860px, 95vh)" } }}>
      <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: { xs: 0.5, sm: 1 }, px: { xs: 1, sm: 2 }, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Typography id={titleId} component="h2" variant="subtitle1" noWrap sx={{ fontWeight: 600, mr: 1, minWidth: 0, flexBasis: { xs: "100%", sm: "auto" } }}>{title}</Typography>
        <Button variant="contained" startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <Check />} onClick={() => handleSave()} disabled={!canSave}>
          {isOrganizer && hasAttendees ? t("Send") : t("Save")}
        </Button>
        {savedId && !small && (
          <Button color="error" startIcon={<EventBusy />} onClick={() => setConfirmDelete(true)} disabled={busy}>
            {cancelsMeeting ? t("Cancel meeting") : t("Delete")}
          </Button>
        )}
        {savedId && small && (
          <Tooltip title={cancelsMeeting ? t("Cancel meeting") : t("Delete")}>
            <span>
              <IconButton color="error" onClick={() => setConfirmDelete(true)} disabled={busy} aria-label={cancelsMeeting ? t("Cancel meeting") : t("Delete")}><EventBusy /></IconButton>
            </span>
          </Tooltip>
        )}
        <Box sx={{ flex: 1 }} />
        {canForward && (
          <Tooltip title={t("Forward")}>
            <IconButton onClick={() => setForwarding(true)} aria-label={t("Forward")}><Forward /></IconButton>
          </Tooltip>
        )}
        {small ? (
          <Tooltip title={t("Categorize")}>
            <IconButton onClick={e => setCatAnchor(e.currentTarget)} aria-label={t("Categorize")} aria-haspopup="menu"><LabelOutlined /></IconButton>
          </Tooltip>
        ) : (
          <Button size="small" color="inherit" startIcon={<LabelOutlined />} endIcon={<KeyboardArrowDown />} onClick={e => setCatAnchor(e.currentTarget)}>{t("Categorize")}</Button>
        )}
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
      {canRespond && source && (
        <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
          <RsvpBar event={source} onDeclined={onClose} />
        </Box>
      )}

      <DialogContent sx={{ p: 0, display: "flex", flexDirection: "column" }}>
        {loadFailed ? (
          <Box sx={{ p: 4, textAlign: "center" }}>
            <Typography color="error" role="alert" gutterBottom>{t("The event could not be loaded.")}</Typography>
            <Button variant="outlined" onClick={() => setLoadAttempt(loadAttempt + 1)}>{t("Retry")}</Button>
          </Box>
        ) : !initialised ? <Box sx={{ p: 4, textAlign: "center" }}><CircularProgress /></Box> : (
          <Box sx={{ display: "flex", flexDirection: "column", flex: 1 }}>
            <Box sx={{ px: { xs: 2, sm: 3 }, pt: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
                <TextField
                  select
                  size="small"
                  value={editing && !movable ? originalCalendarId : calendarId}
                  onChange={e => setCalendarId(e.target.value)}
                  disabled={busy || (!movable && (editing || Boolean(savedId)))}
                  sx={{ minWidth: 180, mr: 1 }}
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

            <Box sx={{ px: { xs: 2, sm: 3 }, display: "flex", flexDirection: "column", gap: 1.5 }}>
              <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2 }}>
                <PeopleAltOutlined sx={{ color: "text.secondary", mt: 1 }} />
                <Box sx={{ flex: 1 }}>
                  {isOrganizer ? (
                    <>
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
                    </>
                  ) : (
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, py: 0.5 }}>
                      {attendees.map((a, i) => <Chip key={`r${i}`} size="small" label={a.emailAddress?.name || a.emailAddress?.address} title={a.emailAddress?.address || ""} />)}
                      {optional.map((a, i) => <Chip key={`o${i}`} size="small" variant="outlined" label={`${a.emailAddress?.name || a.emailAddress?.address} (${t("Optional")})`} title={a.emailAddress?.address || ""} />)}
                    </Box>
                  )}
                  {hasAttendees && (
                    <Button size="small" onClick={() => setShowAssistant(!showAssistant)} sx={{ mt: 0.5 }}>
                      {showAssistant ? t("Hide availability") : t("Show availability")}
                    </Button>
                  )}
                  {showAssistant && hasAttendees && (
                    <SchedulingAssistant
                      attendees={[...attendees, ...optional]}
                      ownAddress={me.mail || me.userPrincipalName || undefined}
                      start={startMoment}
                      end={endMoment}
                      onSelect={isOrganizer && !allDay ? value => handleStart(toZoneWallTime(value, timeZone)) : undefined}
                    />
                  )}
                </Box>
              </Box>

              <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
                  <AccessTime sx={{ color: "text.secondary" }} />
                  <DatePicker value={start} onChange={handleStart} disabled={!isOrganizer} slotProps={{ textField: { size: "small", sx: { width: 160 }, inputProps: { "aria-label": t("Start date") } } }} />
                  {!allDay && <TimePicker value={start} onChange={handleStart} disabled={!isOrganizer} minutesStep={5} slotProps={{ textField: { size: "small", sx: { width: 130 }, inputProps: { "aria-label": t("Start time") } } }} />}
                  <Typography color="text.secondary">–</Typography>
                  <DatePicker value={end} onChange={handleEnd} minDate={start} disabled={!isOrganizer} slotProps={{ textField: { size: "small", sx: { width: 160 }, inputProps: { "aria-label": t("End date") }, ...(endInvalid ? { error: true } : {}) } }} />
                  {!allDay && <TimePicker value={end} onChange={handleEnd} disabled={!isOrganizer} minutesStep={5} slotProps={{ textField: { size: "small", sx: { width: 130 }, inputProps: { "aria-label": t("End time") }, ...(endInvalid ? { error: true } : {}) } }} />}
                  <FormControlLabel control={<Switch size="small" checked={allDay} onChange={e => handleAllDay(e.target.checked)} disabled={!isOrganizer} />} label={t("All day")} sx={{ mr: 0 }} />
                  {!allDay && !foreignZone && (
                    <Tooltip title={t("Time zone")}>
                      <IconButton size="small" color={showZone ? "primary" : "default"} onClick={() => setShowZone(!showZone)} aria-pressed={showZone} aria-label={t("Time zone")}><Public fontSize="small" /></IconButton>
                    </Tooltip>
                  )}
                  {zoneShown && (
                    <Box sx={{ flexBasis: "100%", pl: 5, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1.5 }}>
                      <Autocomplete
                        size="small"
                        disableClearable
                        options={zones}
                        value={timeZone}
                        onChange={(_e, value) => setTimeZone(value)}
                        getOptionLabel={zone => zone.replace(/_/g, " ")}
                        disabled={!isOrganizer}
                        sx={{ width: 280, maxWidth: "100%" }}
                        renderInput={params => <TextField {...params} inputProps={{ ...params.inputProps, "aria-label": t("Time zone") }} />}
                      />
                      <Typography variant="caption" color="text.secondary">
                        {utcOffsetLabel(timeZone, startMoment)}
                        {foreignZone && ` · ${t("{{time}} your time", { time: startMoment.format("ddd LT") })}`}
                      </Typography>
                    </Box>
                  )}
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
                {editing && following && (
                  <Typography variant="caption" color="text.secondary">{t("Your changes apply to this and all following events")}</Typography>
                )}
                {editing && target.scope === "series" && Boolean(target.event.seriesMasterId) && (
                  <Typography variant="caption" color="text.secondary">{t("You are editing the whole series, the dates are those of its first event")}</Typography>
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
                    <FormControlLabel control={<Switch size="small" checked={online} onChange={e => setOnlineMeeting(e.target.checked)} disabled={!isOrganizer || onlineLocked} inputProps={{ "aria-label": t("Online meeting") }} />} label={<Videocam fontSize="small" sx={{ display: "block" }} />} sx={{ mr: 0 }} />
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
                  {canHideAttendees && <FormControlLabel control={<Checkbox size="small" checked={hideAttendees} onChange={e => setHideAttendees(e.target.checked)} />} label={t("Hide attendee list")} />}
                </Box>
              )}

              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <AttachFile sx={{ color: "text.secondary" }} />
                <Button size="small" onClick={() => fileInputRef.current?.click()} disabled={!filesEditable}>{t("Attach file")}</Button>
                <input ref={fileInputRef} type="file" hidden multiple onChange={handleFiles} />
                <Box sx={{ flex: 1 }}>
                  <AttachmentList dense attachments={shownAttachments} fetchContent={fetchContent} onRemove={filesEditable && !busy ? removeAttachment : undefined} />
                </Box>
              </Box>
            </Box>

            <Box sx={{ display: "flex", flexDirection: { xs: "column", sm: "row" }, gap: 2, px: { xs: 2, sm: 3 }, py: 2, flex: 1, minHeight: 240 }}>
              <Box sx={{ display: "flex", gap: 2, flex: 1, minWidth: 0, minHeight: 240 }}>
                <Subject sx={{ color: "text.secondary", mt: 1 }} />
                <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", "& .tox-tinymce": { flex: 1, borderRadius: 1 } }}>
                  {/* Somebody else's invitation never gets into the editor, it would fetch its remote content */}
                  {!isOrganizer ? <EventBody body={source?.body} /> : <Editor licenseKey="gpl"
                    tinymceScriptSrc={TINYMCE_SCRIPT_SRC}
                    onInit={(_e, editor) => { editorRef.current = editor; }}
                    onKeyDown={handleShortcut}
                    initialValue={source?.body?.content || (target.mode === "create" && target.body) || ""}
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
                      content_style: `body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px;${theme.palette.mode === "dark" ? " background: #1b1e22;" : ""} }`,
                    }}
                  />}
                </Box>
              </Box>
              {editing && (source?.attendees?.length || 0) > 0 && (
                <Box sx={{ width: { xs: "auto", sm: 240 }, flexShrink: 0, borderLeft: { xs: 0, sm: 1 }, borderTop: { xs: 1, sm: 0 }, borderColor: "divider", pl: { xs: 0, sm: 2 }, pt: { xs: 1.5, sm: 0 } }}>
                  <Typography variant="subtitle2" gutterBottom>{t("Tracking")}</Typography>
                  <Typography variant="caption" color="text.secondary">{t("Organizer")}</Typography>
                  <Typography variant="body2" noWrap sx={{ mb: 1 }}>{source?.organizer?.emailAddress?.name || source?.organizer?.emailAddress?.address}</Typography>
                  <Typography variant="caption" color="text.secondary">{t("Attendees")}</Typography>
                  {source?.attendees?.map((a, i) => (
                    <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.25 }}>
                      {statusIcon(a.status?.response, t)}
                      <Typography variant="body2" noWrap title={a.emailAddress?.address || ""}>{a.emailAddress?.name || a.emailAddress?.address}</Typography>
                      <AddToContactsButton name={a.emailAddress?.name} address={a.emailAddress?.address} />
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ display: "none" }} />
      {forwarding && editId && <ForwardEventDialog eventId={editId} onClose={() => setForwarding(false)} />}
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
      <CancelMeetingDialog
        open={confirmDelete && cancelsMeeting}
        series={editing && target.scope === "series"}
        onCancelMeeting={comment => handleDelete("cancel", comment)}
        onClose={() => setConfirmDelete(false)}
      />
      <ConfirmDialog
        open={confirmDelete && deleteMode === "delete"}
        title={t("Delete event")}
        description={editing && target.scope === "series" ? t("All occurrences of this series will be deleted.") : t("This event will be deleted.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => handleDelete()}
        onClose={() => setConfirmDelete(false)}
      />
      <ConfirmDialog
        open={confirmMove}
        title={t("Move event?")}
        description={t("The event is created again in {{calendar}} and removed from its current calendar.", { calendar: allCalendars.find(c => c.id === calendarId)?.name || "" })}
        confirmLabel={t("Move")}
        onConfirm={() => handleSave(true)}
        onClose={() => setConfirmMove(false)}
      />
    </Dialog>
  );
};

export default EventEditor;
