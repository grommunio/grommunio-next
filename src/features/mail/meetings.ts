// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Event } from "microsoft-graph";
import { graphEventRange } from "../calendar/dates";

// Everything else in the calendar that takes up time while the meeting runs
export function meetingConflicts(meeting: Event, others: Event[]): Event[] {
  const { start, end } = graphEventRange(meeting);
  return others.filter(other => {
    if (other.id === meeting.id || other.isCancelled || other.showAs === "free") return false;
    // Other occurrences of the same series are not conflicts
    if (meeting.iCalUId && other.iCalUId === meeting.iCalUId) return false;
    const span = graphEventRange(other);
    return span.start < end && span.end > start;
  });
}

type GraphTime = { dateTime: string; timeZone: string };

const utcTime = (date: Date): GraphTime => ({ dateTime: date.toISOString().slice(0, 19), timeZone: "UTC" });

// Values of two datetime-local inputs as the proposedNewTime of a response, null when they are no range
export function proposedTime(from: string, to: string): { start: GraphTime; end: GraphTime } | null {
  const start = new Date(from);
  const end = new Date(to);
  if (!from || !to || isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) return null;
  return { start: utcTime(start), end: utcTime(end) };
}
