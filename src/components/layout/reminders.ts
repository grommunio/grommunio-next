// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Reminder } from "microsoft-graph";
import { dayjs, graphDateToDate } from "../../features/calendar/dates";

export const reminderKey = (reminder: Reminder) => `${reminder.eventId}|${reminder.reminderFireTime?.dateTime}`;

const fireTime = (reminder: Reminder) => graphDateToDate(reminder.reminderFireTime).getTime();

// Fired and neither snoozed nor dismissed yet, the next event first
export function dueReminders(reminders: Reminder[], now: number): Reminder[] {
  return reminders
    .filter(reminder => fireTime(reminder) <= now)
    .sort((a, b) => graphDateToDate(a.eventStartTime).getTime() - graphDateToDate(b.eventStartTime).getTime());
}

// When the next one becomes due, undefined when none is pending
export function nextFireTime(reminders: Reminder[], now: number): number | undefined {
  const pending = reminders.map(fireTime).filter(time => time > now);
  return pending.length ? Math.min(...pending) : undefined;
}

// Worth interrupting for: old reminders of events that are over only show up in the list
export function isCurrent(reminder: Reminder, now: number): boolean {
  return graphDateToDate(reminder.eventEndTime).getTime() > now;
}

export type StartsIn = { key: "now" | "minutes" | "hours" | "overdue"; count?: number };

// t("Now")
// t("In {{count}} min")
// t("In {{count}} h")
// t("Overdue")
export const STARTS_IN_LABELS: Record<StartsIn["key"], string> = {
  now: "Now",
  minutes: "In {{count}} min",
  hours: "In {{count}} h",
  overdue: "Overdue",
};

export function startsIn(reminder: Reminder, now: number): StartsIn {
  const start = graphDateToDate(reminder.eventStartTime).getTime();
  const minutes = Math.round((start - now) / 60000);
  if (minutes > 90) return { key: "hours", count: Math.round(minutes / 60) };
  if (minutes > 0) return { key: "minutes", count: minutes };
  return graphDateToDate(reminder.eventEndTime).getTime() > now ? { key: "now" } : { key: "overdue" };
}

// t("5 minutes")
// t("15 minutes")
// t("1 hour")
// t("Tomorrow")
export const SNOOZE_OPTIONS: Array<{ label: string; until: (now: number) => Date }> = [
  { label: "5 minutes", until: now => new Date(now + 5 * 60000) },
  { label: "15 minutes", until: now => new Date(now + 15 * 60000) },
  { label: "1 hour", until: now => new Date(now + 60 * 60000) },
  { label: "Tomorrow", until: now => dayjs(now).add(1, "day").hour(8).minute(0).second(0).millisecond(0).toDate() },
];
