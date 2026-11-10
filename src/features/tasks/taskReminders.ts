// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { DateTimeTimeZone, TodoTask } from "microsoft-graph";
import { graphDateToDate } from "../calendar/dates";

export type TaskReminder = { listId: string; task: TodoTask; time: number };

// Reminders that fired long before the app was opened stay quiet
export const REMINDER_MAX_AGE = 24 * 60 * 60 * 1000;

// Open tasks whose reminder fired between `since` and `now`, the oldest first
export function dueTaskReminders(tasks: Record<string, TodoTask[]>, now: number, since: number): TaskReminder[] {
  const due: TaskReminder[] = [];
  Object.entries(tasks).forEach(([listId, items]) => items.forEach(task => {
    if (!task.id || !task.isReminderOn || task.status === "completed" || !task.reminderDateTime?.dateTime) return;
    const time = graphDateToDate(task.reminderDateTime).getTime();
    if (!isNaN(time) && time <= now && time > since) due.push({ listId, task, time });
  }));
  return due.sort((a, b) => a.time - b.time);
}

export const reminderValue = (date: Date): DateTimeTimeZone => ({ dateTime: date.toISOString().slice(0, 19), timeZone: "UTC" });
