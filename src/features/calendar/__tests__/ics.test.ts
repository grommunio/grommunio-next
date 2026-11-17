import { describe, expect, it } from "vitest";
import { icsDurationMinutes, icsRecurrence, parseIcs, parseIcsLine } from "../ics";
import { browserTimeZone } from "../dates";

const calendar = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");
const vevent = (...lines: string[]) => ["BEGIN:VEVENT", "UID:1", ...lines, "END:VEVENT"].join("\r\n");
const start = { wall: "2024-09-10T09:00:00", timeZone: "Europe/Vienna", allDay: false };

describe("parseIcsLine", () => {
  it("keeps colons inside quoted parameters and in the value", () => {
    expect(parseIcsLine('ATTENDEE;CN="Doe: John";ROLE=CHAIR:mailto:john@example.com')).toEqual({
      name: "ATTENDEE", params: { CN: "Doe: John", ROLE: "CHAIR" }, value: "mailto:john@example.com",
    });
  });
});

describe("icsDurationMinutes", () => {
  it("reads weeks, days and times", () => {
    expect(icsDurationMinutes("PT1H30M")).toBe(90);
    expect(icsDurationMinutes("P1DT2H")).toBe(1560);
    expect(icsDurationMinutes("P2W")).toBe(20160);
    expect(icsDurationMinutes("-PT15M")).toBe(-15);
    expect(icsDurationMinutes("soon")).toBeUndefined();
  });
});

describe("parseIcs", () => {
  it("reads a timed event with zone, folded text and escapes", () => {
    const { events, skipped } = parseIcs(calendar(vevent(
      "SUMMARY:Planning\\, part 1",
      "DTSTART;TZID=Europe/Vienna:20240910T090000",
      "DTEND;TZID=Europe/Vienna:20240910T100000",
      "DESCRIPTION:First line\\nSecond",
      "  line",
      "LOCATION:Room 1\\; left",
      "CATEGORIES:Work,Team",
      "TRANSP:TRANSPARENT",
      "CLASS:PRIVATE",
    )));
    expect(skipped).toBe(0);
    expect(events).toEqual([{
      subject: "Planning, part 1",
      start: { dateTime: "2024-09-10T09:00:00", timeZone: "Europe/Vienna" },
      end: { dateTime: "2024-09-10T10:00:00", timeZone: "Europe/Vienna" },
      isAllDay: false,
      isReminderOn: false,
      body: { contentType: "text", content: "First line\nSecond line" },
      location: { displayName: "Room 1; left" },
      categories: ["Work", "Team"],
      showAs: "free",
      sensitivity: "private",
    }]);
  });

  it("reads UTC times, Windows zone names and floating times", () => {
    const { events } = parseIcs(calendar(
      vevent("DTSTART:20240910T090000Z", "DTEND:20240910T093000Z"),
      vevent("DTSTART;TZID=\"W. Europe Standard Time\":20240910T090000", "DURATION:PT45M"),
      vevent("DTSTART:20240910T090000"),
    ));
    expect(events[0].start).toEqual({ dateTime: "2024-09-10T09:00:00", timeZone: "UTC" });
    expect(events[1].start?.timeZone).toBe("Europe/Berlin");
    expect(events[1].end?.dateTime).toBe("2024-09-10T09:45:00");
    expect(events[2].start).toEqual({ dateTime: "2024-09-10T09:00:00", timeZone: browserTimeZone() });
    expect(events[2].end).toEqual(events[2].start);
  });

  it("makes date values all-day events that cover at least a day", () => {
    const { events } = parseIcs(calendar(
      vevent("DTSTART;VALUE=DATE:20240910", "DTEND;VALUE=DATE:20240912"),
      vevent("DTSTART;VALUE=DATE:20240910"),
    ));
    expect(events[0]).toMatchObject({ isAllDay: true, start: { dateTime: "2024-09-10T00:00:00" }, end: { dateTime: "2024-09-12T00:00:00" } });
    expect(events[1].end?.dateTime).toBe("2024-09-11T00:00:00");
  });

  it("takes the reminder from an alarm and never the attendees", () => {
    const { events } = parseIcs(calendar(vevent(
      "DTSTART:20240910T090000Z",
      "ATTENDEE;CN=Bob:mailto:bob@example.com",
      "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT30M", "DESCRIPTION:Not the event text", "END:VALARM",
    )));
    expect(events[0]).toMatchObject({ isReminderOn: true, reminderMinutesBeforeStart: 30 });
    expect(events[0].attendees).toBeUndefined();
    expect(events[0].body).toBeUndefined();
  });

  it("skips cancelled events, changed occurrences, unsupported rules and entries without start", () => {
    const { events, skipped } = parseIcs(calendar(
      vevent("DTSTART:20240910T090000Z", "STATUS:CANCELLED"),
      vevent("DTSTART:20240910T090000Z", "RECURRENCE-ID:20240910T090000Z"),
      vevent("DTSTART:20240910T090000Z", "RRULE:FREQ=HOURLY"),
      vevent("SUMMARY:No start"),
      vevent("DTSTART:20240910T090000Z", "SUMMARY:Kept"),
    ));
    expect(events.map(e => e.subject)).toEqual(["Kept"]);
    expect(skipped).toBe(4);
  });

  it("ignores everything outside events", () => {
    expect(parseIcs("not a calendar")).toEqual({ events: [], skipped: 0 });
    expect(parseIcs(calendar("BEGIN:VTODO", "DTSTART:20240910T090000Z", "END:VTODO"))).toEqual({ events: [], skipped: 0 });
  });
});

describe("icsRecurrence", () => {
  it("maps weekly rules and falls back to the weekday of the start", () => {
    expect(icsRecurrence("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5", start)).toEqual({
      pattern: { type: "weekly", interval: 2, daysOfWeek: ["monday", "wednesday"], firstDayOfWeek: "monday" },
      range: { type: "numbered", startDate: "2024-09-10", numberOfOccurrences: 5, recurrenceTimeZone: "Europe/Vienna" },
    });
    expect(icsRecurrence("FREQ=WEEKLY;WKST=SU", start)?.pattern).toEqual({ type: "weekly", interval: 1, daysOfWeek: ["tuesday"], firstDayOfWeek: "sunday" });
  });

  it("turns a daily rule on weekdays into a weekly one", () => {
    expect(icsRecurrence("FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", start)?.pattern).toMatchObject({ type: "weekly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"] });
    expect(icsRecurrence("FREQ=DAILY;INTERVAL=3", start)?.pattern).toEqual({ type: "daily", interval: 3 });
  });

  it("maps absolute and relative monthly and yearly rules", () => {
    expect(icsRecurrence("FREQ=MONTHLY", start)?.pattern).toEqual({ type: "absoluteMonthly", interval: 1, dayOfMonth: 10 });
    expect(icsRecurrence("FREQ=MONTHLY;BYDAY=2TU", start)?.pattern).toEqual({ type: "relativeMonthly", interval: 1, daysOfWeek: ["tuesday"], index: "second" });
    expect(icsRecurrence("FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1", start)?.pattern).toEqual({ type: "relativeMonthly", interval: 1, daysOfWeek: ["friday"], index: "last" });
    expect(icsRecurrence("FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24", start)?.pattern).toEqual({ type: "absoluteYearly", interval: 1, dayOfMonth: 24, month: 12 });
    expect(icsRecurrence("FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10", start)?.pattern).toEqual({ type: "relativeYearly", interval: 1, daysOfWeek: ["sunday"], index: "last", month: 10 });
  });

  it("ends on the day the UTC limit has in the zone of the series", () => {
    const late = { wall: "2024-09-10T23:30:00", timeZone: "America/New_York", allDay: false };
    expect(icsRecurrence("FREQ=DAILY;UNTIL=20240921T033000Z", late)?.range).toEqual({ type: "endDate", startDate: "2024-09-10", endDate: "2024-09-20", recurrenceTimeZone: "America/New_York" });
    expect(icsRecurrence("FREQ=DAILY;UNTIL=20240920", start)?.range).toMatchObject({ type: "endDate", endDate: "2024-09-20" });
    expect(icsRecurrence("FREQ=DAILY", start)?.range).toEqual({ type: "noEnd", startDate: "2024-09-10", recurrenceTimeZone: "Europe/Vienna" });
  });

  it("refuses rules Graph has no pattern for", () => {
    ["FREQ=MONTHLY;BYMONTHDAY=1,15", "FREQ=MONTHLY;BYDAY=MO", "FREQ=MONTHLY;BYDAY=5MO", "FREQ=YEARLY;BYWEEKNO=20", "FREQ=WEEKLY;BYMONTH=6", "FREQ=DAILY;INTERVAL=2;BYDAY=MO", "FREQ=DAILY;COUNT=0", "FREQ=DAILY;UNTIL=20240101"]
      .forEach(rule => expect(icsRecurrence(rule, start), rule).toBeUndefined());
  });
});
