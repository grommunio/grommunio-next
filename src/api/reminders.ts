// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Reminder } from "microsoft-graph";
import { getAll, post } from "./graph";

// Graph reads times without offset as UTC and answers in UTC
const utc = (date: Date) => date.toISOString().slice(0, 19);

export async function getReminderView(start: Date, end: Date): Promise<Reminder[]> {
  return getAll<Reminder>(`/me/reminderView(startDateTime='${utc(start)}',endDateTime='${utc(end)}')`, { background: true });
}

export async function snoozeReminder(eventId: string, until: Date): Promise<void> {
  await post(`/me/events/${eventId}/snoozeReminder`, { newReminderTime: { dateTime: utc(until), timeZone: "UTC" } });
}

export async function dismissReminder(eventId: string): Promise<void> {
  await post(`/me/events/${eventId}/dismissReminder`);
}
