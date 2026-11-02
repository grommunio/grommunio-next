import { describe, expect, it } from "vitest";
import type { PatternedRecurrence } from "microsoft-graph";

// Node re-reads TZ on assignment, so this file runs in a zone with DST
process.env.TZ = "Europe/Berlin";

import { dayjs } from "../dates";
import { alignRecurrence, eventChanges, onlineMeetingProviderOf, reminderLabel, reminderValues, shiftEnd, showAsOptions, weekIndexOf } from "../eventUtils";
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
