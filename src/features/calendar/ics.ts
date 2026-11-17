// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { DateTimeTimeZone, DayOfWeek, Event, PatternedRecurrence, WeekIndex } from "microsoft-graph";
import { browserTimeZone, dayjs, ianaTimeZone } from "./dates";

type IcsProperty = { name: string; params: Record<string, string>; value: string };

type IcsDate = { wall: string; timeZone: string; allDay: boolean };

export type IcsImport = {
  events: Event[];
  // Entries that Graph cannot take: cancelled ones, changed occurrences of a series, unsupported repeat rules
  skipped: number;
};

const WALL_CLOCK = "YYYY-MM-DDTHH:mm:ss";
const ICS_DAYS: Record<string, DayOfWeek> = { MO: "monday", TU: "tuesday", WE: "wednesday", TH: "thursday", FR: "friday", SA: "saturday", SU: "sunday" };
const WEEKDAY_NAMES: DayOfWeek[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ICS_INDEX: Record<string, WeekIndex> = { "1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last" };

// Long lines continue on the next one, which then starts with a space or tab
const unfold = (text: string): string[] => text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter(Boolean);

const unescapeText = (value: string): string => value.replace(/\\([nN,;\\])/g, (_m, c: string) => c === "n" || c === "N" ? "\n" : c);

// Splits at separators that are not escaped
function splitList(value: string, separator = ","): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && i + 1 < value.length) current += value[i] + value[++i];
    else if (value[i] === separator) { parts.push(current); current = ""; }
    else current += value[i];
  }
  parts.push(current);
  return parts;
}

export function parseIcsLine(line: string): IcsProperty | undefined {
  // Parameter values may be quoted and then contain the colon
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\"") quoted = !quoted;
    else if (line[i] === ":" && !quoted) { colon = i; break; }
  }
  if (colon < 1) return undefined;
  const [name, ...rawParams] = line.slice(0, colon).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const params: Record<string, string> = {};
  rawParams.forEach(p => {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  });
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

function parseDate(prop: IcsProperty | undefined): IcsDate | undefined {
  const match = prop?.value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!prop || !match) return undefined;
  const [, y, m, d, h, min, s, z] = match;
  if (h === undefined) return { wall: `${y}-${m}-${d}T00:00:00`, timeZone: browserTimeZone(), allDay: true };
  const wall = `${y}-${m}-${d}T${h}:${min}:${s || "00"}`;
  if (z) return { wall, timeZone: "UTC", allDay: false };
  // Times without a known zone are meant as local time
  return { wall, timeZone: ianaTimeZone(prop.params.TZID) || browserTimeZone(), allDay: false };
}

// "P1DT2H30M" in minutes
export function icsDurationMinutes(value: string): number | undefined {
  const match = value.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) return undefined;
  const [, sign, w, d, h, m, s] = match;
  const minutes = Number(w || 0) * 10080 + Number(d || 0) * 1440 + Number(h || 0) * 60 + Number(m || 0) + Math.round(Number(s || 0) / 60);
  return sign === "-" ? -minutes : minutes;
}

const addMinutes = (wall: string, minutes: number): string => dayjs.utc(wall).add(minutes, "minute").format(WALL_CLOCK);

// undefined when Graph has no pattern for the rule
export function icsRecurrence(rule: string, start: IcsDate): PatternedRecurrence | undefined {
  const parts: Record<string, string> = {};
  rule.split(";").forEach(p => {
    const [key, value] = p.split("=");
    if (key && value) parts[key.trim().toUpperCase()] = value.trim().toUpperCase();
  });
  const supported = ["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"];
  if (Object.keys(parts).some(key => !supported.includes(key))) return undefined;
  const first = dayjs.utc(start.wall);
  const interval = Number(parts.INTERVAL || 1);
  if (!Number.isInteger(interval) || interval < 1) return undefined;

  const byDay = (parts.BYDAY ? parts.BYDAY.split(",") : []).map(d => d.match(/^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/));
  if (byDay.some(d => !d)) return undefined;
  const days = byDay.map(d => ICS_DAYS[d![2]]);
  const ordinals = [...new Set(byDay.map(d => d![1]).filter(Boolean).map(o => String(Number(o))))];
  const position = parts.BYSETPOS || ordinals[0];
  if (ordinals.length > 1 || (parts.BYSETPOS && ordinals.length) || (position && !ICS_INDEX[position])) return undefined;
  const monthDays = parts.BYMONTHDAY ? parts.BYMONTHDAY.split(",").map(Number) : [];
  const months = parts.BYMONTH ? parts.BYMONTH.split(",").map(Number) : [];
  if (monthDays.length > 1 || months.length > 1 || monthDays.some(d => !(d >= 1 && d <= 31)) || months.some(m => !(m >= 1 && m <= 12))) return undefined;
  const relative = days.length > 0 && Boolean(position);
  // Weekdays without a position only work for weekly rules
  if (days.length && !relative && parts.FREQ !== "WEEKLY" && parts.FREQ !== "DAILY") return undefined;
  if (relative && monthDays.length) return undefined;

  let pattern: PatternedRecurrence["pattern"];
  switch (parts.FREQ) {
  case "DAILY":
    if (months.length || monthDays.length || position) return undefined;
    // "Every weekday" is a daily rule limited to some days
    if (days.length && interval !== 1) return undefined;
    pattern = days.length ? { type: "weekly", interval: 1, daysOfWeek: days, firstDayOfWeek: ICS_DAYS[parts.WKST] || "monday" } : { type: "daily", interval };
    break;
  case "WEEKLY":
    if (months.length || monthDays.length || position) return undefined;
    pattern = { type: "weekly", interval, daysOfWeek: days.length ? days : [WEEKDAY_NAMES[first.day()]], firstDayOfWeek: ICS_DAYS[parts.WKST] || "monday" };
    break;
  case "MONTHLY":
    if (months.length) return undefined;
    pattern = relative
      ? { type: "relativeMonthly", interval, daysOfWeek: days, index: ICS_INDEX[position] }
      : { type: "absoluteMonthly", interval, dayOfMonth: monthDays[0] || first.date() };
    break;
  case "YEARLY":
    pattern = relative
      ? { type: "relativeYearly", interval, daysOfWeek: days, index: ICS_INDEX[position], month: months[0] || first.month() + 1 }
      : { type: "absoluteYearly", interval, dayOfMonth: monthDays[0] || first.date(), month: months[0] || first.month() + 1 };
    break;
  default:
    return undefined;
  }

  const startDate = first.format("YYYY-MM-DD");
  const zone = { recurrenceTimeZone: start.timeZone };
  if (parts.COUNT) {
    const count = Number(parts.COUNT);
    if (!Number.isInteger(count) || count < 1) return undefined;
    return { pattern, range: { type: "numbered", startDate, numberOfOccurrences: count, ...zone } };
  }
  if (parts.UNTIL) {
    const until = parts.UNTIL.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!until) return undefined;
    const [, y, m, d, h, min, , z] = until;
    // A UTC end can fall on another day in the zone of the series
    const endDate = z && h !== undefined && start.timeZone !== "UTC"
      ? dayjs.utc(`${y}-${m}-${d}T${h}:${min}:00`).tz(start.timeZone).format("YYYY-MM-DD")
      : `${y}-${m}-${d}`;
    if (endDate < startDate) return undefined;
    return { pattern, range: { type: "endDate", startDate, endDate, ...zone } };
  }
  return { pattern, range: { type: "noEnd", startDate, ...zone } };
}

function toEvent(props: IcsProperty[], alarms: IcsProperty[][]): Event | undefined {
  const prop = (name: string) => props.find(p => p.name === name);
  const start = parseDate(prop("DTSTART"));
  if (!start) return undefined;
  if (prop("STATUS")?.value.trim().toUpperCase() === "CANCELLED" || prop("RECURRENCE-ID")) return undefined;

  let end = parseDate(prop("DTEND"));
  // Mixed date and time values make no valid event
  if (end && end.allDay !== start.allDay) end = undefined;
  if (!end) {
    const minutes = icsDurationMinutes(prop("DURATION")?.value || "");
    end = { ...start, wall: addMinutes(start.wall, minutes && minutes > 0 ? minutes : start.allDay ? 1440 : 0) };
  }
  if (start.allDay && end.wall <= start.wall) end = { ...start, wall: addMinutes(start.wall, 1440) };

  const graphDate = (date: IcsDate): DateTimeTimeZone => ({ dateTime: date.wall, timeZone: date.timeZone });
  // Attendees are left out on purpose, creating the event would invite them again
  const event: Event = {
    subject: unescapeText(prop("SUMMARY")?.value || ""),
    start: graphDate(start),
    end: graphDate(end),
    isAllDay: start.allDay,
    isReminderOn: false,
  };
  const description = prop("DESCRIPTION")?.value;
  if (description) event.body = { contentType: "text", content: unescapeText(description) };
  const location = prop("LOCATION")?.value;
  if (location) event.location = { displayName: unescapeText(location) };
  const categories = props.filter(p => p.name === "CATEGORIES").flatMap(p => splitList(p.value)).map(c => unescapeText(c).trim()).filter(Boolean);
  if (categories.length) event.categories = [...new Set(categories)];
  if (prop("TRANSP")?.value.trim().toUpperCase() === "TRANSPARENT") event.showAs = "free";
  const visibility = prop("CLASS")?.value.trim().toUpperCase();
  if (visibility === "PRIVATE" || visibility === "CONFIDENTIAL") event.sensitivity = "private";

  // Only alarms relative to the start can be kept
  const triggers = alarms
    .map(alarm => alarm.find(p => p.name === "TRIGGER"))
    .filter(trigger => trigger && (trigger.params.RELATED || "START").toUpperCase() === "START")
    .map(trigger => icsDurationMinutes(trigger!.value))
    .filter((minutes): minutes is number => minutes !== undefined && minutes <= 0);
  if (triggers.length) {
    event.isReminderOn = true;
    event.reminderMinutesBeforeStart = Math.abs(Math.max(...triggers));
  }

  const rule = prop("RRULE")?.value;
  if (rule) {
    const recurrence = icsRecurrence(rule, start);
    if (!recurrence) return undefined;
    event.recurrence = recurrence;
  }
  return event;
}

export function parseIcs(text: string): IcsImport {
  const result: IcsImport = { events: [], skipped: 0 };
  const stack: string[] = [];
  let props: IcsProperty[] = [];
  let alarms: IcsProperty[][] = [];
  unfold(text).forEach(line => {
    const prop = parseIcsLine(line);
    if (!prop) return;
    const value = prop.value.trim().toUpperCase();
    if (prop.name === "BEGIN") {
      stack.push(value);
      if (value === "VEVENT") { props = []; alarms = []; }
      if (value === "VALARM") alarms.push([]);
      return;
    }
    if (prop.name === "END") {
      if (value === "VEVENT" && stack.includes("VEVENT")) {
        const event = toEvent(props, alarms);
        if (event) result.events.push(event);
        else result.skipped++;
      }
      const at = stack.lastIndexOf(value);
      if (at >= 0) stack.length = at;
      return;
    }
    const current = stack[stack.length - 1];
    if (current === "VEVENT") props.push(prop);
    else if (current === "VALARM" && stack.includes("VEVENT")) alarms[alarms.length - 1]?.push(prop);
  });
  return result;
}
