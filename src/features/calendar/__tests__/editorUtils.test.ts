import { describe, expect, it } from "vitest";
import type { PatternedRecurrence } from "microsoft-graph";

// Node re-reads TZ on assignment, so this file runs in a zone with DST
process.env.TZ = "Europe/Berlin";

import { dayjs } from "../dates";
import {
  alignRecurrence, attendeeList, availabilityFromEvents, availabilitySelection, availabilityWindow, eventChanges, followingRecurrence, isMovableEvent, occurrenceDate, occurrencesBefore,
  onlineMeetingProviderOf, reminderLabel, reminderValues, replyAllAddresses, restoreTimes, scheduleAddresses, shiftEnd, showAsOptions, truncateRecurrence, weekdaysFrom, weekIndexOf, weekStartDay,
  withoutNulls,
} from "../eventUtils";
import { describeRecurrence } from "../components/RecurrenceEditor";

const t = (key: string, options?: Record<string, unknown>) => key.replace(/{{(\w+)}}/g, (_m, name) => String(options?.[name]));

describe("weekIndexOf", () => {
  it("reads the fourth weekday as the last one only on request", () => {
    const lastFriday = dayjs("2026-11-27T10:00:00");
    expect(weekIndexOf(lastFriday)).toBe("fourth");
    expect(weekIndexOf(lastFriday, true)).toBe("last");
    expect(weekIndexOf(dayjs("2026-10-23T10:00:00"), true)).toBe("fourth");
    expect(weekIndexOf(dayjs("2026-10-30T10:00:00"))).toBe("last");
  });
});

describe("alignRecurrence with the previous start", () => {
  const range = { type: "noEnd" as const, startDate: "2026-11-27" };
  const lastFriday: PatternedRecurrence = { pattern: { type: "relativeMonthly", interval: 1, daysOfWeek: ["friday"], index: "last" }, range };
  const start = dayjs("2026-11-27T10:00:00");

  it("leaves the series alone while the date stays", () => {
    expect(alignRecurrence(lastFriday, start.hour(14), start)).toBe(lastFriday);
  });

  it("keeps 'last' when the new date is the last such weekday too", () => {
    expect(alignRecurrence(lastFriday, dayjs("2026-11-24T10:00:00"), start).pattern).toMatchObject({ daysOfWeek: ["tuesday"], index: "last" });
    expect(alignRecurrence(lastFriday, dayjs("2026-11-17T10:00:00"), start).pattern).toMatchObject({ daysOfWeek: ["tuesday"], index: "third" });
  });

  it("does not collapse day sets such as 'last weekday'", () => {
    const weekdays: PatternedRecurrence = { pattern: { type: "relativeMonthly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"], index: "last" }, range };
    const aligned = alignRecurrence(weekdays, dayjs("2026-12-31T10:00:00"), start);
    expect(aligned.pattern).toEqual(weekdays.pattern);
    expect(aligned.range?.startDate).toBe("2026-12-31");
  });

  it("moves a single weekly day along with the start", () => {
    const weekly: PatternedRecurrence = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"] }, range };
    expect(alignRecurrence(weekly, dayjs("2026-12-02T10:00:00"), dayjs("2026-11-30T10:00:00")).pattern?.daysOfWeek).toEqual(["wednesday"]);
  });

  it("adds the start day to a weekly pattern with several days", () => {
    const weekly: PatternedRecurrence = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday", "friday"] }, range };
    expect(alignRecurrence(weekly, dayjs("2026-12-02T10:00:00"), dayjs("2026-11-30T10:00:00")).pattern?.daysOfWeek).toEqual(["monday", "wednesday", "friday"]);
    expect(alignRecurrence(weekly, dayjs("2026-12-04T10:00:00"), dayjs("2026-11-30T10:00:00")).pattern?.daysOfWeek).toEqual(["monday", "friday"]);
  });
});

describe("describeRecurrence", () => {
  it("names day sets of relative patterns", () => {
    const pattern = { type: "relativeMonthly" as const, interval: 1, index: "last" as const };
    expect(describeRecurrence({ pattern: { ...pattern, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"] } }, t)).toBe("Every month on the last weekday");
    expect(describeRecurrence({ pattern: { ...pattern, daysOfWeek: ["saturday", "sunday"] } }, t)).toBe("Every month on the last weekend day");
  });
});

describe("describeRecurrence with intervals and an end", () => {
  it("names the interval of relative and yearly patterns", () => {
    expect(describeRecurrence({ pattern: { type: "relativeMonthly", interval: 3, index: "second", daysOfWeek: ["tuesday"] } }, t)).toBe("Every 3 months on the second Tuesday");
    expect(describeRecurrence({ pattern: { type: "absoluteYearly", interval: 2, month: 3, dayOfMonth: 5 } }, t)).toBe("Every 2 years on 5 March");
    expect(describeRecurrence({ pattern: { type: "relativeYearly", interval: 2, month: 3, index: "last", daysOfWeek: ["friday"] } }, t)).toBe("Every 2 years on the last Friday of March");
    expect(describeRecurrence({ pattern: { type: "absoluteYearly", interval: 1, month: 3, dayOfMonth: 5 } }, t)).toBe("Every year on 5 March");
  });

  it("appends the end of the series", () => {
    const pattern = { type: "daily" as const, interval: 1 };
    expect(describeRecurrence({ pattern, range: { type: "endDate", startDate: "2026-01-01", endDate: "2027-03-31" } }, t)).toBe("Every day, until March 31, 2027");
    expect(describeRecurrence({ pattern, range: { type: "numbered", startDate: "2026-01-01", numberOfOccurrences: 10 } }, t)).toBe("Every day, 10 times");
    expect(describeRecurrence({ pattern, range: { type: "numbered", startDate: "2026-01-01", numberOfOccurrences: 1 } }, t)).toBe("Every day, once");
    expect(describeRecurrence({ pattern, range: { type: "noEnd", startDate: "2026-01-01", endDate: "0001-01-01" } }, t)).toBe("Every day");
  });
});

describe("availability grid", () => {
  const at = (time: string) => dayjs(`2026-11-30T${time}:00`);

  it("shows the working hours and widens them for the event", () => {
    const day = availabilityWindow(at("10:00"), at("11:00"), 8, 17);
    expect([day.from.hour(), day.slots]).toEqual([8, 18]);
    const late = availabilityWindow(at("21:00"), at("22:00"), 8, 17);
    expect([late.from.hour(), late.slots]).toEqual([8, 30]);
    const early = availabilityWindow(at("05:30"), at("06:00"), 8, 17);
    expect([early.from.hour(), early.slots]).toEqual([4, 26]);
  });

  it("covers the rest of the day for events that end on another one", () => {
    const multiDay = availabilityWindow(at("22:00"), at("22:00").add(2, "day"), 8, 17);
    expect([multiDay.from.hour(), multiDay.slots]).toEqual([8, 32]);
    const allDay = availabilityWindow(at("00:00"), at("00:00").add(1, "day"), 8, 17);
    expect([allDay.from.hour(), allDay.slots]).toEqual([0, 48]);
  });

  it("keeps the selection inside the grid", () => {
    const late = availabilityWindow(at("21:00"), at("22:00"), 8, 17);
    expect(availabilitySelection(late, at("21:00"), at("22:00"))).toEqual({ from: 26, to: 28 });
    const multiDay = availabilityWindow(at("22:00"), at("22:00").add(2, "day"), 8, 17);
    expect(availabilitySelection(multiDay, at("22:00"), at("22:00").add(2, "day"))).toEqual({ from: 28, to: 32 });
    expect(availabilitySelection(late, at("06:00"), at("07:00"))).toEqual({ from: 0, to: 0 });
  });

  it("builds the own availability from the events of the day", () => {
    const grid = { from: at("08:00"), slots: 6 };
    const events = [
      { start: at("08:30").toDate(), end: at("09:30").toDate(), showAs: "tentative" as const },
      { start: at("09:00").toDate(), end: at("09:15").toDate(), showAs: "busy" as const },
      { start: at("10:00").toDate(), end: at("12:00").toDate(), showAs: "oof" as const },
      { start: at("08:00").toDate(), end: at("11:00").toDate(), showAs: "free" as const },
      { start: at("08:00").toDate(), end: at("11:00").toDate(), showAs: "busy" as const, isCancelled: true },
    ];
    expect(availabilityFromEvents(events, grid)).toBe("012033");
  });
});

describe("splitting a series", () => {
  const weekly: PatternedRecurrence = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"] }, range: { type: "numbered", startDate: "2026-11-02", numberOfOccurrences: 10, recurrenceTimeZone: "W. Europe Standard Time" } };

  it("ends the series on the day before the occurrence", () => {
    expect(truncateRecurrence(weekly, "2026-11-16")).toEqual({ pattern: weekly.pattern, range: { type: "endDate", startDate: "2026-11-02", endDate: "2026-11-15", recurrenceTimeZone: "W. Europe Standard Time" } });
  });

  it("leaves nothing when the first occurrence goes too", () => {
    expect(truncateRecurrence(weekly, "2026-11-02")).toBeNull();
  });

  it("starts the rest at the occurrence with the occurrences that are left", () => {
    const rest = followingRecurrence(weekly, dayjs("2026-11-16T10:00:00"), 2);
    expect(rest.range).toMatchObject({ type: "numbered", startDate: "2026-11-16", numberOfOccurrences: 8 });
    expect(rest.pattern).toEqual(weekly.pattern);
    expect(weekly.range?.numberOfOccurrences).toBe(10);
  });

  it("counts the occurrences before a day by the pattern, so deleted ones count too", () => {
    const of = (pattern: PatternedRecurrence["pattern"], startDate = "2026-11-02"): PatternedRecurrence => ({ pattern, range: { type: "numbered", startDate, numberOfOccurrences: 10 } });
    expect(occurrencesBefore(weekly, "2026-11-30")).toBe(4);
    expect(occurrencesBefore(weekly, "2026-11-02")).toBe(0);
    expect(occurrencesBefore(of({ type: "daily", interval: 3 }), "2026-11-14")).toBe(4);
    // Across the end of summer time
    expect(occurrencesBefore(of({ type: "daily", interval: 1 }, "2026-10-20"), "2026-10-27")).toBe(7);
    // Monday the 2nd: Mon, Wed | Mon, Wed | Mon
    expect(occurrencesBefore(of({ type: "weekly", interval: 2, daysOfWeek: ["monday", "wednesday"], firstDayOfWeek: "sunday" }), "2026-12-02")).toBe(5);
    // Starts on a Wednesday, the Monday of that week is not part of the series
    expect(occurrencesBefore(of({ type: "weekly", interval: 1, daysOfWeek: ["monday", "wednesday"], firstDayOfWeek: "monday" }, "2026-11-04"), "2026-11-11")).toBe(2);
    // Sunday belongs to the week that Monday starts
    expect(occurrencesBefore(of({ type: "weekly", interval: 2, daysOfWeek: ["monday", "sunday"], firstDayOfWeek: "monday" }), "2026-11-16")).toBe(2);
    expect(occurrencesBefore(of({ type: "absoluteMonthly", interval: 2, dayOfMonth: 31 }, "2026-08-31"), "2027-02-28")).toBe(3);
    expect(occurrencesBefore(of({ type: "relativeMonthly", interval: 1, daysOfWeek: ["friday"], index: "last" }, "2026-11-27"), "2027-01-29")).toBe(2);
    expect(occurrencesBefore(of({ type: "absoluteYearly", interval: 1, dayOfMonth: 2, month: 11 }), "2029-11-02")).toBe(3);
  });

  it("reads the day of an occurrence in the zone of the series", () => {
    const master = { originalStartTimeZone: "Tokyo Standard Time", recurrence: { ...weekly, range: { ...weekly.range, recurrenceTimeZone: "Tokyo Standard Time" } } };
    // 00:30 in Tokyo is still the day before in Berlin
    expect(occurrenceDate({ start: { dateTime: "2026-11-15T16:30:00", timeZone: "Europe/Berlin" } }, master)).toBe("2026-11-16");
    // A moved exception counts with its original day
    expect(occurrenceDate({ start: { dateTime: "2026-11-18T10:00:00", timeZone: "Europe/Berlin" }, originalStart: "2026-11-15T15:30:00Z" } as any, master)).toBe("2026-11-16");
    expect(occurrenceDate({ isAllDay: true, start: { dateTime: "2026-11-16T00:00:00", timeZone: "Europe/Berlin" } }, master)).toBe("2026-11-16");
  });
});

describe("shiftEnd", () => {
  it("keeps the days of an all-day event across the end of DST", () => {
    // The 25th has 25 hours here
    expect(dayjs("2026-10-25T00:00:00").add(24, "hour").format("DD HH:mm")).toBe("25 23:00");
    const end = shiftEnd(dayjs("2026-10-20T00:00:00"), dayjs("2026-10-21T00:00:00"), dayjs("2026-10-25T00:00:00"), true);
    expect(end.format("YYYY-MM-DDTHH:mm")).toBe("2026-10-26T00:00");
  });

  it("keeps the duration of timed events, at least a quarter of an hour", () => {
    const start = dayjs("2026-10-20T10:00:00");
    expect(shiftEnd(start, start.add(90, "minute"), dayjs("2026-10-22T08:00:00"), false).format("YYYY-MM-DDTHH:mm")).toBe("2026-10-22T09:30");
    expect(shiftEnd(start, start.subtract(1, "day"), dayjs("2026-10-22T08:00:00"), false).format("HH:mm")).toBe("08:15");
    expect(shiftEnd(start, start.subtract(1, "day"), dayjs("2026-10-22T00:00:00"), true).format("YYYY-MM-DD")).toBe("2026-10-22");
  });
});

describe("eventChanges", () => {
  const start = { dateTime: "2026-11-30T10:00:00", timeZone: "Europe/Berlin" };
  const end = { dateTime: "2026-11-30T11:00:00", timeZone: "Europe/Berlin" };
  const saved = { subject: "Sync", start, end, isAllDay: false, location: { displayName: "Room 1" }, attendees: [], recurrence: null, categories: ["Blue"], reminderMinutesBeforeStart: 15 };

  it("is empty for an untouched event", () => {
    expect(eventChanges(saved, { ...saved, categories: ["Blue"], recurrence: undefined })).toEqual({});
  });

  it("only lists what differs", () => {
    expect(eventChanges(saved, { ...saved, reminderMinutesBeforeStart: 30, categories: [] })).toEqual({ reminderMinutesBeforeStart: 30, categories: [] });
  });

  it("sends start, end and the all-day flag together", () => {
    const later = { ...end, dateTime: "2026-11-30T12:00:00" };
    expect(eventChanges(saved, { ...saved, end: later })).toEqual({ start, end: later, isAllDay: false });
  });

  it("clears removed values with null", () => {
    expect(eventChanges(saved, { ...saved, location: undefined })).toEqual({ location: null });
  });
});

describe("onlineMeetingProviderOf", () => {
  it("uses the calendar's default provider when it is allowed", () => {
    expect(onlineMeetingProviderOf({ allowedOnlineMeetingProviders: ["skypeForConsumer", "teamsForBusiness"], defaultOnlineMeetingProvider: "teamsForBusiness" })).toBe("teamsForBusiness");
    expect(onlineMeetingProviderOf({ allowedOnlineMeetingProviders: ["skypeForConsumer"], defaultOnlineMeetingProvider: "unknown" })).toBe("skypeForConsumer");
  });

  it("has none for calendars without online meetings", () => {
    expect(onlineMeetingProviderOf({ allowedOnlineMeetingProviders: [], defaultOnlineMeetingProvider: "unknown" })).toBeUndefined();
    expect(onlineMeetingProviderOf(undefined)).toBeUndefined();
  });
});

describe("reminder and show-as options", () => {
  it("offers the event's own reminder next to the presets", () => {
    expect(reminderValues(15)).toEqual([-1, 0, 5, 10, 15, 30, 60, 120, 720, 1440, 2880, 10080, 20160]);
    expect(reminderValues(1080)).toContain(1080);
  });

  it("labels any number of minutes", () => {
    expect(reminderLabel(15, t)).toBe("15 minutes");
    expect(reminderLabel(10, t)).toBe("10 minutes");
    expect(reminderLabel(90, t)).toBe("90 minutes");
    expect(reminderLabel(1080, t)).toBe("18 hours");
    expect(reminderLabel(2880, t)).toBe("2 days");
    expect(reminderLabel(20160, t)).toBe("2 weeks");
    expect(reminderLabel(-1, t)).toBe("Don't remind me");
  });

  it("keeps a show-as value outside the list selectable", () => {
    expect(showAsOptions("busy")).toHaveLength(5);
    expect(showAsOptions("unknown").at(-1)).toEqual({ label: "Unknown", value: "unknown" });
  });
});

describe("week start of a recurrence", () => {
  it("names the week start preference like Graph", () => {
    expect(weekStartDay(0)).toBe("sunday");
    expect(weekStartDay(1)).toBe("monday");
    expect(weekStartDay(6)).toBe("saturday");
  });

  it("orders the weekdays from the first day of the week", () => {
    expect(weekdaysFrom("sunday")).toEqual(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]);
    expect(weekdaysFrom("monday")[0]).toBe("monday");
    expect(weekdaysFrom("saturday").slice(0, 3)).toEqual(["saturday", "sunday", "monday"]);
  });
});

describe("restoreTimes", () => {
  const range = (start: string, end: string) => ({ start: dayjs(start), end: dayjs(end) });
  const format = (r: { start: ReturnType<typeof dayjs>; end: ReturnType<typeof dayjs> }) => [r.start.format("YYYY-MM-DDTHH:mm"), r.end.format("YYYY-MM-DDTHH:mm")];

  it("brings back the times of day on the same dates", () => {
    const timed = range("2026-11-30T14:00:00", "2026-11-30T16:00:00");
    expect(format(restoreTimes(dayjs("2026-11-30T00:00:00"), dayjs("2026-11-30T00:00:00"), timed))).toEqual(["2026-11-30T14:00", "2026-11-30T16:00"]);
  });

  it("keeps a span of several days and follows changed dates", () => {
    const timed = range("2026-11-30T22:00:00", "2026-12-02T01:00:00");
    expect(format(restoreTimes(dayjs("2026-12-07T00:00:00"), dayjs("2026-12-09T00:00:00"), timed))).toEqual(["2026-12-07T22:00", "2026-12-09T01:00"]);
  });

  it("puts an end at midnight after the start again", () => {
    const timed = range("2026-11-30T20:00:00", "2026-12-01T00:00:00");
    expect(format(restoreTimes(dayjs("2026-11-30T00:00:00"), dayjs("2026-11-30T00:00:00"), timed))).toEqual(["2026-11-30T20:00", "2026-12-01T00:00"]);
  });
});

describe("attendeeList", () => {
  const person = (address: string) => ({ emailAddress: { address } });

  it("keeps rooms as resources and types everybody else by their list", () => {
    const saved = [{ ...person("Room1@example.com"), type: "resource" as const }, { ...person("bob@example.com"), type: "required" as const }];
    expect(attendeeList([person("room1@example.com"), person("bob@example.com"), person("new@example.com")], [person("eve@example.com")], saved).map(a => a.type))
      .toEqual(["resource", "required", "required", "optional"]);
  });

  it("lets a resource be made optional", () => {
    const saved = [{ ...person("room1@example.com"), type: "resource" as const }];
    expect(attendeeList([], [person("room1@example.com")], saved)).toEqual([{ ...person("room1@example.com"), type: "optional" }]);
  });
});

describe("scheduleAddresses", () => {
  it("lists every mailbox once, the own one first, whatever the casing", () => {
    const attendees = [{ emailAddress: { address: "Bob@Example.com" } }, { emailAddress: { address: "ME@example.com" } }, { emailAddress: { address: "bob@example.com" } }, { emailAddress: {} }];
    expect(scheduleAddresses("Me@Example.com", attendees)).toEqual(["me@example.com", "bob@example.com"]);
    expect(scheduleAddresses(undefined, attendees)).toEqual(["bob@example.com", "me@example.com"]);
  });
});

describe("replyAllAddresses", () => {
  it("lists organizer and attendees once, without rooms and the own mailbox", () => {
    const event = {
      organizer: { emailAddress: { address: "Ann@example.com" } },
      attendees: [
        { emailAddress: { address: "ann@example.com" } },
        { emailAddress: { address: "me@example.com" } },
        { emailAddress: { address: "bob@example.com" } },
        { type: "resource" as const, emailAddress: { address: "room@example.com" } },
        { emailAddress: {} },
      ],
    };
    expect(replyAllAddresses(event, "Me@Example.com")).toEqual(["Ann@example.com", "bob@example.com"]);
    expect(replyAllAddresses({}, "me@example.com")).toEqual([]);
  });
});

describe("moving an event to another calendar", () => {
  const plain = { id: "e1", type: "singleInstance" as const, isOrganizer: true, attendees: [] };

  it("only allows plain single events", () => {
    expect(isMovableEvent(plain)).toBe(true);
    expect(isMovableEvent({ ...plain, attendees: [{ emailAddress: { address: "bob@example.com" } }] })).toBe(false);
    expect(isMovableEvent(plain, true)).toBe(false);
    expect(isMovableEvent({ ...plain, isOrganizer: false })).toBe(false);
    expect(isMovableEvent({ ...plain, type: "occurrence", seriesMasterId: "m1" })).toBe(false);
    expect(isMovableEvent({ ...plain, type: "seriesMaster" })).toBe(false);
    expect(isMovableEvent({ ...plain, isOnlineMeeting: true })).toBe(false);
    expect(isMovableEvent({ ...plain, id: undefined })).toBe(false);
  });

  it("drops the values a new event cannot take", () => {
    expect(withoutNulls({ subject: "x", location: null, recurrence: undefined, attendees: [], isAllDay: false } as any)).toEqual({ subject: "x", attendees: [], isAllDay: false });
  });
});
