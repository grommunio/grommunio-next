import { describe, expect, it } from "vitest";
import { AGENDA_DAYS, applyWeekStart, formatDayRange, fromZoneWallTime, timeZoneOptions, toZoneWallTime, utcOffsetLabel, viewRange, weekNumber, dateToGraphDate, dayjs, formatDuration, formatEventRange, graphAllDayToDate, graphDateToDate, graphEventRange, ianaTimeZone, originalZoneRange, roundToStep, workWeekRange } from "../dates";

describe("graphDateToDate", () => {
  it("interprets wall clock times without zone as local time", () => {
    const date = graphDateToDate({ dateTime: "2024-09-11T10:30:00.0000000", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    expect(date.getHours()).toBe(10);
    expect(date.getMinutes()).toBe(30);
  });

  it("converts UTC values", () => {
    const date = graphDateToDate({ dateTime: "2024-09-11T10:30:00.0000000", timeZone: "UTC" });
    expect(date.toISOString()).toBe("2024-09-11T10:30:00.000Z");
  });

  it("converts Windows zone names", () => {
    expect(graphDateToDate({ dateTime: "2024-09-11T10:30:00.0000000", timeZone: "Pacific Standard Time" }).toISOString()).toBe("2024-09-11T17:30:00.000Z");
    expect(graphDateToDate({ dateTime: "2024-01-11T10:30:00", timeZone: "W. Europe Standard Time" }).toISOString()).toBe("2024-01-11T09:30:00.000Z");
    expect(graphDateToDate({ dateTime: "2024-09-11T10:30:00", timeZone: "tzone://Microsoft/Utc" }).toISOString()).toBe("2024-09-11T10:30:00.000Z");
  });

  it("maps zone names to IANA and rejects unknown ones", () => {
    expect(ianaTimeZone("W. Europe Standard Time")).toBe("Europe/Berlin");
    expect(ianaTimeZone("Europe/Vienna")).toBe("Europe/Vienna");
    expect(ianaTimeZone("Customized Time Zone")).toBeUndefined();
    expect(ianaTimeZone(undefined)).toBeUndefined();
  });

  it("returns an invalid date for missing input", () => {
    expect(isNaN(graphDateToDate(undefined).getTime())).toBe(true);
  });
});

describe("dateToGraphDate", () => {
  it("formats without offset and starts all-day events at midnight", () => {
    const d = dayjs("2024-09-11T10:30:00");
    expect(dateToGraphDate(d).dateTime).toBe("2024-09-11T10:30:00");
    expect(dateToGraphDate(d, true).dateTime).toBe("2024-09-11T00:00:00");
    expect(dateToGraphDate(d).timeZone).toBeTruthy();
  });
});

describe("roundToStep", () => {
  it("rounds up to the next step", () => {
    expect(roundToStep(dayjs("2024-09-11T10:01:00")).format("HH:mm")).toBe("10:30");
    expect(roundToStep(dayjs("2024-09-11T10:30:00")).format("HH:mm")).toBe("10:30");
    expect(roundToStep(dayjs("2024-09-11T10:31:00"), 15).format("HH:mm")).toBe("10:45");
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    const start = new Date("2024-09-11T10:00:00");
    expect(formatDuration(start, new Date("2024-09-11T10:45:00"), "en-US")).toBe("45 min");
    expect(formatDuration(start, new Date("2024-09-11T12:30:00"), "en-US")).toBe("2 hr 30 min");
    expect(formatDuration(start, new Date("2024-09-13T10:00:00"), "en-US")).toBe("2 days");
    expect(formatDuration(start, new Date("2024-09-11T12:00:00"), "de-DE")).toBe("2 Std.");
  });

  it("formats ranges, treating the all-day end as exclusive", () => {
    const single = formatEventRange(new Date("2024-09-11T00:00:00"), new Date("2024-09-12T00:00:00"), true);
    expect(single).not.toContain("–");
    const multi = formatEventRange(new Date("2024-09-11T00:00:00"), new Date("2024-09-14T00:00:00"), true);
    expect(multi).toContain("–");
    const timed = formatEventRange(new Date("2024-09-11T10:00:00"), new Date("2024-09-11T11:00:00"), false);
    expect(timed).toContain("–");
  });
});

describe("all-day events", () => {
  const local = (dateTime: string) => ({ dateTime, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const day = (d: Date) => dayjs(d).format("YYYY-MM-DD HH:mm");

  it("snaps values shifted by another zone to the nearest local midnight", () => {
    expect(day(graphAllDayToDate(local("2024-09-11T00:00:00.0000000")))).toBe("2024-09-11 00:00");
    expect(day(graphAllDayToDate(local("2024-09-11T06:00:00.0000000")))).toBe("2024-09-11 00:00");
    expect(day(graphAllDayToDate(local("2024-09-10T23:00:00.0000000")))).toBe("2024-09-11 00:00");
    expect(isNaN(graphAllDayToDate(undefined).getTime())).toBe(true);
  });

  it("keeps a shifted all-day event on a single day", () => {
    const range = graphEventRange({ isAllDay: true, start: local("2024-09-11T06:00:00.0000000"), end: local("2024-09-12T06:00:00.0000000") });
    expect(day(range.start)).toBe("2024-09-11 00:00");
    expect(day(range.end)).toBe("2024-09-12 00:00");
    expect(formatEventRange(range.start, range.end, true)).not.toContain("–");
  });

  it("never returns an empty all-day range", () => {
    const range = graphEventRange({ isAllDay: true, start: local("2024-09-11T00:00:00"), end: local("2024-09-11T00:00:00") });
    expect(day(range.end)).toBe("2024-09-12 00:00");
  });

  it("leaves timed events untouched", () => {
    const range = graphEventRange({ start: local("2024-09-11T06:00:00"), end: local("2024-09-11T07:30:00") });
    expect(day(range.start)).toBe("2024-09-11 06:00");
    expect(day(range.end)).toBe("2024-09-11 07:30");
  });
});

describe("workWeekRange", () => {
  const days = (date: string, weekStartsOn: number, workDays: number[]) => workWeekRange(new Date(date), weekStartsOn, workDays).map(d => dayjs(d).format("ddd D"));

  it("shows the configured work days of the week", () => {
    expect(days("2026-12-02T10:00:00", 1, [1, 2, 3, 4, 5])).toEqual(["Mon 30", "Tue 1", "Wed 2", "Thu 3", "Fri 4"]);
    expect(days("2026-12-02T10:00:00", 0, [0, 1, 2, 3, 4])).toEqual(["Sun 29", "Mon 30", "Tue 1", "Wed 2", "Thu 3"]);
    expect(days("2026-12-06T10:00:00", 1, [1, 2, 3, 4, 5, 6])).toEqual(["Mon 30", "Tue 1", "Wed 2", "Thu 3", "Fri 4", "Sat 5"]);
  });

  it("falls back to the whole week without work days", () => {
    expect(days("2026-12-02T10:00:00", 1, [])).toHaveLength(7);
  });
});

describe("formatEventRange with a time format", () => {
  it("uses the given pattern for times", () => {
    const start = new Date("2024-09-11T14:05:00");
    expect(formatEventRange(start, new Date("2024-09-11T15:00:00"), false, "HH:mm")).toContain("14:05 – 15:00");
    expect(formatEventRange(start, new Date("2024-09-12T15:00:00"), false, "h:mm A")).toContain("2:05 PM");
  });
});

describe("weekNumber", () => {
  it("counts from the week with 1 January unless weeks start on Monday", () => {
    // 1 January 2027 is a Friday
    expect(weekNumber(new Date(2027, 0, 4), 1)).toBe(1);
    expect(weekNumber(new Date(2027, 0, 1), 1)).toBe(53);
    expect(weekNumber(new Date(2027, 0, 1), 0)).toBe(1);
    expect(weekNumber(new Date(2026, 11, 27), 0)).toBe(1);
    expect(weekNumber(new Date(2026, 11, 26), 0)).toBe(52);
    expect(weekNumber(new Date(2027, 0, 3), 0)).toBe(2);
    expect(weekNumber(new Date(2027, 0, 1), 6)).toBe(1);
    expect(weekNumber(new Date(2027, 0, 2), 6)).toBe(2);
  });

  it("matches the week numbers dayjs gives the mini calendar", () => {
    [1, 0, 6].forEach(weekStart => {
      applyWeekStart(weekStart);
      for (let day = dayjs(new Date(2024, 11, 15)); day.year() < 2029; day = day.add(1, "day")) {
        if (weekNumber(day, weekStart) !== day.week()) throw new Error(`${day.format("YYYY-MM-DD")} with week start ${weekStart}`);
      }
    });
    applyWeekStart(0);
  });
});

describe("formatDayRange", () => {
  it("collapses and orders the parts per language", () => {
    expect(formatDayRange(new Date(2026, 11, 7), new Date(2026, 11, 13), "de")).toMatch(/^7\.\s*–\s*13\. Dezember 2026$/);
    expect(formatDayRange(new Date(2026, 10, 30), new Date(2026, 11, 6), "de")).toMatch(/^30\. November\s*–\s*6\. Dezember 2026$/);
    expect(formatDayRange(new Date(2026, 10, 30), new Date(2026, 11, 6), "en-US")).toMatch(/^November 30\s*–\s*December 6, 2026$/);
  });

  it("falls back to the browser language for an unknown tag", () => {
    expect(formatDayRange(new Date(2026, 11, 7), new Date(2026, 11, 13), "not_a_tag")).toContain("2026");
  });
});

describe("viewRange", () => {
  const days = (range: { start: Date; end: Date }) => Math.round(dayjs(range.end).diff(range.start, "day", true));

  it("covers exactly the days the agenda steps by", () => {
    const first = viewRange("agenda", new Date(2026, 1, 1), 1);
    const next = viewRange("agenda", dayjs(first.start).add(AGENDA_DAYS, "day").toDate(), 1);
    expect(days(first)).toBe(AGENDA_DAYS);
    expect(dayjs(next.start).diff(first.end, "millisecond")).toBe(1);
  });

  it("spans the configured number of days in the day view", () => {
    expect(days(viewRange("day", new Date(2026, 5, 10, 15), 1))).toBe(1);
    const three = viewRange("day", new Date(2026, 5, 10, 15), 1, 3);
    expect(dayjs(three.start).format("YYYY-MM-DD HH:mm")).toBe("2026-06-10 00:00");
    expect(dayjs(three.end).format("YYYY-MM-DD")).toBe("2026-06-12");
  });

  it("starts weeks and the month grid on the configured day", () => {
    expect(dayjs(viewRange("week", new Date(2026, 5, 10), 0).start).format("YYYY-MM-DD")).toBe("2026-06-07");
    expect(dayjs(viewRange("month", new Date(2026, 5, 10), 1).start).format("YYYY-MM-DD")).toBe("2026-06-01");
    expect(days(viewRange("month", new Date(2026, 5, 10), 1))).toBe(42);
  });
});

describe("event time zones", () => {
  it("labels the wall clock time with the given zone", () => {
    expect(dateToGraphDate(dayjs("2024-07-01T09:00:00"), false, "America/New_York")).toEqual({ dateTime: "2024-07-01T09:00:00", timeZone: "America/New_York" });
  });

  it("converts between moments and the wall clock of a zone", () => {
    expect(toZoneWallTime(new Date("2024-07-01T13:00:00Z"), "America/New_York").format("YYYY-MM-DD HH:mm")).toBe("2024-07-01 09:00");
    expect(fromZoneWallTime(dayjs("2024-07-01T09:00:00"), "America/New_York").toISOString()).toBe("2024-07-01T13:00:00.000Z");
    // Winter time, and a date line in between
    expect(fromZoneWallTime(dayjs("2024-01-15T09:00:00"), "America/New_York").toISOString()).toBe("2024-01-15T14:00:00.000Z");
    expect(toZoneWallTime(new Date("2024-07-01T22:30:00Z"), "Asia/Tokyo").format("YYYY-MM-DD HH:mm")).toBe("2024-07-02 07:30");
  });

  it("offers the browser zone, UTC and the zone of the event", () => {
    const zones = timeZoneOptions("Etc/GMT+12");
    expect(zones).toContain("UTC");
    expect(zones).toContain("Etc/GMT+12");
    expect(zones).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(new Set(zones).size).toBe(zones.length);
  });

  it("formats the offset of a zone", () => {
    expect(utcOffsetLabel("UTC")).toBe("UTC+00:00");
    expect(utcOffsetLabel("Asia/Kolkata", new Date("2024-07-01T12:00:00Z"))).toBe("UTC+05:30");
    expect(utcOffsetLabel("America/New_York", new Date("2024-01-15T12:00:00Z"))).toBe("UTC-05:00");
  });
});

describe("originalZoneRange", () => {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start = new Date("2024-07-01T06:30:00Z");
  // A zone whose clock differs from the local one
  const zone = utcOffsetLabel(local, start) === "UTC+05:30" ? "Asia/Tokyo" : "Asia/Kolkata";
  const windowsZone = zone === "Asia/Tokyo" ? "Tokyo Standard Time" : "India Standard Time";
  const event = { start: { dateTime: "2024-07-01T06:30:00", timeZone: "UTC" }, end: { dateTime: "2024-07-01T07:30:00", timeZone: "UTC" } };

  it("shows the times of the zone an event was created in", () => {
    const range = originalZoneRange({ ...event, originalStartTimeZone: windowsZone }, "HH:mm");
    expect(range).toBe(zone === "Asia/Tokyo" ? "15:30 – 16:30 (Asia/Tokyo, UTC+09:00)" : "12:00 – 13:00 (Asia/Kolkata, UTC+05:30)");
  });

  it("stays quiet for local, UTC, unknown and all-day events", () => {
    expect(originalZoneRange({ ...event, originalStartTimeZone: local })).toBeUndefined();
    expect(originalZoneRange({ ...event, originalStartTimeZone: "UTC" })).toBeUndefined();
    expect(originalZoneRange({ ...event, originalStartTimeZone: "Nowhere" })).toBeUndefined();
    expect(originalZoneRange({ ...event, isAllDay: true, originalStartTimeZone: windowsZone })).toBeUndefined();
  });
});
