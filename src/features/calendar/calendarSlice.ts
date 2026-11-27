// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSelector, createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { Attachment, Calendar, Event, FileAttachment, PatternedRecurrence } from "microsoft-graph";
import type { RootState } from "../../store";
import * as api from "../../api/calendar";
import { ApiError, isUnsupported } from "../../api/graph";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import { CalendarEvent, CalendarGroupInfo, CalendarPrefs, CalendarState, CalendarViewName } from "./types";
import { isSharedCalendarId, loadSharedCalendars, saveSharedCalendars, sharedCalendarId, SharedCalendarRef, loadCalendarPrefs, loadRoamingStamp, loadView, loadVisibleCalendars, saveCalendarPrefs, saveRoamingStamp, saveView, saveVisibleCalendars, DEFAULT_CALENDAR_PREFS } from "./prefs";
import { CalendarRoaming, parseRoaming, roamingPrefs } from "./roaming";
import { browserTimeZone, graphEventRange } from "./dates";
import { isWritableCalendar, occurrenceDate, truncateRecurrence, withoutNulls } from "./eventUtils";
import { EventReponseType } from "../../types/calendar";

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);

type ThunkApi = { state: RootState; rejectValue: string };

// Outlook's hex values for the Graph color enum
// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Light blue")
// t("Light green")
// t("Light orange")
// t("Light gray")
// t("Light yellow")
// t("Light teal")
// t("Light pink")
// t("Light brown")
// t("Light red")
export const CALENDAR_COLORS: Array<{ name: string; hex: string; label: string }> = [
  { name: "lightBlue", hex: "#a3c8f1", label: "Light blue" },
  { name: "lightGreen", hex: "#9bd38e", label: "Light green" },
  { name: "lightOrange", hex: "#f7b26f", label: "Light orange" },
  { name: "lightGray", hex: "#c3c3c3", label: "Light gray" },
  { name: "lightYellow", hex: "#f2e07a", label: "Light yellow" },
  { name: "lightTeal", hex: "#7fd0cc", label: "Light teal" },
  { name: "lightPink", hex: "#f4a9c7", label: "Light pink" },
  { name: "lightBrown", hex: "#c9a27a", label: "Light brown" },
  { name: "lightRed", hex: "#f09896", label: "Light red" },
];

// Calendars without a color of their own ("auto") get a preset by their position in the list
export function calendarColor(calendar: Calendar | undefined, fallback: string, calendars: Calendar[] = []): string {
  if (!calendar) return fallback;
  if (calendar.hexColor && /^#[0-9a-f]{6}$/i.test(calendar.hexColor)) return calendar.hexColor;
  const preset = CALENDAR_COLORS.find(c => c.name === calendar.color);
  if (preset) return preset.hex;
  const index = calendars.findIndex(c => c.id === calendar.id);
  return index === -1 ? fallback : CALENDAR_COLORS[index % CALENDAR_COLORS.length].hex;
}

// First preset no calendar shows yet
export function nextCalendarColor(calendars: Calendar[]): string {
  const used = calendars.map(c => calendarColor(c, "", calendars).toLowerCase());
  const free = CALENDAR_COLORS.find(c => !used.includes(c.hex));
  return (free || CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length]).name;
}

// Sidebar sections: one per group, or a single unnamed one while the groups are unknown
export type CalendarSection = { id?: string; name?: string; calendars: Calendar[]; isDefault: boolean };

export function groupCalendars(groups: CalendarGroupInfo[], calendars: Calendar[]): CalendarSection[] {
  if (groups.length === 0) return [{ calendars, isDefault: true }];
  const defaultId = calendars.find(c => c.isDefaultCalendar)?.id;
  const defaultGroup = groups.find(g => defaultId && g.calendarIds.includes(defaultId)) || groups[0];
  const grouped = groups.flatMap(g => g.calendarIds);
  return groups.map(g => ({
    id: g.id,
    name: g.name,
    isDefault: g === defaultGroup,
    // Calendars no group lists stay reachable in the default group
    calendars: calendars.filter(c => g.calendarIds.includes(c.id!) || (g === defaultGroup && !grouped.includes(c.id!))),
  }));
}

// Settings in the mailbox that are newer than the ones here, null when this side is current or ahead
export const fetchRoaming = createAsyncThunk<{ remote: CalendarRoaming | null; ahead: boolean; unsupported?: boolean }, void, ThunkApi>(
  "calendar/fetchRoaming",
  async (_arg, { rejectWithValue }) => {
    try {
      const remote = parseRoaming(await api.getRoamingSettings(), DEFAULT_CALENDAR_PREFS);
      const stamp = loadRoamingStamp();
      if (remote && remote.updated > stamp) return { remote, ahead: false };
      return { remote: null, ahead: !remote || stamp > remote.updated };
    } catch (err) {
      // Backends without extended properties keep the settings in the browser
      if (isUnsupported(err)) return { remote: null, ahead: false, unsupported: true };
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const pushRoaming = createAsyncThunk<number, void, ThunkApi>(
  "calendar/pushRoaming",
  async (_arg, { getState, rejectWithValue }) => {
    try {
      const updated = Math.max(Date.now(), loadRoamingStamp());
      await api.setRoamingSettings(JSON.stringify({ prefs: roamingPrefs(getState().calendar.prefs), updated }));
      saveRoamingStamp(updated);
      return updated;
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const loadCalendars = createAsyncThunk<Calendar[], void, ThunkApi>(
  "calendar/loadCalendars",
  async (_arg, { rejectWithValue }) => {
    try {
      return await api.getUserCalendars();
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const createCalendar = createAsyncThunk<Calendar, { name: string; color?: string; groupId?: string }, ThunkApi>(
  "calendar/createCalendar",
  async (arg, { dispatch, getState, rejectWithValue }) => {
    try {
      const color = arg.color || nextCalendarColor(getState().calendar.calendars);
      return await api.createUserCalendar({ name: arg.name, color: color as Calendar["color"] }, arg.groupId);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Without groups the sidebar falls back to one flat list, so a failure stays silent
export const loadCalendarGroups = createAsyncThunk<CalendarGroupInfo[], void, ThunkApi>(
  "calendar/loadCalendarGroups",
  async (_arg, { rejectWithValue }) => {
    try {
      const groups = await api.getCalendarGroups();
      return await Promise.all(groups.map(async g => ({ id: g.id!, name: g.name || "", calendarIds: await api.getCalendarGroupCalendarIds(g.id!) })));
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const createCalendarGroup = createAsyncThunk<CalendarGroupInfo, string, ThunkApi>(
  "calendar/createCalendarGroup",
  async (name, { dispatch, rejectWithValue }) => {
    try {
      const group = await api.createCalendarGroup(name);
      return { id: group.id!, name: group.name || name, calendarIds: [] };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const renameCalendarGroup = createAsyncThunk<{ id: string; name: string }, { id: string; name: string }, ThunkApi>(
  "calendar/renameCalendarGroup",
  async ({ id, name }, { dispatch, rejectWithValue }) => {
    try {
      const group = await api.patchCalendarGroup(id, name);
      return { id, name: group.name || name };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const deleteCalendarGroup = createAsyncThunk<string, string, ThunkApi>(
  "calendar/deleteCalendarGroup",
  async (id, { dispatch, rejectWithValue }) => {
    try {
      await api.deleteCalendarGroup(id);
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const updateCalendar = createAsyncThunk<Calendar, { id: string; name?: string; color?: string }, ThunkApi>(
  "calendar/updateCalendar",
  async ({ id, ...props }, { dispatch, rejectWithValue }) => {
    try {
      return await api.patchUserCalendar(id, props as Partial<Calendar>);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const deleteCalendar = createAsyncThunk<string, string, ThunkApi>(
  "calendar/deleteCalendar",
  async (id, { dispatch, rejectWithValue }) => {
    try {
      await api.deleteUserCalendar(id);
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// background: the periodic refresh, it waits behind what the user asked for
type LoadEventsArg = { start: string; end: string; calendarIds?: string[]; force?: boolean; background?: boolean };

export const loadEvents = createAsyncThunk<{ start: string; end: string; byCalendar: Record<string, Event[]>; errors: Record<string, string> }, LoadEventsArg, ThunkApi>(
  "calendar/loadEvents",
  async ({ start, end, calendarIds, background }, { getState, rejectWithValue, signal }) => {
    const state = getState().calendar;
    const ids = calendarIds || state.visibleCalendarIds;
    const options = { signal, background };
    try {
      const errors: Record<string, string> = {};
      const results = await Promise.all(ids.map(async id => {
        // One failing calendar must not break the others
        try {
          if (!isSharedCalendarId(id)) return [id, await api.getCalendarView(id, start, end, browserTimeZone(), options)] as const;
          const ref = state.shared.find(r => sharedCalendarId(r.address) === id);
          return [id, ref ? await api.getSharedCalendarView(ref.address, start, end, browserTimeZone(), options) : []] as const;
        } catch (err) {
          errors[id] = errorMessage(err);
          return [id, null] as const;
        }
      }));
      const byCalendar: Record<string, Event[]> = {};
      results.forEach(([id, events]) => { if (events) byCalendar[id] = events; });
      return { start, end, byCalendar, errors };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const ALREADY_OPEN = "This calendar is already open";

export const addSharedCalendar = createAsyncThunk<SharedCalendarRef, { address: string; name?: string }, ThunkApi>(
  "calendar/addSharedCalendar",
  async ({ address, name }, { getState, rejectWithValue }) => {
    const normalized = address.trim().toLowerCase();
    if (getState().calendar.shared.some(r => r.address === normalized)) return rejectWithValue(ALREADY_OPEN);
    try {
      await api.getSharedCalendar(normalized);
      return { address: normalized, name: name || normalized };
    } catch (err) {
      // The dialog shows the failure next to the person
      return rejectWithValue(errorMessage(err));
    }
  },
);
// t("This calendar is already open")

// Search looks at a fixed window around today instead of the shown range
export const loadSearchEvents = createAsyncThunk<Record<string, Event[]>, { start: string; end: string }, ThunkApi>(
  "calendar/loadSearchEvents",
  async ({ start, end }, { getState, rejectWithValue }) => {
    const state = getState().calendar;
    const results = await Promise.all(state.visibleCalendarIds.map(async id => {
      try {
        if (!isSharedCalendarId(id)) return [id, await api.getCalendarView(id, start, end, browserTimeZone())] as const;
        const ref = state.shared.find(r => sharedCalendarId(r.address) === id);
        return [id, ref ? await api.getSharedCalendarView(ref.address, start, end, browserTimeZone()) : []] as const;
      } catch (err) {
        return [id, errorMessage(err)] as const;
      }
    }));
    const failed = results.find(([, events]) => typeof events === "string");
    // Partial results are fine, nothing at all is an error
    if (failed && results.every(([, events]) => typeof events === "string")) return rejectWithValue(failed[1] as string);
    const byCalendar: Record<string, Event[]> = {};
    results.forEach(([id, events]) => { if (typeof events !== "string") byCalendar[id] = [...events]; });
    return byCalendar;
  },
);

export const importEvents = createAsyncThunk<{ imported: number; failed: number }, { calendarId: string; events: Event[] }, ThunkApi>(
  "calendar/importEvents",
  async ({ calendarId, events }, { dispatch, rejectWithValue }) => {
    let imported: number;
    try {
      imported = await api.postEvents(calendarId, events);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    const failed = events.length - imported;
    if (failed) dispatch(pushAlertStack({ message: "{{imported}} events imported, {{failed}} could not be imported", params: { imported, failed }, severity: "warning" }));
    else dispatch(pushAlertStack({ message: "{{imported}} events imported", params: { imported }, severity: "success" }));
    // t("{{imported}} events imported, {{failed}} could not be imported")
    // t("{{imported}} events imported")
    if (imported) dispatch(refreshEvents());
    return { imported, failed };
  },
);

// For events that arrive outside the calendar, like an .ics file attached to a message
export const importToDefaultCalendar = createAsyncThunk<void, Event[], ThunkApi>(
  "calendar/importToDefaultCalendar",
  async (events, { dispatch, getState }) => {
    if (!getState().calendar.calendarsLoaded) await dispatch(loadCalendars());
    const calendars = getState().calendar.calendars.filter(isWritableCalendar);
    const calendarId = (calendars.find(c => c.isDefaultCalendar) || calendars[0])?.id;
    if (!calendarId) {
      // t("No calendar to add the events to")
      dispatch(pushAlertStack({ message: "No calendar to add the events to", severity: "error" }));
      return;
    }
    await dispatch(importEvents({ calendarId, events }));
  },
);

// For series changes, only the server can expand the occurrences
export const refreshEvents = createAsyncThunk<void, void, ThunkApi>(
  "calendar/refreshEvents",
  async (_arg, { dispatch, getState }) => {
    const range = getState().calendar.requestedRange || getState().calendar.range;
    if (range) await dispatch(loadEvents({ start: range.start, end: range.end }));
  },
);

export const loadEventDetails = createAsyncThunk<Event, string, ThunkApi>(
  "calendar/loadEventDetails",
  async (id, { rejectWithValue }) => {
    try {
      return await api.getEvent(id, browserTimeZone());
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

export type AttachmentFailure = { index: number; name: string; error: string };
// attendeesPending: the event is saved, but its attendees were not added yet
export type SavedEvent = { event: Event; failed: AttachmentFailure[]; attendeesPending?: boolean };

// One failed upload doesn't stop the others
async function uploadFiles(eventId: string, files: File[] = []): Promise<AttachmentFailure[]> {
  const failed: AttachmentFailure[] = [];
  for (const [index, file] of files.entries()) {
    try {
      await api.addEventFileAttachment(eventId, file);
    } catch (err) {
      failed.push({ index, name: file.name, error: errorMessage(err) });
    }
  }
  return failed;
}

const attachmentWarning = (failed: AttachmentFailure[]) => pushAlertStack({
  message: "The event was saved, but these attachments could not be added: {{files}}",
  params: { files: failed.map(f => f.name).join(", ") },
  severity: "warning",
});
// t("The event was saved, but these attachments could not be added: {{files}}")
// t("The file is too large")

// The invitation goes out as soon as an event has attendees, so with files they are added last
const deferredAttendees = (event: Event, files?: File[], copies?: FileAttachment[]) =>
  (files?.length || copies?.length) && event.attendees?.length ? event.attendees : undefined;

// The saved attachments of an event with their content, to put them on a copy of it
async function attachmentCopies(id: string, skip: string[] = []): Promise<FileAttachment[]> {
  const copies: FileAttachment[] = [];
  const saved = (await api.eventAttachments({ id })).filter(a => !skip.includes(a.id!));
  for (const attachment of saved) copies.push(await api.getEventAttachmentContent(id, attachment.id!));
  return copies;
}

// copies: attachments taken over from another event, the new event is of no use without them.
// Don't reject on failures of new files, the event exists and a retry must PATCH it
export const createEvent = createAsyncThunk<SavedEvent, { event: Event; calendarId?: string; files?: File[]; copies?: FileAttachment[] }, ThunkApi>(
  "calendar/createEvent",
  async ({ event, calendarId, files, copies = [] }, { dispatch, rejectWithValue }) => {
    const attendees = deferredAttendees(event, files, copies);
    let created: Event;
    try {
      created = await api.postEvent(attendees ? { ...event, attendees: [] } : event, calendarId, browserTimeZone());
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    try {
      for (const copy of copies) await api.copyFileAttachment(created.id!, copy);
    } catch (err) {
      await api.deleteEvent(created.id!).catch(() => undefined);
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    const failed = await uploadFiles(created.id!, files);
    if (failed.length) {
      dispatch(attachmentWarning(failed));
      return { event: created, failed, attendeesPending: Boolean(attendees) };
    }
    if (attendees) {
      try {
        created = await api.patchEvent({ id: created.id, attendees }, browserTimeZone());
      } catch (err) {
        dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
        return { event: created, failed, attendeesPending: true };
      }
    }
    // t("Invitation sent") t("Event saved")
    dispatch(pushAlertStack({ message: event.attendees?.length ? "Invitation sent" : "Event saved", severity: "success" }));
    return { event: created, failed };
  },
);

// Id only: skip the PATCH, just upload
export const updateEvent = createAsyncThunk<SavedEvent, { event: Event; files?: File[]; silent?: boolean }, ThunkApi>(
  "calendar/updateEvent",
  async ({ event, files, silent }, { dispatch, rejectWithValue }) => {
    const attendees = deferredAttendees(event, files);
    const { id, ...props } = event;
    if (attendees) delete props.attendees;
    let updated: Event;
    try {
      updated = Object.keys(props).length ? await api.patchEvent({ id, ...props }, browserTimeZone()) : { id };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    const failed = await uploadFiles(event.id!, files);
    if (failed.length) {
      dispatch(attachmentWarning(failed));
      return { event: updated, failed, attendeesPending: Boolean(attendees) };
    }
    if (attendees) {
      try {
        updated = await api.patchEvent({ id, attendees }, browserTimeZone());
      } catch (err) {
        dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
        return { event: updated, failed, attendeesPending: true };
      }
    }
    if (!silent) dispatch(pushAlertStack({ message: "Event saved", severity: "success" }));
    return { event: updated, failed };
  },
);

type MoveArg = { id: string; calendarId: string; event: Event; files?: File[]; skipAttachments?: string[] };

// Graph cannot move events: the event is created anew in the other calendar, then the original goes.
// Whatever fails on the way, the original stays and the copy is taken back.
export const moveToCalendar = createAsyncThunk<{ id: string; calendarId: string; event: Event }, MoveArg, ThunkApi>(
  "calendar/moveToCalendar",
  async ({ id, calendarId, event, files = [], skipAttachments = [] }, { dispatch, rejectWithValue }) => {
    const fail = (err: unknown) => {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    };
    let attachments: FileAttachment[];
    try {
      attachments = await attachmentCopies(id, skipAttachments);
    } catch (err) {
      return fail(err);
    }
    if (attachments.some(a => !a.contentBytes)) return fail("Attached items and links cannot be moved to another calendar");
    let created: Event;
    try {
      created = await api.postEvent(withoutNulls(event), calendarId, browserTimeZone());
    } catch (err) {
      return fail(err);
    }
    try {
      for (const attachment of attachments) await api.copyFileAttachment(created.id!, attachment);
      for (const file of files) await api.addEventFileAttachment(created.id!, file);
      await api.deleteEvent(id);
    } catch (err) {
      await api.deleteEvent(created.id!).catch(() => undefined);
      return fail(err);
    }
    dispatch(pushAlertStack({ message: "Event moved", severity: "success" }));
    return { id, calendarId, event: created };
  },
);
// t("Attached items and links cannot be moved to another calendar")
// t("Event moved")

// cancel notifies attendees, decline answers the organizer, delete is silent
export type DeleteMode = "cancel" | "decline" | "delete";

export const deleteEvent = createAsyncThunk<string, { id: string; comment?: string; mode?: DeleteMode }, ThunkApi>(
  "calendar/deleteEvent",
  async ({ id, comment, mode = "delete" }, { dispatch, rejectWithValue }) => {
    try {
      if (mode === "cancel") await api.cancelEvent(id, comment);
      else if (mode === "decline") {
        await api.respondToEvent(id, EventReponseType.decline, { comment, sendResponse: true });
        // The server usually removes declined meetings already
        await api.deleteEvent(id).catch(() => undefined);
      } else await api.deleteEvent(id);
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Where "this and all following events" cuts a series; rest is null when the cut takes all of it
async function seriesCut(occurrenceId: string, masterId: string): Promise<{ master: Event; rest: PatternedRecurrence | null }> {
  const [master, occurrence] = await Promise.all([api.getEvent(masterId, browserTimeZone()), api.getEvent(occurrenceId, browserTimeZone())]);
  return { master, rest: master.recurrence ? truncateRecurrence(master.recurrence, occurrenceDate(occurrence, master)) : null };
}

type SeriesCutArg = { occurrenceId: string; masterId: string };

// The series ends before the occurrence and the event starts a new one from there.
// The new series takes the attachments of the old one along, except skipAttachments.
export const splitSeries = createAsyncThunk<SavedEvent, SeriesCutArg & { event: Event; calendarId?: string; files?: File[]; skipAttachments?: string[] }, ThunkApi>(
  "calendar/splitSeries",
  async ({ occurrenceId, masterId, event, calendarId, files, skipAttachments = [] }, { dispatch, rejectWithValue }) => {
    let cut: Awaited<ReturnType<typeof seriesCut>>;
    let copies: FileAttachment[] = [];
    try {
      cut = await seriesCut(occurrenceId, masterId);
      if (cut.rest) {
        copies = await attachmentCopies(masterId, skipAttachments);
        if (copies.some(a => !a.contentBytes)) throw new Error("Attached items and links cannot be copied to the new series");
        await api.patchEvent({ id: masterId, recurrence: cut.rest }, browserTimeZone());
      } else {
        for (const attachmentId of skipAttachments) await api.deleteEventAttachment(masterId, attachmentId);
      }
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    // From its first event on, the change is one to the whole series
    const result = cut.rest ?
      await dispatch(createEvent({ event, calendarId, files, copies })) :
      await dispatch(updateEvent({ event: { ...event, id: masterId }, files }));
    if (createEvent.fulfilled.match(result) || updateEvent.fulfilled.match(result)) {
      dispatch(refreshEvents());
      return result.payload;
    }
    if (cut.rest) await api.patchEvent({ id: masterId, recurrence: cut.master.recurrence }, browserTimeZone()).catch(() => undefined);
    return rejectWithValue(result.payload || "");
  },
);
// t("Attached items and links cannot be copied to the new series")

export const deleteFollowing = createAsyncThunk<string, SeriesCutArg, ThunkApi>(
  "calendar/deleteFollowing",
  async ({ occurrenceId, masterId }, { dispatch, rejectWithValue }) => {
    try {
      const { master, rest } = await seriesCut(occurrenceId, masterId);
      if (rest) await api.patchEvent({ id: masterId, recurrence: rest }, browserTimeZone());
      else if (master.attendees?.length) await api.cancelEvent(masterId);
      else await api.deleteEvent(masterId);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
    await dispatch(refreshEvents());
    return masterId;
  },
);

type RespondArg = { id: string; response: EventReponseType; comment?: string; sendResponse?: boolean; proposedNewTime?: api.RespondOptions["proposedNewTime"] };

export const respondToEvent = createAsyncThunk<{ id: string; response: EventReponseType }, RespondArg, ThunkApi>(
  "calendar/respondToEvent",
  async ({ id, response, comment, sendResponse, proposedNewTime }, { dispatch, rejectWithValue }) => {
    try {
      await api.respondToEvent(id, response, { comment, sendResponse, proposedNewTime });
      dispatch(pushAlertStack({ message: proposedNewTime ? "New time proposed" : sendResponse === false ? "Response saved" : "Response sent", severity: "success" }));
      // t("New time proposed")
      // t("Response saved")
      // Declined meetings are removed from the calendar by the server
      if (response === EventReponseType.decline) dispatch(refreshEvents());
      return { id, response };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const loadEventAttachments = createAsyncThunk<{ id: string; attachments: Attachment[] }, string, ThunkApi>(
  "calendar/loadEventAttachments",
  async (id, { rejectWithValue }) => {
    try {
      return { id, attachments: await api.eventAttachments({ id }) };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

const initialState: CalendarState = {
  calendars: [],
  groups: [],
  calendarsLoaded: false,
  calendarsLoading: false,
  visibleCalendarIds: loadVisibleCalendars() || [],
  events: {},
  loading: {},
  details: {},
  view: loadView(),
  prefs: loadCalendarPrefs(),
  shared: loadSharedCalendars(),
  calendarErrors: {},
  changes: 0,
};

// Fake entries for shared calendars so sidebar and colors treat them alike
function sharedCalendarEntries(refs: SharedCalendarRef[]): Calendar[] {
  return refs.map(ref => ({
    id: sharedCalendarId(ref.address),
    name: ref.name,
    hexColor: ref.color,
    owner: { address: ref.address, name: ref.name },
    canEdit: false,
    canShare: false,
    isRemovable: true,
  }));
}

const RESPONSE_MAP: Record<EventReponseType, string> = {
  [EventReponseType.accept]: "accepted",
  [EventReponseType.tentatively]: "tentativelyAccepted",
  [EventReponseType.decline]: "declined",
};

function replaceEvent(state: CalendarState, event: Event) {
  Object.keys(state.events).forEach(calendarId => {
    state.events[calendarId] = state.events[calendarId].map(e => e.id === event.id ? { ...e, ...event } : e);
  });
  if (state.details[event.id!]) state.details[event.id!] = { ...state.details[event.id!], ...event };
}

// A calendar a newer request took over keeps loading
function finishLoading(state: CalendarState, requestId: string) {
  Object.keys(state.loading).forEach(id => {
    if (state.loading[id] === requestId) delete state.loading[id];
  });
}

const calendarSlice = createSlice({
  name: "calendar",
  initialState,
  reducers: {
    setView(state, action: PayloadAction<CalendarViewName>) {
      state.view = action.payload;
      saveView(action.payload);
    },
    removeSharedCalendar(state, action: PayloadAction<string>) {
      const id = action.payload;
      state.shared = state.shared.filter(r => sharedCalendarId(r.address) !== id);
      saveSharedCalendars(state.shared);
      state.calendars = state.calendars.filter(c => c.id !== id);
      state.visibleCalendarIds = state.visibleCalendarIds.filter(v => v !== id);
      saveVisibleCalendars(state.visibleCalendarIds);
      delete state.events[id];
      delete state.calendarErrors[id];
      delete state.loading[id];
    },
    setSharedCalendarColor(state, action: PayloadAction<{ id: string; color: string }>) {
      state.shared = state.shared.map(r => sharedCalendarId(r.address) === action.payload.id ? { ...r, color: action.payload.color } : r);
      saveSharedCalendars(state.shared);
      state.calendars = state.calendars.map(c => c.id === action.payload.id ? { ...c, hexColor: action.payload.color } : c);
    },
    toggleCalendarVisible(state, action: PayloadAction<string>) {
      const idx = state.visibleCalendarIds.indexOf(action.payload);
      if (idx === -1) state.visibleCalendarIds.push(action.payload);
      else {
        state.visibleCalendarIds.splice(idx, 1);
        delete state.events[action.payload];
        delete state.calendarErrors[action.payload];
        delete state.loading[action.payload];
      }
      saveVisibleCalendars(state.visibleCalendarIds);
    },
    updateCalendarPrefs(state, action: PayloadAction<Partial<CalendarPrefs>>) {
      state.prefs = { ...state.prefs, ...action.payload };
      saveCalendarPrefs(state.prefs);
    },
    // Newer settings from the mailbox replace the ones of this browser
    roamingApplied(state, action: PayloadAction<CalendarRoaming>) {
      state.prefs = { ...state.prefs, ...action.payload.prefs };
      saveCalendarPrefs(state.prefs);
      saveRoamingStamp(action.payload.updated);
    },
    // Optimistic move/resize while the request runs
    eventMoved(state, action: PayloadAction<{ id: string; start: Event["start"]; end: Event["end"]; isAllDay?: boolean }>) {
      const { id, start, end, isAllDay } = action.payload;
      Object.keys(state.events).forEach(calendarId => {
        state.events[calendarId] = state.events[calendarId].map(e => e.id === id ? { ...e, start, end, ...(isAllDay !== undefined ? { isAllDay } : {}) } : e);
      });
    },
  },
  extraReducers: builder => {
    builder
      .addCase(loadCalendars.pending, state => {
        state.calendarsLoading = true;
        state.error = undefined;
      })
      .addCase(loadCalendars.fulfilled, (state, action) => {
        // The store decides, the storage may be blocked and never remember a choice
        const firstRun = !state.calendarsLoaded && loadVisibleCalendars() === null;
        state.calendars = [...action.payload, ...sharedCalendarEntries(state.shared)];
        state.calendarsLoaded = true;
        state.calendarsLoading = false;
        const ids = state.calendars.map(c => c.id!);
        // First run shows the default calendar, later runs drop deleted ones
        if (firstRun) {
          const def = action.payload.find(c => c.isDefaultCalendar) || action.payload[0];
          state.visibleCalendarIds = def?.id ? [def.id] : [];
        } else {
          state.visibleCalendarIds = state.visibleCalendarIds.filter(id => ids.includes(id));
          if (state.visibleCalendarIds.length === 0 && ids.length) state.visibleCalendarIds = [ids[0]];
        }
        saveVisibleCalendars(state.visibleCalendarIds);
      })
      .addCase(loadCalendars.rejected, (state, action) => {
        state.calendarsLoading = false;
        state.error = action.payload || action.error.message;
      })
      .addCase(createCalendar.fulfilled, (state, action) => {
        state.calendars.push(action.payload);
        if (action.payload.id) {
          state.groups.find(g => g.id === action.meta.arg.groupId)?.calendarIds.push(action.payload.id);
          state.visibleCalendarIds.push(action.payload.id);
          saveVisibleCalendars(state.visibleCalendarIds);
        }
      })
      .addCase(loadCalendarGroups.fulfilled, (state, action) => {
        state.groups = action.payload;
      })
      .addCase(createCalendarGroup.fulfilled, (state, action) => {
        state.groups.push(action.payload);
      })
      .addCase(renameCalendarGroup.fulfilled, (state, action) => {
        state.groups = state.groups.map(g => g.id === action.payload.id ? { ...g, name: action.payload.name } : g);
      })
      .addCase(deleteCalendarGroup.fulfilled, (state, action) => {
        state.groups = state.groups.filter(g => g.id !== action.payload);
      })
      .addCase(updateCalendar.fulfilled, (state, action) => {
        state.calendars = state.calendars.map(c => c.id === action.payload.id ? { ...c, ...action.payload } : c);
      })
      .addCase(addSharedCalendar.fulfilled, (state, action) => {
        state.shared.push(action.payload);
        saveSharedCalendars(state.shared);
        state.calendars.push(...sharedCalendarEntries([action.payload]));
        const id = sharedCalendarId(action.payload.address);
        if (!state.visibleCalendarIds.includes(id)) state.visibleCalendarIds.push(id);
        saveVisibleCalendars(state.visibleCalendarIds);
      })
      .addCase(deleteCalendar.fulfilled, (state, action) => {
        state.calendars = state.calendars.filter(c => c.id !== action.payload);
        state.groups = state.groups.map(g => ({ ...g, calendarIds: g.calendarIds.filter(id => id !== action.payload) }));
        state.visibleCalendarIds = state.visibleCalendarIds.filter(id => id !== action.payload);
        delete state.events[action.payload];
        delete state.calendarErrors[action.payload];
        delete state.loading[action.payload];
        saveVisibleCalendars(state.visibleCalendarIds);
      })
      .addCase(loadEvents.pending, (state, action) => {
        state.requestedRange = { start: action.meta.arg.start, end: action.meta.arg.end };
        (action.meta.arg.calendarIds || state.visibleCalendarIds).forEach(id => { state.loading[id] = action.meta.requestId; });
      })
      .addCase(loadEvents.fulfilled, (state, action) => {
        const { start, end, byCalendar } = action.payload;
        finishLoading(state, action.meta.requestId);
        // Stale response for a range the user already left
        if (state.requestedRange && (state.requestedRange.start !== start || state.requestedRange.end !== end)) return;
        if (!state.range || state.range.start !== start || state.range.end !== end) {
          // New range, drop the old events
          state.events = {};
        }
        state.range = { start, end };
        Object.entries(byCalendar).forEach(([id, events]) => {
          state.events[id] = events;
          delete state.calendarErrors[id];
        });
        // Failed calendars keep the events they had for this range
        Object.entries(action.payload.errors).forEach(([id, message]) => { state.calendarErrors[id] = message; });
        state.error = undefined;
      })
      .addCase(loadEvents.rejected, (state, action) => {
        const { start, end } = action.meta.arg;
        finishLoading(state, action.meta.requestId);
        // Cancelled for a newer load, which reports its own result
        if (action.meta.aborted) return;
        if (state.requestedRange && (state.requestedRange.start !== start || state.requestedRange.end !== end)) return;
        state.error = action.payload || action.error.message;
      })
      .addCase(loadEventDetails.fulfilled, (state, action) => {
        if (action.payload.id) state.details[action.payload.id] = action.payload;
      })
      .addCase(createEvent.fulfilled, (state, action) => {
        state.changes++;
        const calendarId = action.meta.arg.calendarId || state.calendars.find(c => c.isDefaultCalendar)?.id || state.visibleCalendarIds[0];
        if (calendarId && state.events[calendarId] && !action.payload.event.recurrence) {
          state.events[calendarId].push(action.payload.event);
        }
      })
      .addCase(updateEvent.fulfilled, (state, action) => {
        state.changes++;
        replaceEvent(state, action.payload.event);
      })
      .addCase(deleteEvent.fulfilled, (state, action) => {
        state.changes++;
        Object.keys(state.events).forEach(calendarId => {
          state.events[calendarId] = state.events[calendarId].filter(e => e.id !== action.payload && e.seriesMasterId !== action.payload);
        });
        delete state.details[action.payload];
      })
      .addCase(moveToCalendar.fulfilled, (state, action) => {
        const { id, calendarId, event } = action.payload;
        state.changes++;
        Object.keys(state.events).forEach(key => {
          state.events[key] = state.events[key].filter(e => e.id !== id);
        });
        delete state.details[id];
        if (state.events[calendarId]) state.events[calendarId].push(event);
      })
      .addCase(deleteFollowing.fulfilled, state => {
        state.changes++;
      })
      .addCase(respondToEvent.fulfilled, (state, action) => {
        state.changes++;
        const response = RESPONSE_MAP[action.payload.response];
        replaceEvent(state, { id: action.payload.id, responseStatus: { response: response as any, time: new Date().toISOString() } });
      });
  },
});

export const { setView, toggleCalendarVisible, removeSharedCalendar, setSharedCalendarColor, updateCalendarPrefs, roamingApplied, eventMoved } = calendarSlice.actions;
export default calendarSlice.reducer;

export const selectCalendars = (state: RootState) => state.calendar.calendars;
export const selectVisibleCalendarIds = (state: RootState) => state.calendar.visibleCalendarIds;
export const selectCalendarEventsRaw = (state: RootState) => state.calendar.events;

export function toCalendarEvents(calendars: Calendar[], events: Record<string, Event[]>, visible: string[], fallbackColor: string): CalendarEvent[] {
  const result: CalendarEvent[] = [];
  visible.forEach(calendarId => {
    const calendar = calendars.find(c => c.id === calendarId);
    const color = calendarColor(calendar, fallbackColor, calendars);
    const readOnly = isSharedCalendarId(calendarId) || calendar?.canEdit === false;
    (events[calendarId] || []).forEach(event => {
      const { start, end } = graphEventRange(event);
      result.push({ ...event, calendarId, color, readOnly, start_: start, end_: end });
    });
  });
  return result;
}

export const makeSelectCalendarEvents = (fallbackColor: string) => createSelector(
  [selectCalendars, selectCalendarEventsRaw, selectVisibleCalendarIds],
  (calendars, events, visible): CalendarEvent[] => toCalendarEvents(calendars, events, visible, fallbackColor),
);

// Nothing can be shown: the calendar list or every visible calendar failed
export const selectCalendarLoadFailed = (state: RootState) => {
  const { calendarsLoaded, calendarsLoading, error, visibleCalendarIds, calendarErrors } = state.calendar;
  if (!calendarsLoaded) return !calendarsLoading && Boolean(error);
  return visibleCalendarIds.length > 0 && visibleCalendarIds.every(id => Boolean(calendarErrors[id]));
};

export const selectCalendarLoading = (state: RootState) => Object.keys(state.calendar.loading).length > 0;
