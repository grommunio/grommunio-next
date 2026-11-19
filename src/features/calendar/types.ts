// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Calendar, Event, Recipient } from "microsoft-graph";

export type CalendarViewName = "day" | "week" | "work_week" | "month" | "agenda";

export type CalendarEvent = Event & {
  calendarId: string;
  start_: Date;
  end_: Date;
  color: string;
  // Shared calendars and own calendars without edit rights
  readOnly?: boolean;
};

export type CalendarGroupInfo = { id: string; name: string; calendarIds: string[] };

export type CalendarState = {
  calendars: Calendar[];
  // Empty until loaded; the sidebar then shows one flat list
  groups: CalendarGroupInfo[];
  calendarsLoaded: boolean;
  calendarsLoading: boolean;
  visibleCalendarIds: string[];
  events: Record<string, Event[]>;
  // Calendar id -> id of the request that loads it
  loading: Record<string, string>;
  range?: { start: string; end: string };
  // Older responses are ignored
  requestedRange?: { start: string; end: string };
  details: Record<string, Event>;
  view: CalendarViewName;
  prefs: CalendarPrefs;
  shared: Array<{ address: string; name: string; color?: string }>;
  calendarErrors: Record<string, string>;
  // Counts saved event changes, for lists that keep their own copy of events
  changes: number;
  error?: string;
};

export type CalendarPrefs = {
  weekStartsOn: 0 | 1 | 6;
  workDayStart: number;
  workDayEnd: number;
  workDays: number[];
  showWeekNumbers: boolean;
  timeStep: 15 | 30 | 60;
  sidebarVisible: boolean;
  defaultReminder: number;
  defaultDuration: number;
  // Days the day view shows side by side
  dayCount: number;
  // One column per calendar in the time grid
  splitView: boolean;
};

// Router state that opens the editor for a new event; body is HTML
export type NewEventState = { attendees?: Recipient[]; subject?: string; body?: string };
