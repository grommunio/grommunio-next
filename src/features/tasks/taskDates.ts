// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { DateTimeTimeZone, DayOfWeek, NullableOption, PatternedRecurrence, TodoTask } from "microsoft-graph";
import { graphDateToDate } from "../calendar/dates";

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Midnight is date-only since we write due dates as UTC midnight.
// Anything else is an instant, shown in the browser zone.
export function graphCalendarDate(value?: NullableOption<DateTimeTimeZone>): string | null {
  if (!value?.dateTime || !/^\d{4}-\d{2}-\d{2}/.test(value.dateTime)) return null;
  if (!value.dateTime.includes("T") || /T00:00(:00(\.0+)?)?$/.test(value.dateTime)) return value.dateTime.slice(0, 10);
  const d = graphDateToDate(value);
  return isNaN(d.getTime()) ? null : localDate(d);
}

export const taskDueDate = graphCalendarDate;
export const taskCompletedDate = graphCalendarDate;

export const dueDateValue = (date: string | null): DateTimeTimeZone | null => date ? { dateTime: `${date}T00:00:00`, timeZone: "UTC" } : null;

// No zone conversion
export function formatDateOnly(date: string | null, locale?: string, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string {
  if (!date) return "";
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(date + "T00:00:00Z"));
}

// Weekday, day and month in the order of the locale; the year only when it is not the current one
export function formatDueDate(date: string, locale?: string, today: string = localDate(new Date())): string {
  const year = date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const };
  return formatDateOnly(date, locale, { weekday: "short", day: "numeric", month: "short", ...year });
}

// The day a task is planned for: its due date, else the day its reminder goes off
export function taskPlannedDate(task: TodoTask): string | null {
  const due = taskDueDate(task.dueDateTime);
  if (due || !task.isReminderOn || !task.reminderDateTime?.dateTime) return due;
  const reminder = graphDateToDate(task.reminderDateTime);
  return isNaN(reminder.getTime()) ? null : localDate(reminder);
}

export type PlannedBucket = "overdue" | "today" | "tomorrow" | "week" | "later";
export const PLANNED_BUCKETS: PlannedBucket[] = ["overdue", "today", "tomorrow", "week", "later"];

const dayNumber = (date: string) => Date.parse(date + "T00:00:00Z") / 86400000;

export function plannedBucket(date: string, today: string = localDate(new Date())): PlannedBucket {
  const days = Math.round(dayNumber(date) - dayNumber(today));
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return days <= 7 ? "week" : "later";
}

// Planned tasks by day, split into the sections of the Planned list
export function groupPlanned(tasks: TodoTask[], today: string = localDate(new Date())): Array<{ bucket: PlannedBucket; tasks: TodoTask[] }> {
  const dated = tasks.map(task => ({ task, date: taskPlannedDate(task) })).filter((x): x is { task: TodoTask; date: string } => Boolean(x.date));
  dated.sort((a, b) => a.date.localeCompare(b.date) || (b.task.createdDateTime || "").localeCompare(a.task.createdDateTime || ""));
  return PLANNED_BUCKETS
    .map(bucket => ({ bucket, tasks: dated.filter(x => plannedBucket(x.date, today) === bucket).map(x => x.task) }))
    .filter(group => group.tasks.length > 0);
}

// Half-typed years such as 0002 are valid dates for the pickers
export const isSavableDate = (value: { isValid(): boolean; year(): number } | null): boolean =>
  !value || (value.isValid() && value.year() >= 1900 && value.year() <= 9999);

export type RepeatPreset = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
export type RepeatKey = RepeatPreset | "custom";

const WEEKDAYS: DayOfWeek[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WORKDAYS = WEEKDAYS.slice(1, 6);

const dateParts = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return { month, day, weekday: WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] };
};

// Anchored on the due date
export function buildRecurrence(key: RepeatPreset, dueDate: string): PatternedRecurrence | null {
  if (key === "none") return null;
  const { month, day, weekday } = dateParts(dueDate);
  const range = { type: "noEnd" as const, startDate: dueDate };
  switch (key) {
  case "daily": return { pattern: { type: "daily", interval: 1 }, range };
  case "weekdays": return { pattern: { type: "weekly", interval: 1, daysOfWeek: WORKDAYS, firstDayOfWeek: "sunday" }, range };
  case "weekly": return { pattern: { type: "weekly", interval: 1, daysOfWeek: [weekday], firstDayOfWeek: "sunday" }, range };
  case "monthly": return { pattern: { type: "absoluteMonthly", interval: 1, dayOfMonth: day }, range };
  case "yearly": return { pattern: { type: "absoluteYearly", interval: 1, dayOfMonth: day, month }, range };
  }
}

// Only exactly what buildRecurrence writes is a preset, the rest is custom
export function repeatKey(recurrence?: NullableOption<PatternedRecurrence>): RepeatKey {
  if (!recurrence?.pattern) return "none";
  const { pattern, range } = recurrence;
  if ((pattern.interval || 1) !== 1 || (range?.type && range.type !== "noEnd")) return "custom";
  const days = pattern.daysOfWeek || [];
  switch (pattern.type) {
  case "daily": return "daily";
  case "weekly":
    if (days.length === 1) return "weekly";
    return days.length === 5 && WORKDAYS.every(d => days.includes(d)) ? "weekdays" : "custom";
  case "absoluteMonthly": return "monthly";
  case "absoluteYearly": return "yearly";
  default: return "custom";
  }
}

// A new due date moves the start of the series. Presets follow the date,
// custom patterns from other clients are kept as they are.
export function moveRecurrence(recurrence: PatternedRecurrence, dueDate: string): PatternedRecurrence {
  const { month, day, weekday } = dateParts(dueDate);
  const pattern = { ...recurrence.pattern };
  switch (repeatKey(recurrence)) {
  case "weekly": pattern.daysOfWeek = [weekday]; break;
  case "monthly": pattern.dayOfMonth = day; break;
  case "yearly": pattern.dayOfMonth = day; pattern.month = month; break;
  }
  return { pattern, range: { ...recurrence.range, startDate: dueDate } };
}
