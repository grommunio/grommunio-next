import { describe, expect, it } from "vitest";
import { buildCalendarPrintDocument, printDays, printTime } from "../print";
import type { CalendarEvent } from "../types";

const event = (id: string, start: string, end: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, subject: id, calendarId: "cal", color: "#a3c8f1", start_: new Date(start), end_: new Date(end), ...extra,
});

const labels = { allDay: "All day", noEvents: "Nothing", cancelled: "Cancelled" };
const options = { title: "Week", detailed: false, timeFormat: "HH:mm", calendarNames: { cal: "Work" }, labels };

describe("printDays", () => {
  it("lists events on every day they touch, whole days first, and leaves out empty days", () => {
    const days = printDays([
      event("late", "2024-09-10T15:00:00", "2024-09-10T16:00:00"),
      event("early", "2024-09-10T08:00:00", "2024-09-10T09:00:00"),
      event("trip", "2024-09-10T00:00:00", "2024-09-13T00:00:00", { isAllDay: true }),
      event("night", "2024-09-12T22:00:00", "2024-09-13T02:00:00"),
      event("outside", "2024-09-20T08:00:00", "2024-09-20T09:00:00"),
    ], new Date("2024-09-09T00:00:00"), new Date("2024-09-13T00:00:00"));
    expect(days.map(d => [d.day.getDate(), d.events.map(e => e.id)])).toEqual([
      [10, ["trip", "early", "late"]],
      [11, ["trip"]],
      [12, ["trip", "night"]],
      [13, ["night"]],
    ]);
  });

  it("keeps events without a length", () => {
    const days = printDays([event("ping", "2024-09-10T00:00:00", "2024-09-10T00:00:00")], new Date("2024-09-10T00:00:00"), new Date("2024-09-10T00:00:00"));
    expect(days).toHaveLength(1);
  });
});

describe("printTime", () => {
  it("shows the part of the event on that day", () => {
    const night = event("night", "2024-09-12T22:00:00", "2024-09-14T02:00:00");
    expect(printTime(night, new Date("2024-09-12T00:00:00"), "HH:mm", "All day")).toBe("22:00 – 00:00");
    expect(printTime(night, new Date("2024-09-13T00:00:00"), "HH:mm", "All day")).toBe("All day");
    expect(printTime(night, new Date("2024-09-14T00:00:00"), "HH:mm", "All day")).toBe("00:00 – 02:00");
  });
});

describe("buildCalendarPrintDocument", () => {
  const meeting = event("<b>Plan</b>", "2024-09-10T08:00:00", "2024-09-10T09:00:00", {
    location: { displayName: "Room & Board" }, bodyPreview: "Agenda items", attendees: [{ emailAddress: { name: "Bob", address: "bob@example.com" } }],
  });
  const days = [{ day: new Date("2024-09-10T00:00:00"), events: [meeting] }];

  it("escapes event text and only adds details when asked", () => {
    const plain = buildCalendarPrintDocument({ ...options, days });
    expect(plain).toContain("&lt;b&gt;Plan&lt;/b&gt;");
    expect(plain).toContain("Room &amp; Board");
    expect(plain).toContain("08:00 – 09:00");
    expect(plain).not.toContain("Agenda items");
    const detailed = buildCalendarPrintDocument({ ...options, days, detailed: true });
    expect(detailed).toContain("Agenda items");
    expect(detailed).toContain("Bob");
    expect(detailed).toContain("Work");
  });

  it("never puts a color that is no hex value into the markup", () => {
    const html = buildCalendarPrintDocument({ ...options, days: [{ day: days[0].day, events: [{ ...meeting, color: "red\" onload=\"x" }] }] });
    expect(html).not.toContain("onload");
  });

  it("says so when the range is empty", () => {
    expect(buildCalendarPrintDocument({ ...options, days: [] })).toContain("Nothing");
  });
});
