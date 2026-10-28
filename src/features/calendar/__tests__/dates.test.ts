import { describe, expect, it } from "vitest";
import { dateToGraphDate, dayjs, formatDuration, formatEventRange, graphAllDayToDate, graphDateToDate, graphEventRange, ianaTimeZone, roundToStep, workWeekRange } from "../dates";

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
    expect(formatDuration(start, new Date("2024-09-11T10:45:00"))).toBe("45 min");
    expect(formatDuration(start, new Date("2024-09-11T12:30:00"))).toBe("2 h 30 min");
    expect(formatDuration(start, new Date("2024-09-13T10:00:00"))).toBe("2 d");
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
