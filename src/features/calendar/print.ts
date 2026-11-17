// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { dayjs } from "./dates";
import type { CalendarEvent } from "./types";

export type PrintDay = { day: Date; events: CalendarEvent[] };

export type PrintOptions = {
  title: string;
  days: PrintDay[];
  // Adds calendar, attendees and the start of the description
  detailed: boolean;
  timeFormat: string;
  calendarNames: Record<string, string>;
  labels: { allDay: string; noEvents: string; cancelled: string };
};

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c] as string));

const onDay = (event: CalendarEvent, dayStart: Date, dayEnd: Date): boolean => event.end_ > event.start_
  ? event.start_ < dayEnd && event.end_ > dayStart
  : event.start_ >= dayStart && event.start_ < dayEnd;

const coversDay = (event: CalendarEvent, dayStart: Date, dayEnd: Date): boolean => Boolean(event.isAllDay) || (event.start_ <= dayStart && event.end_ >= dayEnd);

// The days from start to end that have events; an event over several days shows on each of them
export function printDays(events: CalendarEvent[], start: Date, end: Date): PrintDay[] {
  const days: PrintDay[] = [];
  const last = dayjs(end).startOf("day");
  for (let day = dayjs(start).startOf("day"); !day.isAfter(last); day = day.add(1, "day")) {
    const dayStart = day.toDate();
    const dayEnd = day.add(1, "day").toDate();
    const shown = events
      .filter(event => onDay(event, dayStart, dayEnd))
      .sort((a, b) => Number(coversDay(b, dayStart, dayEnd)) - Number(coversDay(a, dayStart, dayEnd)) || a.start_.getTime() - b.start_.getTime());
    if (shown.length) days.push({ day: dayStart, events: shown });
  }
  return days;
}

// The part of an event that falls on the given day
export function printTime(event: CalendarEvent, day: Date, timeFormat: string, allDayLabel: string): string {
  const dayStart = dayjs(day).startOf("day");
  const dayEnd = dayStart.add(1, "day");
  if (coversDay(event, dayStart.toDate(), dayEnd.toDate())) return allDayLabel;
  const start = dayStart.isAfter(event.start_) ? dayStart : dayjs(event.start_);
  const end = dayEnd.isBefore(event.end_) ? dayEnd : dayjs(event.end_);
  return `${start.format(timeFormat)} – ${end.format(timeFormat)}`;
}

const STYLE = `
  body { font-family: sans-serif; font-size: 12px; color: #000; background: #fff; margin: 16px; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 13px; padding: 12px 0 4px; border-bottom: 1px solid #999; }
  td { padding: 4px 8px 4px 0; vertical-align: top; border-bottom: 1px solid #ddd; }
  tr { break-inside: avoid; }
  .time { white-space: nowrap; width: 1%; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .subject { font-weight: 600; }
  .cancelled .subject { text-decoration: line-through; }
  .secondary { color: #555; }
  .details { color: #333; margin-top: 2px; white-space: pre-wrap; }
`;

// A light, static agenda that prints the same in every theme
export function buildCalendarPrintDocument({ title, days, detailed, timeFormat, calendarNames, labels }: PrintOptions): string {
  const row = (event: CalendarEvent, day: Date): string => {
    const location = event.location?.displayName || "";
    const color = /^#[0-9a-f]{3,8}$/i.test(event.color) ? event.color : "#888";
    const lines = [`<span class="dot" style="background:${color}"></span><span class="subject">${escapeHtml(event.subject || "")}</span>${event.isCancelled ? ` <span class="secondary">(${escapeHtml(labels.cancelled)})</span>` : ""}`];
    if (location) lines.push(`<div class="secondary">${escapeHtml(location)}</div>`);
    if (detailed) {
      const calendar = calendarNames[event.calendarId];
      const people = (event.attendees || []).map(a => a.emailAddress?.name || a.emailAddress?.address || "").filter(Boolean).join(", ");
      if (calendar) lines.push(`<div class="secondary">${escapeHtml(calendar)}</div>`);
      if (people) lines.push(`<div class="details">${escapeHtml(people)}</div>`);
      if (event.bodyPreview?.trim()) lines.push(`<div class="details">${escapeHtml(event.bodyPreview.trim())}</div>`);
    }
    return `<tr${event.isCancelled ? " class=\"cancelled\"" : ""}><td class="time">${escapeHtml(printTime(event, day, timeFormat, labels.allDay))}</td><td>${lines.join("")}</td></tr>`;
  };
  const body = days.length
    ? `<table>${days.map(({ day, events }) => `<tr><th colspan="2">${escapeHtml(dayjs(day).format("dddd, LL"))}</th></tr>${events.map(event => row(event, day)).join("")}`).join("")}</table>`
    : `<p class="secondary">${escapeHtml(labels.noEvents)}</p>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
}
