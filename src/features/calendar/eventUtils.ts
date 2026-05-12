// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Attendee, Calendar, CalendarPermission, CalendarRoleType, DayOfWeek, Event, OnlineMeetingProviderType, PatternedRecurrence, Recipient, WeekIndex, WorkingHours } from "microsoft-graph";
import { browserTimeZone, dateToGraphDate, dayjs, Dayjs, graphDateToDate, graphEventRange, ianaTimeZone } from "./dates";
import { isSharedCalendarId } from "./prefs";
import { toDayjsPattern } from "../settings/formats";
import { parseTimeOfDay } from "../settings/workingHours";
import { FREEBUSY_TYPES, REMINDER_OPTIONS } from "../../constants";
import type { CalendarPrefs } from "./types";

export const WEEKDAYS: DayOfWeek[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
export const WEEK_INDEX: WeekIndex[] = ["first", "second", "third", "fourth", "last"];

export const weekdayOf = (d: Dayjs): DayOfWeek => WEEKDAYS[(d.day() + 6) % 7];

// The week start preference (0 Sunday, 1 Monday, 6 Saturday) as Graph names it
export const weekStartDay = (weekStartsOn: number): DayOfWeek => WEEKDAYS[(weekStartsOn + 6) % 7];

// The seven weekdays in the order of a week that starts with the given one
export function weekdaysFrom(first: DayOfWeek): DayOfWeek[] {
  const at = Math.max(WEEKDAYS.indexOf(first), 0);
  return [...WEEKDAYS.slice(at), ...WEEKDAYS.slice(0, at)];
}

// The fourth weekday of a month can also be its last one; preferLast picks that reading
export function weekIndexOf(d: Dayjs, preferLast = false): WeekIndex {
  const nth = Math.ceil(d.date() / 7);
  if (nth >= 5 || (preferLast && d.add(7, "day").month() !== d.month())) return "last";
  return WEEK_INDEX[nth - 1];
}

// Graph's all-day end is exclusive, the editor shows the last day
export function toInclusiveAllDayEnd(start: Dayjs, graphEnd: Dayjs): Dayjs {
  const first = start.startOf("day");
  const last = graphEnd.isSame(graphEnd.startOf("day")) ? graphEnd.subtract(1, "day") : graphEnd.startOf("day");
  return last.isBefore(first) ? first : last;
}

export const toExclusiveAllDayEnd = (inclusiveEnd: Dayjs): Dayjs => inclusiveEnd.startOf("day").add(1, "day");

export function isAllDaySelection(view: string, slot: { start: Date; end: Date; slots: Date[]; action: string }): boolean {
  const start = dayjs(slot.start);
  const end = dayjs(slot.end);
  if (!start.isSame(start.startOf("day")) || !end.isSame(end.startOf("day"))) return false;
  if (view === "month") return slot.slots.length > 1;
  // Time grid selections yield one slot per time step, all-day row selections one per day
  return end.diff(start, "day") === slot.slots.length;
}

// Graph requires range.startDate to match the event start.
// With the previous start, a pattern only follows when the date really moved.
export function alignRecurrence(recurrence: PatternedRecurrence, start: Dayjs, previous?: Dayjs): PatternedRecurrence {
  if (previous?.isSame(start, "day")) return recurrence;
  const pattern = { ...recurrence.pattern };
  // "Last weekday" and similar sets describe no single date and stay as they are
  const singleDay = (pattern.daysOfWeek?.length || 0) <= 1;
  switch (pattern.type) {
  case "absoluteMonthly":
    pattern.dayOfMonth = start.date();
    break;
  case "absoluteYearly":
    pattern.dayOfMonth = start.date();
    pattern.month = start.month() + 1;
    break;
  case "relativeMonthly":
  case "relativeYearly":
    if (singleDay) {
      pattern.daysOfWeek = [weekdayOf(start)];
      pattern.index = weekIndexOf(start, pattern.index === "last");
    }
    if (pattern.type === "relativeYearly") pattern.month = start.month() + 1;
    break;
  case "weekly": {
    const day = weekdayOf(start);
    const days = pattern.daysOfWeek || [];
    // A single day moves along, several days only gain the new one
    if (days.length <= 1) pattern.daysOfWeek = [day];
    else if (!days.includes(day)) pattern.daysOfWeek = WEEKDAYS.filter(d => d === day || days.includes(d));
    break;
  }
  }
  const range = { ...recurrence.range, startDate: start.format("YYYY-MM-DD") };
  if (range.type === "endDate" && range.endDate && range.endDate < range.startDate) range.endDate = range.startDate;
  return { pattern, range };
}

// The end follows a moved start: by whole days for all-day events, a DST change must not eat one
export function shiftEnd(start: Dayjs, end: Dayjs, newStart: Dayjs, allDay: boolean): Dayjs {
  if (allDay) return newStart.startOf("day").add(Math.max(end.startOf("day").diff(start.startOf("day"), "day"), 0), "day");
  return newStart.add(Math.max(end.diff(start, "minute"), 15), "minute");
}

// Back from all-day to the times the event had before, on the days it has now
export function restoreTimes(start: Dayjs, end: Dayjs, timed: { start: Dayjs; end: Dayjs }): { start: Dayjs; end: Dayjs } {
  const at = (day: Dayjs, time: Dayjs) => day.startOf("day").hour(time.hour()).minute(time.minute());
  const s = at(start, timed.start);
  const e = at(end, timed.end);
  // An end at midnight belongs to the day after the last one shown
  return { start: s, end: e.isAfter(s) ? e : s.add(Math.max(timed.end.diff(timed.start, "minute"), 15), "minute") };
}

// Required and optional people as attendees; rooms and equipment stay what they were
export function attendeeList(required: Recipient[], optional: Recipient[], saved: Attendee[] = []): Attendee[] {
  const resources = new Set(saved.filter(a => a.type === "resource").map(a => (a.emailAddress?.address || "").toLowerCase()));
  return [
    ...required.map(a => ({ emailAddress: a.emailAddress, type: resources.has((a.emailAddress?.address || "").toLowerCase()) ? "resource" as const : "required" as const })),
    ...optional.map(a => ({ emailAddress: a.emailAddress, type: "optional" as const })),
  ];
}

// Sent together, Graph rejects or misreads one without the others
const LINKED_FIELDS: Array<Array<keyof Event>> = [["start", "end", "isAllDay"], ["isOnlineMeeting", "onlineMeetingProvider"]];

// The properties of current that differ from saved, for a minimal PATCH
export function eventChanges(saved: Event, current: Event): Event {
  const differs = (key: keyof Event) => JSON.stringify(saved[key] ?? null) !== JSON.stringify(current[key] ?? null);
  const keys = new Set((Object.keys({ ...saved, ...current }) as Array<keyof Event>).filter(differs));
  LINKED_FIELDS.forEach(group => {
    if (group.some(key => keys.has(key))) group.forEach(key => keys.add(key));
  });
  const changes: Record<string, unknown> = {};
  // null clears a value on PATCH, undefined would be dropped
  keys.forEach(key => { changes[key] = current[key] ?? null; });
  return changes as Event;
}

// Personal mailboxes offer no provider at all
export function onlineMeetingProviderOf(calendar?: Calendar): OnlineMeetingProviderType | undefined {
  const allowed = (calendar?.allowedOnlineMeetingProviders || []).filter(p => p !== "unknown");
  const preferred = calendar?.defaultOnlineMeetingProvider;
  return allowed.find(p => p === preferred) || allowed[0];
}

// Fires at 6:00 on the day before, like Outlook
export const ALL_DAY_REMINDER = 18 * 60;

// The presets plus the event's own value, so the select never renders blank
export function reminderValues(current: number): number[] {
  return [...new Set([...REMINDER_OPTIONS.map(o => o.value), current])].sort((a, b) => a - b);
}

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("1 minute")
// t("{{n}} minutes")
// t("{{n}} hours")
// t("{{n}} days")
// t("{{n}} weeks")
export function reminderLabel(minutes: number, t: (key: string, options?: Record<string, unknown>) => string): string {
  const preset = REMINDER_OPTIONS.find(o => o.value === minutes);
  if (preset) return t(preset.label);
  if (minutes === 1) return t("1 minute");
  if (minutes % 10080 === 0) return t("{{n}} weeks", { n: minutes / 10080 });
  if (minutes % 1440 === 0) return t("{{n}} days", { n: minutes / 1440 });
  if (minutes % 60 === 0) return t("{{n}} hours", { n: minutes / 60 });
  return t("{{n}} minutes", { n: minutes });
}

// t("Unknown")
export function showAsOptions(current?: string | null): Array<{ label: string; value: string }> {
  return !current || FREEBUSY_TYPES.some(o => o.value === current) ? FREEBUSY_TYPES : [...FREEBUSY_TYPES, { label: "Unknown", value: current }];
}

export function safeHttpUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function sameDomain(a?: string | null, b?: string | null): boolean {
  const domain = (x?: string | null) => x?.trim().toLowerCase().split("@")[1] || "";
  return Boolean(domain(a)) && domain(a) === domain(b);
}

export function availabilityRanges(view: string): Array<{ from: number; to: number; code: string }> {
  const ranges: Array<{ from: number; to: number; code: string }> = [];
  for (let i = 0; i < view.length; i++) {
    const code = view[i];
    if (code === "0") continue;
    const last = ranges[ranges.length - 1];
    if (last && last.code === code && last.to === i) last.to = i + 1;
    else ranges.push({ from: i, to: i + 1, code });
  }
  return ranges;
}

// The mailboxes of the availability grid: the own one first, every address once
export function scheduleAddresses(own: string | null | undefined, attendees: Recipient[]): string[] {
  const all = [own, ...attendees.map(a => a.emailAddress?.address)].map(a => (a || "").trim().toLowerCase()).filter(Boolean);
  return [...new Set(all)];
}

// Organizer and attendees without rooms and the own mailbox, every address once
export function replyAllAddresses(event: Event, own?: string | null): string[] {
  const seen = new Set([(own || "").trim().toLowerCase()]);
  const people = [event.organizer, ...(event.attendees || []).filter(a => a.type !== "resource")];
  return people.map(p => (p?.emailAddress?.address || "").trim()).filter(address => {
    const key = address.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const AVAILABILITY_INTERVAL = 30;

// The part of the start day the availability grid shows: the working hours, widened to hold the event
export function availabilityWindow(start: Dayjs, end: Dayjs, workDayStart: number, workDayEnd: number): { from: Dayjs; slots: number } {
  const day = start.startOf("day");
  const nextDay = day.add(1, "day");
  const fromHour = Math.max(0, Math.min(workDayStart, start.hour() - 1));
  const endsToday = end.isBefore(nextDay);
  const endHour = endsToday ? Math.ceil((end.hour() * 60 + end.minute()) / 60) + 1 : 24;
  const toHour = Math.min(24, Math.max(workDayEnd, endHour, fromHour + 1));
  return { from: day.hour(fromHour), slots: (toHour - fromHour) * 60 / AVAILABILITY_INTERVAL };
}

// The selected time in slots of the window, never outside of it
export function availabilitySelection(window: { from: Dayjs; slots: number }, start: Dayjs, end: Dayjs): { from: number; to: number } {
  const slot = (d: Dayjs) => Math.min(window.slots, Math.max(0, d.diff(window.from, "minute") / AVAILABILITY_INTERVAL));
  const from = slot(start);
  return { from, to: Math.max(from, slot(end)) };
}

// Graph's availability codes; where events overlap the higher one wins
const SHOW_AS_CODES: Record<string, string> = { free: "0", workingElsewhere: "4", tentative: "1", busy: "2", oof: "3" };
const CODE_RANK = ["0", "4", "1", "2", "3"];

// Whether a refused free/busy lookup is one the account will never get.
// Anything else is about that one request, such as an address the server does not take.
export function refusesLookups(err: unknown, personal: boolean): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== "number") return false;
  // Throttling and outages pass
  return status === 403 || (personal && status >= 400 && status < 500 && status !== 429);
}

// An availability view like getSchedule returns it, built from the events of a calendar
export function availabilityFromEvents(events: Array<Pick<Event, "showAs" | "isCancelled"> & { start: Date; end: Date }>, window: { from: Dayjs; slots: number }): string {
  const view: string[] = Array(window.slots).fill("0");
  events.forEach(event => {
    const code = SHOW_AS_CODES[event.showAs || "busy"] || "2";
    if (event.isCancelled || code === "0") return;
    const from = Math.max(0, Math.floor(dayjs(event.start).diff(window.from, "minute") / AVAILABILITY_INTERVAL));
    const to = Math.min(window.slots, Math.ceil(dayjs(event.end).diff(window.from, "minute") / AVAILABILITY_INTERVAL));
    for (let i = from; i < to; i++) {
      if (CODE_RANK.indexOf(code) > CODE_RANK.indexOf(view[i])) view[i] = code;
    }
  });
  return view.join("");
}

// The day of an occurrence as the series counts it, in the zone of the series
export function occurrenceDate(occurrence: Event, master: Event): string {
  const zone = ianaTimeZone(master.recurrence?.range?.recurrenceTimeZone) || ianaTimeZone(master.originalStartTimeZone) || browserTimeZone();
  // A moved exception still takes the place of its original day
  const original = (occurrence as Event & { originalStart?: string | null }).originalStart;
  const moment = original ? dayjs(original) : dayjs(graphDateToDate(occurrence.start));
  return occurrence.isAllDay && !original ? moment.format("YYYY-MM-DD") : moment.tz(zone).format("YYYY-MM-DD");
}

// The series up to the day before the given occurrence, null when nothing would be left of it
export function truncateRecurrence(recurrence: PatternedRecurrence, occurrenceDate: string): PatternedRecurrence | null {
  const startDate = recurrence.range?.startDate;
  if (!startDate || occurrenceDate <= startDate) return null;
  const endDate = dayjs(occurrenceDate).subtract(1, "day").format("YYYY-MM-DD");
  const range = { ...recurrence.range, type: "endDate" as const, startDate, endDate };
  delete range.numberOfOccurrences;
  return { pattern: recurrence.pattern, range };
}

// How many occurrences the pattern has before the given day of an occurrence, deleted ones included
export function occurrencesBefore(recurrence: PatternedRecurrence, occurrenceDate: string): number {
  const pattern = recurrence.pattern;
  const startDate = recurrence.range?.startDate;
  if (!pattern || !startDate || occurrenceDate <= startDate) return 0;
  // UTC, a DST change must not shorten a day
  const start = dayjs.utc(startDate);
  const day = dayjs.utc(occurrenceDate);
  const interval = Math.max(pattern.interval || 1, 1);
  switch (pattern.type) {
  case "daily": return Math.floor(day.diff(start, "day") / interval);
  case "weekly": {
    const firstDay = (WEEKDAYS.indexOf(pattern.firstDayOfWeek || "sunday") + 1) % 7;
    const firstWeek = start.subtract((start.day() - firstDay + 7) % 7, "day");
    const days = pattern.daysOfWeek?.length ? pattern.daysOfWeek : [weekdayOf(start)];
    let count = 0;
    for (let week = firstWeek; week.isBefore(day); week = week.add(interval, "week")) {
      for (const name of days) {
        const date = week.add((WEEKDAYS.indexOf(name) + 1 - firstDay + 7) % 7, "day");
        if (!date.isBefore(start) && date.isBefore(day)) count++;
      }
    }
    return count;
  }
  case "absoluteMonthly":
  case "relativeMonthly": return Math.floor(((day.year() - start.year()) * 12 + day.month() - start.month()) / interval);
  default: return Math.floor((day.year() - start.year()) / interval);
  }
}

// The rest of a series from the given occurrence on; before counts the occurrences that stay behind
export function followingRecurrence(recurrence: PatternedRecurrence, start: Dayjs, before = 0): PatternedRecurrence {
  const range = { ...recurrence.range };
  if (range.type === "numbered") range.numberOfOccurrences = Math.max(1, (range.numberOfOccurrences || 1) - before);
  return alignRecurrence({ pattern: recurrence.pattern, range }, start);
}

export const isWritableCalendar = (calendar: Calendar) => Boolean(calendar.id) && !isSharedCalendarId(calendar.id) && calendar.canEdit !== false;

// Organizers cancel, attendees decline, like Outlook
export function deleteModeFor(event: Event, hasAttendees = (event.attendees?.length || 0) > 0): "cancel" | "decline" | "delete" {
  if (event.isOrganizer !== false) return hasAttendees ? "cancel" : "delete";
  // Nothing is left to decline once the organizer cancelled, and nothing to answer when no response is wanted
  if (event.isCancelled || event.responseRequested === false) return "delete";
  return event.responseStatus?.response === "declined" ? "delete" : "decline";
}

export const ATTENDEE_FIELDS = ["isReminderOn", "reminderMinutesBeforeStart", "showAs", "categories", "sensitivity"] as const;

export function attendeePatch(event: Event): Event {
  const result: Event = {};
  ATTENDEE_FIELDS.forEach(key => {
    if (event[key] !== undefined) (result as Record<string, unknown>)[key] = event[key];
  });
  return result;
}

// The time format of the mailbox, the locale's default without one
export const timePattern = (timeFormat?: string | null): string => timeFormat ? toDayjsPattern(timeFormat) : "LT";

// Minutes of the day in browser time; start > end when the hours wrap around midnight
export type WorkingTime = { days: number[]; start: number; end: number };

// Mailbox working hours win over the local preferences, shifted from their zone to the browser's
export function workingTime(hours: WorkingHours | null | undefined, prefs: Pick<CalendarPrefs, "workDays" | "workDayStart" | "workDayEnd">, reference: Date = new Date()): WorkingTime {
  const fallback = { days: prefs.workDays, start: prefs.workDayStart * 60, end: prefs.workDayEnd * 60 };
  const start = parseTimeOfDay(hours?.startTime);
  const end = parseTimeOfDay(hours?.endTime);
  if (!hours?.daysOfWeek?.length || start === null || end === null || start === end) return fallback;
  const days = hours.daysOfWeek.map(d => (WEEKDAYS.indexOf(d) + 1) % 7).sort((a, b) => a - b);
  const zone = ianaTimeZone(hours.timeZone?.name);
  if (!zone) return { days, start, end };
  const day = dayjs(reference).format("YYYY-MM-DD");
  const local = (minutes: number) => {
    const d = dayjs(dayjs.tz(`${day}T00:00:00`, zone).add(minutes, "minute").toDate());
    return d.hour() * 60 + d.minute();
  };
  return { days, start: local(start), end: local(end) || 24 * 60 };
}

export function isWorkingTime(working: WorkingTime, date: Date): boolean {
  const d = dayjs(date);
  if (!working.days.includes(d.day())) return false;
  const minutes = d.hour() * 60 + d.minute();
  return working.start <= working.end ? minutes >= working.start && minutes < working.end : minutes >= working.start || minutes < working.end;
}

export function matchesSearch(event: Event, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [event.subject, event.location?.displayName, event.bodyPreview, event.organizer?.emailAddress?.name]
    .some(value => (value || "").toLowerCase().includes(q));
}

// Only plain events can be copied to another calendar without losing anything
export function isMovableEvent(event: Event, hasAttendees = (event.attendees?.length || 0) > 0): boolean {
  return Boolean(event.id) && event.isOrganizer !== false && !hasAttendees && !event.isCancelled && !event.isOnlineMeeting &&
    event.type === "singleInstance" && !event.recurrence && !event.seriesMasterId;
}

// POST takes no null values, they only mean something on PATCH
export function withoutNulls(event: Event): Event {
  return Object.fromEntries(Object.entries(event).filter(([, value]) => value !== null && value !== undefined)) as Event;
}

// A stand-alone copy: no attendees, no series
export function duplicatePayload(event: Event): Event {
  const copy: Event = {};
  (["subject", "body", "start", "end", "isAllDay", "location", "showAs", "sensitivity", "importance", "categories", "isReminderOn", "reminderMinutesBeforeStart"] as const).forEach(key => {
    if (event[key] !== undefined && event[key] !== null) (copy as Record<string, unknown>)[key] = event[key];
  });
  if (event.isAllDay && event.start && event.end) {
    // Read in another zone than it was created in, the day does not start at
    // midnight. The server only takes whole days.
    const { start, end } = graphEventRange(event);
    copy.start = dateToGraphDate(start, true);
    copy.end = dateToGraphDate(end, true);
  }
  return copy;
}

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Not shared")
// t("Can view when I'm busy")
// t("Can view titles and locations")
// t("Can view all details")
// t("Can edit")
// t("Delegate")
// t("Delegate, can view private events")
// t("Custom")
export const SHARE_ROLES: Array<{ value: CalendarRoleType; label: string }> = [
  { value: "none", label: "Not shared" },
  { value: "freeBusyRead", label: "Can view when I'm busy" },
  { value: "limitedRead", label: "Can view titles and locations" },
  { value: "read", label: "Can view all details" },
  { value: "write", label: "Can edit" },
  { value: "delegateWithoutPrivateEventAccess", label: "Delegate" },
  { value: "delegateWithPrivateEventAccess", label: "Delegate, can view private events" },
  { value: "custom", label: "Custom" },
];

export const INVITE_ROLES = SHARE_ROLES.filter(r => r.value !== "none" && r.value !== "custom");

// Mail domains of personal Microsoft accounts, which belong to no organization
const CONSUMER_DOMAIN = /^(outlook|hotmail|live|msn|windowslive|passport)\.[a-z]{2,3}(\.[a-z]{2})?$/;

export function isConsumerAddress(address?: string | null): boolean {
  return CONSUMER_DOMAIN.test(address?.trim().toLowerCase().split("@")[1] || "");
}

// Delegates need the default calendar of a work mailbox and a colleague; people outside can only read
export function inviteRoles(options: { isDefaultCalendar?: boolean | null; personal: boolean; external: boolean }): Array<{ value: CalendarRoleType; label: string }> {
  const { isDefaultCalendar, personal, external } = options;
  return INVITE_ROLES.filter(r => {
    if (r.value === "write") return personal || !external;
    if (r.value === "delegateWithoutPrivateEventAccess" || r.value === "delegateWithPrivateEventAccess") return !personal && !external && Boolean(isDefaultCalendar);
    return true;
  });
}

// "custom" can be shown but never picked
export function roleOptions(permission: CalendarPermission): Array<{ value: CalendarRoleType; label: string; disabled?: boolean }> {
  const current = permission.role || undefined;
  const allowed = permission.allowedRoles?.length ? permission.allowedRoles : INVITE_ROLES.map(r => r.value);
  const options = SHARE_ROLES
    .filter(r => r.value === current || (allowed.includes(r.value) && r.value !== "custom"))
    .map(r => r.value === "custom" ? { ...r, disabled: true } : r);
  // Unknown roles stay visible instead of rendering an empty select
  if (current && !options.some(r => r.value === current)) options.push({ value: current, label: current, disabled: true });
  return options;
}
