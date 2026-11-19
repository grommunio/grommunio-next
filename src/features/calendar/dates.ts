// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import dayjs, { Dayjs } from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import localizedFormat from "dayjs/plugin/localizedFormat";
import isBetween from "dayjs/plugin/isBetween";
import weekOfYear from "dayjs/plugin/weekOfYear";
import localeData from "dayjs/plugin/localeData";
import minMax from "dayjs/plugin/minMax";
import duration from "dayjs/plugin/duration";
import updateLocale from "dayjs/plugin/updateLocale";
import type { DateTimeTimeZone, Event, NullableOption } from "microsoft-graph";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(localizedFormat);
dayjs.extend(isBetween);
dayjs.extend(weekOfYear);
dayjs.extend(localeData);
dayjs.extend(minMax);
dayjs.extend(duration);
dayjs.extend(updateLocale);

// Graph accepts IANA zones in Prefer: outlook.timezone
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// Windows zone names as Exchange uses them, mapped to their primary IANA zone
const WINDOWS_ZONES: Record<string, string> = {
  "Dateline Standard Time": "Etc/GMT+12",
  "UTC-11": "Etc/GMT+11",
  "Aleutian Standard Time": "America/Adak",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Marquesas Standard Time": "Pacific/Marquesas",
  "Alaskan Standard Time": "America/Anchorage",
  "UTC-09": "Etc/GMT+9",
  "Pacific Standard Time (Mexico)": "America/Tijuana",
  "UTC-08": "Etc/GMT+8",
  "Pacific Standard Time": "America/Los_Angeles",
  "US Mountain Standard Time": "America/Phoenix",
  "Mountain Standard Time (Mexico)": "America/Mazatlan",
  "Mountain Standard Time": "America/Denver",
  "Yukon Standard Time": "America/Whitehorse",
  "Central America Standard Time": "America/Guatemala",
  "Central Standard Time": "America/Chicago",
  "Easter Island Standard Time": "Pacific/Easter",
  "Central Standard Time (Mexico)": "America/Mexico_City",
  "Canada Central Standard Time": "America/Regina",
  "SA Pacific Standard Time": "America/Bogota",
  "Eastern Standard Time (Mexico)": "America/Cancun",
  "Eastern Standard Time": "America/New_York",
  "Haiti Standard Time": "America/Port-au-Prince",
  "Cuba Standard Time": "America/Havana",
  "US Eastern Standard Time": "America/Indiana/Indianapolis",
  "Turks And Caicos Standard Time": "America/Grand_Turk",
  "Paraguay Standard Time": "America/Asuncion",
  "Atlantic Standard Time": "America/Halifax",
  "Venezuela Standard Time": "America/Caracas",
  "Central Brazilian Standard Time": "America/Cuiaba",
  "SA Western Standard Time": "America/La_Paz",
  "Pacific SA Standard Time": "America/Santiago",
  "Newfoundland Standard Time": "America/St_Johns",
  "Tocantins Standard Time": "America/Araguaina",
  "E. South America Standard Time": "America/Sao_Paulo",
  "SA Eastern Standard Time": "America/Cayenne",
  "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "Greenland Standard Time": "America/Nuuk",
  "Montevideo Standard Time": "America/Montevideo",
  "Magallanes Standard Time": "America/Punta_Arenas",
  "Saint Pierre Standard Time": "America/Miquelon",
  "Bahia Standard Time": "America/Bahia",
  "UTC-02": "Etc/GMT+2",
  "Azores Standard Time": "Atlantic/Azores",
  "Cape Verde Standard Time": "Atlantic/Cape_Verde",
  "UTC": "UTC",
  "Coordinated Universal Time": "UTC",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "Sao Tome Standard Time": "Africa/Sao_Tome",
  "Morocco Standard Time": "Africa/Casablanca",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Romance Standard Time": "Europe/Paris",
  "Central European Standard Time": "Europe/Warsaw",
  "W. Central Africa Standard Time": "Africa/Lagos",
  "Jordan Standard Time": "Asia/Amman",
  "GTB Standard Time": "Europe/Bucharest",
  "Middle East Standard Time": "Asia/Beirut",
  "Egypt Standard Time": "Africa/Cairo",
  "E. Europe Standard Time": "Europe/Chisinau",
  "Syria Standard Time": "Asia/Damascus",
  "West Bank Standard Time": "Asia/Hebron",
  "South Africa Standard Time": "Africa/Johannesburg",
  "FLE Standard Time": "Europe/Kiev",
  "Israel Standard Time": "Asia/Jerusalem",
  "South Sudan Standard Time": "Africa/Juba",
  "Kaliningrad Standard Time": "Europe/Kaliningrad",
  "Sudan Standard Time": "Africa/Khartoum",
  "Libya Standard Time": "Africa/Tripoli",
  "Namibia Standard Time": "Africa/Windhoek",
  "Arabic Standard Time": "Asia/Baghdad",
  "Turkey Standard Time": "Europe/Istanbul",
  "Arab Standard Time": "Asia/Riyadh",
  "Belarus Standard Time": "Europe/Minsk",
  "Russian Standard Time": "Europe/Moscow",
  "E. Africa Standard Time": "Africa/Nairobi",
  "Volgograd Standard Time": "Europe/Volgograd",
  "Iran Standard Time": "Asia/Tehran",
  "Arabian Standard Time": "Asia/Dubai",
  "Astrakhan Standard Time": "Europe/Astrakhan",
  "Azerbaijan Standard Time": "Asia/Baku",
  "Russia Time Zone 3": "Europe/Samara",
  "Mauritius Standard Time": "Indian/Mauritius",
  "Saratov Standard Time": "Europe/Saratov",
  "Georgian Standard Time": "Asia/Tbilisi",
  "Caucasus Standard Time": "Asia/Yerevan",
  "Afghanistan Standard Time": "Asia/Kabul",
  "West Asia Standard Time": "Asia/Tashkent",
  "Ekaterinburg Standard Time": "Asia/Yekaterinburg",
  "Pakistan Standard Time": "Asia/Karachi",
  "Qyzylorda Standard Time": "Asia/Qyzylorda",
  "India Standard Time": "Asia/Kolkata",
  "Sri Lanka Standard Time": "Asia/Colombo",
  "Nepal Standard Time": "Asia/Kathmandu",
  "Central Asia Standard Time": "Asia/Almaty",
  "Bangladesh Standard Time": "Asia/Dhaka",
  "Omsk Standard Time": "Asia/Omsk",
  "Myanmar Standard Time": "Asia/Yangon",
  "SE Asia Standard Time": "Asia/Bangkok",
  "Altai Standard Time": "Asia/Barnaul",
  "W. Mongolia Standard Time": "Asia/Hovd",
  "North Asia Standard Time": "Asia/Krasnoyarsk",
  "N. Central Asia Standard Time": "Asia/Novosibirsk",
  "Tomsk Standard Time": "Asia/Tomsk",
  "China Standard Time": "Asia/Shanghai",
  "North Asia East Standard Time": "Asia/Irkutsk",
  "Singapore Standard Time": "Asia/Singapore",
  "W. Australia Standard Time": "Australia/Perth",
  "Taipei Standard Time": "Asia/Taipei",
  "Ulaanbaatar Standard Time": "Asia/Ulaanbaatar",
  "Aus Central W. Standard Time": "Australia/Eucla",
  "Transbaikal Standard Time": "Asia/Chita",
  "Tokyo Standard Time": "Asia/Tokyo",
  "North Korea Standard Time": "Asia/Pyongyang",
  "Korea Standard Time": "Asia/Seoul",
  "Yakutsk Standard Time": "Asia/Yakutsk",
  "Cen. Australia Standard Time": "Australia/Adelaide",
  "AUS Central Standard Time": "Australia/Darwin",
  "E. Australia Standard Time": "Australia/Brisbane",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "West Pacific Standard Time": "Pacific/Port_Moresby",
  "Tasmania Standard Time": "Australia/Hobart",
  "Vladivostok Standard Time": "Asia/Vladivostok",
  "Lord Howe Standard Time": "Australia/Lord_Howe",
  "Bougainville Standard Time": "Pacific/Bougainville",
  "Russia Time Zone 10": "Asia/Srednekolymsk",
  "Magadan Standard Time": "Asia/Magadan",
  "Norfolk Standard Time": "Pacific/Norfolk",
  "Sakhalin Standard Time": "Asia/Sakhalin",
  "Central Pacific Standard Time": "Pacific/Guadalcanal",
  "Russia Time Zone 11": "Asia/Kamchatka",
  "New Zealand Standard Time": "Pacific/Auckland",
  "UTC+12": "Etc/GMT-12",
  "Fiji Standard Time": "Pacific/Fiji",
  "Chatham Islands Standard Time": "Pacific/Chatham",
  "UTC+13": "Etc/GMT-13",
  "Tonga Standard Time": "Pacific/Tongatapu",
  "Samoa Standard Time": "Pacific/Apia",
  "Line Islands Standard Time": "Pacific/Kiritimati",
};

// IANA name for a zone as Graph reports it, undefined when it is unknown
export function ianaTimeZone(zone?: string | null): string | undefined {
  if (!zone) return undefined;
  if (zone === "tzone://Microsoft/Utc") return "UTC";
  const name = WINDOWS_ZONES[zone] || zone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name;
  } catch {
    return undefined;
  }
}

const LOCALE_LOADERS: Record<string, () => Promise<unknown>> = {
  ca: () => import("dayjs/locale/ca"),
  cs: () => import("dayjs/locale/cs"),
  da: () => import("dayjs/locale/da"),
  de: () => import("dayjs/locale/de"),
  el: () => import("dayjs/locale/el"),
  es: () => import("dayjs/locale/es"),
  fi: () => import("dayjs/locale/fi"),
  fr: () => import("dayjs/locale/fr"),
  hu: () => import("dayjs/locale/hu"),
  it: () => import("dayjs/locale/it"),
  ja: () => import("dayjs/locale/ja"),
  nb: () => import("dayjs/locale/nb"),
  nl: () => import("dayjs/locale/nl"),
  pl: () => import("dayjs/locale/pl"),
  pt: () => import("dayjs/locale/pt"),
  ru: () => import("dayjs/locale/ru"),
  sl: () => import("dayjs/locale/sl"),
  tr: () => import("dayjs/locale/tr"),
  uk: () => import("dayjs/locale/uk"),
  "zh-cn": () => import("dayjs/locale/zh-cn"),
  "zh-tw": () => import("dayjs/locale/zh-tw"),
};

export async function setDayjsLocale(language: string): Promise<string> {
  const lower = language.toLowerCase();
  const key = LOCALE_LOADERS[lower] ? lower : lower.split("-")[0];
  if (key === "en" || !LOCALE_LOADERS[key]) {
    dayjs.locale("en");
    return "en";
  }
  await LOCALE_LOADERS[key]();
  dayjs.locale(key);
  return key;
}

// Week 1 holds 4 January when weeks start on Monday (ISO), 1 January otherwise
const yearStartFor = (weekStart: number) => weekStart === 1 ? 4 : 1;

// yearStart keeps dayjs().week(), which the mini calendar uses, in line with weekNumber()
export function applyWeekStart(weekStart: number): void {
  dayjs.updateLocale(dayjs.locale(), { weekStart, yearStart: yearStartFor(weekStart) });
}

// Graph returns wall clock times without offset, in the zone from Prefer: outlook.timezone
export function graphDateToDate(value?: NullableOption<DateTimeTimeZone>): Date {
  if (!value?.dateTime) return new Date(NaN);
  // Strip fractional seconds beyond milliseconds, Graph sends 7 digits
  const dateTime = value.dateTime.replace(/(\.\d{3})\d+$/, "$1");
  const zone = value.timeZone;
  if (!zone || zone === browserTimeZone()) return new Date(dateTime);
  const iana = ianaTimeZone(zone);
  if (iana === "UTC") return dayjs.utc(dateTime).toDate();
  if (iana) return dayjs.tz(dateTime, iana).toDate();
  console.warn(`Unknown time zone "${zone}", showing the time as local`);
  return new Date(dateTime);
}

// All-day events are floating dates. A value shifted by another zone snaps to the nearest local midnight.
export function graphAllDayToDate(value?: NullableOption<DateTimeTimeZone>): Date {
  const d = dayjs(graphDateToDate(value));
  return d.isValid() ? d.add(12, "hour").startOf("day").toDate() : d.toDate();
}

export function graphEventRange(event: Pick<Event, "start" | "end" | "isAllDay">): { start: Date; end: Date } {
  if (!event.isAllDay) return { start: graphDateToDate(event.start), end: graphDateToDate(event.end) };
  const start = graphAllDayToDate(event.start);
  const end = graphAllDayToDate(event.end);
  // The end stays exclusive and covers at least one day
  return { start, end: end > start ? end : dayjs(start).add(1, "day").toDate() };
}

// The date is read as wall clock time of the given zone
export function dateToGraphDate(date: Date | Dayjs, allDay = false, timeZone = browserTimeZone()): DateTimeTimeZone {
  const d = dayjs(date);
  return {
    dateTime: allDay ? d.startOf("day").format("YYYY-MM-DDTHH:mm:ss") : d.format("YYYY-MM-DDTHH:mm:ss"),
    timeZone,
  };
}

const WALL_CLOCK = "YYYY-MM-DDTHH:mm:ss";

// The wall clock a moment has in a zone, as a local date the pickers can show
export function toZoneWallTime(date: Date | Dayjs, timeZone: string): Dayjs {
  if (timeZone === browserTimeZone()) return dayjs(date);
  return dayjs(dayjs(date).tz(timeZone).format(WALL_CLOCK));
}

// The moment at which a zone shows the wall clock of the given local date
export function fromZoneWallTime(wall: Date | Dayjs, timeZone: string): Dayjs {
  if (timeZone === browserTimeZone()) return dayjs(wall);
  return dayjs(dayjs.tz(dayjs(wall).format(WALL_CLOCK), timeZone).toDate());
}

// Every zone the browser knows, always including the given ones
export function timeZoneOptions(...include: Array<string | undefined>): string[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  let zones: string[] = [];
  try {
    zones = supported ? supported("timeZone") : [];
  } catch {
    zones = [];
  }
  const extra = ["UTC", browserTimeZone(), ...include].filter((z): z is string => Boolean(z) && !zones.includes(z as string));
  return [...new Set([...zones, ...extra])].sort((a, b) => a.localeCompare(b));
}

// "UTC+02:00" at the given moment
export function utcOffsetLabel(timeZone: string, date: Date | Dayjs = new Date()): string {
  const minutes = timeZone === "UTC" ? 0 : dayjs(date).tz(timeZone).utcOffset();
  const abs = Math.abs(minutes);
  return `UTC${minutes < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export function roundToStep(date: Dayjs, stepMinutes = 30): Dayjs {
  const minutes = date.minute();
  const rounded = Math.ceil(minutes / stepMinutes) * stepMinutes;
  return date.minute(0).second(0).millisecond(0).add(rounded, "minute");
}

export function formatEventRange(start: Date, end: Date, allDay: boolean, timeFormat = "LT"): string {
  const s = dayjs(start);
  const e = dayjs(end);
  if (allDay) {
    // Graph all-day events end at midnight of the following day
    const lastDay = e.subtract(1, "minute");
    return s.isSame(lastDay, "day") ? s.format("dddd, LL") : `${s.format("LL")} – ${lastDay.format("LL")}`;
  }
  if (s.isSame(e, "day")) return `${s.format("dddd, LL")} · ${s.format(timeFormat)} – ${e.format(timeFormat)}`;
  return `${s.format("LL")} ${s.format(timeFormat)} – ${e.format("LL")} ${e.format(timeFormat)}`;
}

// The times as the zone the event was created in shows them, undefined when the local clock agrees
export function originalZoneRange(event: Pick<Event, "start" | "end" | "isAllDay" | "originalStartTimeZone">, timeFormat = "LT"): string | undefined {
  const zone = ianaTimeZone(event.originalStartTimeZone);
  // Events created by other apps often just say UTC
  if (event.isAllDay || !zone || zone === "UTC") return undefined;
  const { start, end } = graphEventRange(event);
  if (isNaN(start.getTime()) || utcOffsetLabel(zone, start) === utcOffsetLabel(browserTimeZone(), start)) return undefined;
  const s = dayjs(start).tz(zone);
  const e = dayjs(end).tz(zone);
  const times = s.isSame(e, "day") ? `${s.format(timeFormat)} – ${e.format(timeFormat)}` : `${s.format("LL")} ${s.format(timeFormat)} – ${e.format("LL")} ${e.format(timeFormat)}`;
  return `${times} (${zone.replace(/_/g, " ")}, ${utcOffsetLabel(zone, start)})`;
}

// "45 min", "2 hr 30 min" or "2 days", in the words of the language
export function formatDuration(start: Date, end: Date, language: string = dayjs.locale()): string {
  const unit = (value: number, name: "minute" | "hour" | "day") => {
    const options = { style: "unit", unit: name, unitDisplay: "short" } as const;
    try {
      return new Intl.NumberFormat(language, options).format(value);
    } catch {
      return new Intl.NumberFormat(undefined, options).format(value);
    }
  };
  const minutes = dayjs(end).diff(dayjs(start), "minute");
  if (minutes < 60) return unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${unit(hours, "hour")} ${unit(rest, "minute")}` : unit(hours, "hour");
  return unit(Math.round(hours / 24), "day");
}

// ISO weeks when the week starts on Monday, otherwise the week with 1 January is week 1
export function weekNumber(date: Date | Dayjs, weekStartsOn: number): number {
  const startOfWeek = (d: Dayjs) => d.startOf("day").subtract((d.day() - weekStartsOn + 7) % 7, "day");
  const firstWeek = (year: number) => startOfWeek(dayjs(new Date(year, 0, yearStartFor(weekStartsOn))));
  const week = startOfWeek(dayjs(date));
  // The last days of December can already belong to week 1 of the next year
  const next = firstWeek(week.year() + 1);
  const first = week.isBefore(next) ? firstWeek(week.year()) : next;
  return Math.round(week.diff(first, "day", true) / 7) + 1;
}

// "7 – 13 December 2026", collapsed and ordered the way the language expects it
export function formatDayRange(start: Date | Dayjs, end: Date | Dayjs, language?: string): string {
  const options = { day: "numeric", month: "long", year: "numeric" } as const;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat(language, options);
  } catch {
    format = new Intl.DateTimeFormat(undefined, options);
  }
  return format.formatRange(dayjs(start).toDate(), dayjs(end).toDate());
}

// The days of the week of `date` that are configured as work days
export function workWeekRange(date: Date | Dayjs, weekStartsOn: number, workDays: number[]): Date[] {
  const d = dayjs(date).startOf("day");
  const first = d.subtract((d.day() - weekStartsOn + 7) % 7, "day");
  const week = Array.from({ length: 7 }, (_, i) => first.add(i, "day"));
  const shown = week.filter(day => workDays.includes(day.day()));
  return (shown.length ? shown : week).map(day => day.toDate());
}

export const AGENDA_DAYS = 30;

// What a view loads: the month grid includes the days of the neighbouring months
export function viewRange(view: string, date: Date, weekStartsOn: number, dayCount = 1): { start: Date; end: Date } {
  const d = dayjs(date);
  switch (view) {
  case "day": return { start: d.startOf("day").toDate(), end: d.add(dayCount - 1, "day").endOf("day").toDate() };
  case "month": {
    const start = d.startOf("month");
    const offset = (start.day() - weekStartsOn + 7) % 7;
    const gridStart = start.subtract(offset, "day");
    return { start: gridStart.toDate(), end: gridStart.add(42, "day").toDate() };
  }
  case "agenda": return { start: d.startOf("day").toDate(), end: d.add(AGENDA_DAYS - 1, "day").endOf("day").toDate() };
  default: {
    const offset = (d.day() - weekStartsOn + 7) % 7;
    const start = d.startOf("day").subtract(offset, "day");
    return { start: start.toDate(), end: start.add(7, "day").toDate() };
  }
  }
}

export { dayjs };
export type { Dayjs };
