// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { DayOfWeek, WorkingHours } from "microsoft-graph";

// "08:30:00.0000000" -> 510, null if unparsable
export function parseTimeOfDay(value?: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(value || "");
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes >= 0 && minutes <= 24 * 60 ? minutes : null;
}

export const formatTimeOfDay = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00.0000000`;

// 30 minute steps, plus extra values not before `from`
export function timeChoices(from: number, to: number, extra: Array<number | null> = []): number[] {
  const list = new Set<number>();
  for (let m = from; m <= to; m += 30) list.add(m);
  extra.forEach(m => { if (m !== null && m >= from) list.add(m); });
  return [...list].sort((a, b) => a - b);
}

// Unchanged times go back as the mailbox had them. Never use the browser zone.
export function buildWorkingHours(original: WorkingHours | null | undefined, days: DayOfWeek[], start: number, end: number, mailboxTimeZone?: string | null): WorkingHours {
  const startTime = original?.startTime && parseTimeOfDay(original.startTime) === start ? original.startTime : formatTimeOfDay(start);
  const endTime = original?.endTime && parseTimeOfDay(original.endTime) === end ? original.endTime : formatTimeOfDay(end);
  const timeZone = original?.timeZone?.name ? original.timeZone : mailboxTimeZone ? { name: mailboxTimeZone } : undefined;
  return { ...original, daysOfWeek: days, startTime, endTime, ...(timeZone ? { timeZone } : {}) };
}

const DAY_INDEX: Record<DayOfWeek, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

export type WorkTimePrefs = { workDays: number[]; workDayStart: number; workDayEnd: number };

// What the calendar shades, in whole hours. Parts the mailbox doesn't have are left out.
export function workTimePrefs(hours?: WorkingHours | null): Partial<WorkTimePrefs> {
  const prefs: Partial<WorkTimePrefs> = {};
  const days = (hours?.daysOfWeek || []).map(d => DAY_INDEX[d]).filter(d => d !== undefined);
  if (days.length) prefs.workDays = [...new Set(days)].sort((a, b) => a - b);
  const start = parseTimeOfDay(hours?.startTime);
  const end = parseTimeOfDay(hours?.endTime);
  if (start !== null && end !== null && end > start) {
    prefs.workDayStart = Math.floor(start / 60);
    prefs.workDayEnd = Math.min(24, Math.ceil(end / 60));
  }
  return prefs;
}

export function workTimeChanges(current: WorkTimePrefs, hours?: WorkingHours | null): Partial<WorkTimePrefs> | null {
  const next = workTimePrefs(hours);
  const same = (next.workDays === undefined || [...current.workDays].sort((a, b) => a - b).join() === next.workDays.join())
    && (next.workDayStart === undefined || (next.workDayStart === current.workDayStart && next.workDayEnd === current.workDayEnd));
  return same ? null : next;
}
