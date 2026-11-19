// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { PageCollection } from "@microsoft/microsoft-graph-client";
import { Attachment, Calendar, CalendarGroup, CalendarPermission, Event, FileAttachment, ScheduleInformation } from "microsoft-graph";
import { batch, del, get, getAll, patch, post, ReadOptions } from "./graph";
import { EventReponseType } from "../types/calendar";
import { fileToBase64 } from "../utils";

export const EVENT_SELECT = [
  "id", "subject", "bodyPreview", "start", "end", "isAllDay", "isCancelled", "isOrganizer", "organizer",
  "attendees", "location", "locations", "recurrence", "seriesMasterId", "type", "showAs", "sensitivity",
  "importance", "categories", "responseStatus", "responseRequested", "hideAttendees", "isReminderOn",
  "reminderMinutesBeforeStart", "hasAttachments", "webLink", "onlineMeeting", "isOnlineMeeting",
  "onlineMeetingUrl", "iCalUId", "lastModifiedDateTime", "originalStartTimeZone", "originalEndTimeZone", "allowNewTimeProposals",
];

const eventsBase = (calendarId?: string) => calendarId ? `/me/calendars/${calendarId}/events` : "/me/events";

// Otherwise Graph returns start/end in UTC
export const timeZoneHeaders = (timeZone?: string) => timeZone ? { Prefer: `outlook.timezone="${timeZone}"` } : undefined;

// Graph expands recurring series for us
export async function getCalendarView(calendarId: string | undefined, start: string, end: string, timeZone?: string, options?: ReadOptions): Promise<Event[]> {
  const base = calendarId ? `/me/calendars/${calendarId}/calendarView` : "/me/calendarView";
  const path = `${base}?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
  return getAll<Event>(path, {
    select: EVENT_SELECT,
    orderby: "start/dateTime",
    top: 250,
    // getAll keeps these on every nextLink page
    headers: timeZoneHeaders(timeZone),
    ...options,
  });
}

// Named property on the default calendar that carries settings shared between browsers
const ROAMING_PROPERTY = "String {7c2b6c0e-5d0b-4f3a-9c57-2f1b8e4a6d93} Name GrommunioNextCalendarSettings";

export async function getRoamingSettings(): Promise<string | null> {
  const calendar = await get<Calendar>("/me/calendar", {
    select: ["id"],
    expand: `singleValueExtendedProperties($filter=id eq '${ROAMING_PROPERTY}')`,
    background: true,
  });
  return calendar.singleValueExtendedProperties?.[0]?.value ?? null;
}

export async function setRoamingSettings(value: string): Promise<void> {
  await patch("/me/calendar", { singleValueExtendedProperties: [{ id: ROAMING_PROPERTY, value }] });
}

// Needs Calendars.Read.Shared
export async function getSharedCalendar(address: string): Promise<Calendar> {
  return get<Calendar>(`/users/${encodeURIComponent(address)}/calendar`, { select: ["id", "name", "owner", "canEdit", "color", "hexColor"] });
}

export async function getSharedCalendarView(address: string, start: string, end: string, timeZone?: string, options?: ReadOptions): Promise<Event[]> {
  const path = `/users/${encodeURIComponent(address)}/calendar/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
  return getAll<Event>(path, {
    select: EVENT_SELECT,
    orderby: "start/dateTime",
    top: 250,
    // getAll keeps these on every nextLink page
    headers: timeZoneHeaders(timeZone),
    ...options,
  });
}

/** @deprecated use getCalendarView */
export async function getEvents(calendarId?: string | undefined): Promise<Event[]> {
  const response: PageCollection = await get(eventsBase(calendarId), { top: 100 });
  return response.value;
}

export async function getEvent(eventId: string, timeZone?: string): Promise<Event> {
  return get<Event>(`/me/events/${eventId}`, { headers: timeZoneHeaders(timeZone) });
}

export async function eventAttachments(event: Event): Promise<Attachment[]> {
  const response: PageCollection = await get(`/me/events/${event.id}/attachments`, {
    select: ["id", "name", "contentType", "size", "isInline"],
    top: 100,
  });
  return response.value;
}

/** @deprecated use getCalendarView */
export async function getRecurringEventInstances(event: Event, calendarId?: string | undefined): Promise<Event[]> {
  const start = event.start?.dateTime || new Date().toISOString();
  let endDate = event.recurrence?.range?.endDate;
  if (!endDate || endDate === "0001-01-01") {
    const d = new Date(start);
    d.setFullYear(d.getFullYear() + 1);
    endDate = d.toISOString();
  }
  const response: PageCollection = await get(`${eventsBase(calendarId)}/${event.id}/instances?startDateTime=${start}&endDateTime=${endDate}`, { top: 100 });
  return response.value;
}

// The ids of the occurrences of a series that overlap the given time
export async function getEventInstanceIds(masterId: string, start: string, end: string): Promise<string[]> {
  const path = `/me/events/${masterId}/instances?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
  const instances = await getAll<Event>(path, { select: ["id"], top: 250 });
  return instances.map(e => e.id!);
}

export async function postEvent(newEvent: Event, calendarId: string | undefined, timeZone?: string): Promise<Event> {
  return post<Event>(eventsBase(calendarId), newEvent, { headers: timeZoneHeaders(timeZone) });
}

// Creates many events at once and returns how many of them the server took
export async function postEvents(calendarId: string, events: Event[]): Promise<number> {
  const responses = await batch(events.map((body, index) => ({ id: String(index + 1), method: "POST" as const, url: `/me/calendars/${calendarId}/events`, body })));
  return responses.filter(r => r.status >= 200 && r.status < 300).length;
}

export async function patchEvent(event: Event, timeZone?: string): Promise<Event> {
  const { id, ...props } = event;
  return patch<Event>("/me/events/" + id, props, { headers: timeZoneHeaders(timeZone) });
}

export async function deleteEvent(eventId: string): Promise<void> {
  return del("/me/events/" + eventId);
}

export async function cancelEvent(eventId: string, comment?: string): Promise<void> {
  await post(`/me/events/${eventId}/cancel`, { comment: comment || "" });
}

export async function forwardEvent(eventId: string, recipients: string[], comment?: string): Promise<void> {
  await post(`/me/events/${eventId}/forward`, {
    toRecipients: recipients.map(address => ({ emailAddress: { address } })),
    comment: comment || "",
  });
}

export type RespondOptions = {
  comment?: string;
  sendResponse?: boolean;
  proposedNewTime?: { start: { dateTime: string; timeZone: string }; end: { dateTime: string; timeZone: string } };
};

export async function respondToEvent(eventId: string, response: EventReponseType, options: RespondOptions = {}): Promise<void> {
  await post(`/me/events/${eventId}/${response}`, {
    comment: options.comment || "",
    sendResponse: options.sendResponse !== false,
    ...(options.proposedNewTime ? { proposedNewTime: options.proposedNewTime } : {}),
  });
}

export async function getEventFromEventMessage(eventMsgId: string) {
  return get<any>(`/me/messages/${eventMsgId}`, { expand: "microsoft.graph.eventMessage/event" });
}

export async function uploadAttachment(eventId: string, attachment: Attachment): Promise<Attachment> {
  return post<Attachment>(`/me/events/${eventId}/attachments`, attachment);
}

// Over 3 MB needs an upload session (150 MB max)
export const SMALL_ATTACHMENT_LIMIT = 3 * 1024 * 1024;
export const MAX_ATTACHMENT_SIZE = 150 * 1024 * 1024;
const UPLOAD_CHUNK = 4 * 1024 * 1024;

export async function addEventFileAttachment(eventId: string, file: File): Promise<Attachment> {
  if (file.size > MAX_ATTACHMENT_SIZE) throw new Error("The file is too large");
  const contentType = file.type || "application/octet-stream";
  if (file.size <= SMALL_ATTACHMENT_LIMIT) {
    return uploadAttachment(eventId, {
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: file.name,
      contentType,
      contentBytes: (await fileToBase64(file)).split("base64,")[1],
    } as Attachment);
  }
  const session = await post<{ uploadUrl: string }>(`/me/events/${eventId}/attachments/createUploadSession`, {
    AttachmentItem: { attachmentType: "file", name: file.name, size: file.size, contentType },
  });
  try {
    for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK) {
      const end = Math.min(offset + UPLOAD_CHUNK, file.size);
      // Pre-authenticated URL: no Authorization header
      const response = await fetch(session.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${offset}-${end - 1}/${file.size}` },
        body: file.slice(offset, end),
      });
      if (!response.ok) throw new Error(`Upload failed with status ${response.status}`);
    }
  } catch (err) {
    await fetch(session.uploadUrl, { method: "DELETE" }).catch(() => undefined);
    throw err;
  }
  return { name: file.name, size: file.size, contentType };
}

// Attaches a file that was read from another event
export async function copyFileAttachment(eventId: string, attachment: FileAttachment): Promise<Attachment> {
  const { name, contentType, contentBytes, contentId, isInline } = attachment;
  const bytes = atob(contentBytes || "");
  if (bytes.length <= SMALL_ATTACHMENT_LIMIT) {
    return uploadAttachment(eventId, { "@odata.type": "#microsoft.graph.fileAttachment", name, contentType, contentBytes, contentId, isInline } as Attachment);
  }
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
  return addEventFileAttachment(eventId, new File([buffer], name || "attachment", { type: contentType || "application/octet-stream" }));
}

export async function getEventAttachmentContent(eventId: string, attachmentId: string): Promise<FileAttachment> {
  return get<FileAttachment>(`/me/events/${eventId}/attachments/${attachmentId}`);
}

export async function deleteEventAttachment(eventId: string, attachmentId: string): Promise<void> {
  return del(`/me/events/${eventId}/attachments/${attachmentId}`);
}

export const CALENDAR_SELECT = [
  "id", "name", "color", "hexColor", "isDefaultCalendar", "canEdit", "canShare", "canViewPrivateItems", "owner", "isRemovable", "changeKey",
  "allowedOnlineMeetingProviders", "defaultOnlineMeetingProvider",
];

export async function getUserCalendars(): Promise<Calendar[]> {
  return getAll<Calendar>("/me/calendars", { select: CALENDAR_SELECT, top: 100 });
}

export async function getCalendarGroups(): Promise<CalendarGroup[]> {
  return getAll<CalendarGroup>("/me/calendarGroups", { select: ["id", "name"], top: 100 });
}

export async function getCalendarGroupCalendarIds(groupId: string): Promise<string[]> {
  const calendars = await getAll<Calendar>(`/me/calendarGroups/${groupId}/calendars`, { select: ["id"], top: 100 });
  return calendars.map(c => c.id!);
}

export async function createCalendarGroup(name: string): Promise<CalendarGroup> {
  return post<CalendarGroup>("/me/calendarGroups", { name });
}

export async function patchCalendarGroup(groupId: string, name: string): Promise<CalendarGroup> {
  return patch<CalendarGroup>(`/me/calendarGroups/${groupId}`, { name });
}

export async function deleteCalendarGroup(groupId: string): Promise<void> {
  return del(`/me/calendarGroups/${groupId}`);
}

export async function patchUserCalendar(id?: string, calendar?: string | Partial<Calendar>): Promise<Calendar> {
  const body = typeof calendar === "string" ? { name: calendar } : calendar;
  return patch<Calendar>(`/me/calendars/${id}`, body);
}

export async function createUserCalendar(calendarName: string | Partial<Calendar>, groupId?: string): Promise<Calendar> {
  const body = typeof calendarName === "string" ? { name: calendarName } : calendarName;
  return post<Calendar>(groupId ? `/me/calendarGroups/${groupId}/calendars` : "/me/calendars", body);
}

export async function deleteUserCalendar(id?: string): Promise<void> {
  return del(`/me/calendars/${id}`);
}

export async function getCalendarPermissions(calendarId: string): Promise<CalendarPermission[]> {
  return getAll<CalendarPermission>(`/me/calendars/${calendarId}/calendarPermissions`);
}

export async function createCalendarPermission(calendarId: string, permission: CalendarPermission): Promise<CalendarPermission> {
  return post<CalendarPermission>(`/me/calendars/${calendarId}/calendarPermissions`, permission);
}

export async function updateCalendarPermission(calendarId: string, permissionId: string, role: string): Promise<CalendarPermission> {
  return patch<CalendarPermission>(`/me/calendars/${calendarId}/calendarPermissions/${permissionId}`, { role });
}

export async function deleteCalendarPermission(calendarId: string, permissionId: string): Promise<void> {
  return del(`/me/calendars/${calendarId}/calendarPermissions/${permissionId}`);
}

export async function getSchedule(addresses: string[], start: string, end: string, timeZone: string, interval = 30): Promise<ScheduleInformation[]> {
  const response = await post<{ value: ScheduleInformation[] }>("/me/calendar/getSchedule", {
    schedules: addresses,
    startTime: { dateTime: start, timeZone },
    endTime: { dateTime: end, timeZone },
    availabilityViewInterval: interval,
  }, { headers: { Prefer: `outlook.timezone="${timeZone}"` } });
  return response.value;
}
