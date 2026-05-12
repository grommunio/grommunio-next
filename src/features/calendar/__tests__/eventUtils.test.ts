import { describe, expect, it } from "vitest";
import type { PatternedRecurrence } from "microsoft-graph";
import { applyWeekStart, browserTimeZone, dayjs } from "../dates";
import {
  alignRecurrence, availabilityRanges, duplicatePayload, isAllDaySelection, isWorkingTime, matchesSearch, safeHttpUrl, sameDomain, timePattern,
  toExclusiveAllDayEnd, toInclusiveAllDayEnd, workingTime,
} from "../eventUtils";

describe("all-day end conversion", () => {
  it("shows the last day of a Graph all-day event", () => {
    const start = dayjs("2024-09-11T00:00:00");
    expect(toInclusiveAllDayEnd(start, dayjs("2024-09-12T00:00:00")).format("YYYY-MM-DD")).toBe("2024-09-11");
    expect(toInclusiveAllDayEnd(start, dayjs("2024-09-14T00:00:00")).format("YYYY-MM-DD")).toBe("2024-09-13");
  });

  it("never ends before the start and handles timed ends", () => {
    const start = dayjs("2024-09-11T10:00:00");
    expect(toInclusiveAllDayEnd(start, dayjs("2024-09-11T11:00:00")).format("YYYY-MM-DD")).toBe("2024-09-11");
    expect(toInclusiveAllDayEnd(start, dayjs("2024-09-11T00:00:00")).format("YYYY-MM-DD")).toBe("2024-09-11");
  });

  it("always sends an exclusive end and round-trips", () => {
    expect(toExclusiveAllDayEnd(dayjs("2024-09-11T00:00:00")).format("YYYY-MM-DDTHH:mm")).toBe("2024-09-12T00:00");
    expect(toExclusiveAllDayEnd(dayjs("2024-09-12T15:00:00")).format("YYYY-MM-DDTHH:mm")).toBe("2024-09-13T00:00");
    const start = dayjs("2024-09-11T00:00:00");
    const graphEnd = dayjs("2024-09-14T00:00:00");
    expect(toExclusiveAllDayEnd(toInclusiveAllDayEnd(start, graphEnd)).isSame(graphEnd)).toBe(true);
  });
});

describe("isAllDaySelection", () => {
  const day = (d: string) => new Date(`${d}T00:00:00`);

  it("detects all-day row selections in time grid views", () => {
    expect(isAllDaySelection("week", { start: day("2024-09-11"), end: day("2024-09-12"), slots: [day("2024-09-11")], action: "click" })).toBe(true);
    expect(isAllDaySelection("week", { start: day("2024-09-11"), end: day("2024-09-13"), slots: [day("2024-09-11"), day("2024-09-12")], action: "select" })).toBe(true);
  });

  it("treats time grid selections as timed", () => {
    const start = new Date("2024-09-11T10:00:00");
    const end = new Date("2024-09-11T11:00:00");
    expect(isAllDaySelection("day", { start, end, slots: [start, new Date("2024-09-11T10:30:00"), end], action: "select" })).toBe(false);
    const slots = Array.from({ length: 49 }, (_, i) => dayjs("2024-09-11T00:00:00").add(i * 30, "minute").toDate());
    expect(isAllDaySelection("day", { start: day("2024-09-11"), end: day("2024-09-12"), slots, action: "select" })).toBe(false);
  });

  it("only uses multi-day selections in month view", () => {
    expect(isAllDaySelection("month", { start: day("2024-09-11"), end: day("2024-09-12"), slots: [day("2024-09-11")], action: "click" })).toBe(false);
    expect(isAllDaySelection("month", { start: day("2024-09-11"), end: day("2024-09-14"), slots: [day("2024-09-11"), day("2024-09-12"), day("2024-09-13")], action: "select" })).toBe(true);
  });
});

describe("alignRecurrence", () => {
  const monthly: PatternedRecurrence = {
    pattern: { type: "absoluteMonthly", interval: 1, dayOfMonth: 11, firstDayOfWeek: "monday" },
    range: { type: "endDate", startDate: "2024-09-11", endDate: "2024-12-31" },
  };

  it("moves range.startDate and the pattern to the new start", () => {
    const aligned = alignRecurrence(monthly, dayjs("2024-09-20T10:00:00"));
    expect(aligned.range?.startDate).toBe("2024-09-20");
    expect(aligned.range?.endDate).toBe("2024-12-31");
    expect(aligned.pattern?.dayOfMonth).toBe(20);
    expect(monthly.range?.startDate).toBe("2024-09-11");
  });

  it("recomputes relative and yearly patterns", () => {
    const relative = alignRecurrence({ pattern: { type: "relativeYearly", interval: 1, daysOfWeek: ["monday"], index: "first", month: 1 }, range: { type: "noEnd", startDate: "2024-01-01" } },
      dayjs("2024-09-29T09:00:00"));
    expect(relative.pattern).toMatchObject({ daysOfWeek: ["sunday"], index: "last", month: 9 });
  });

  it("keeps the end date after the start", () => {
    const aligned = alignRecurrence(monthly, dayjs("2025-02-01T09:00:00"));
    expect(aligned.range?.endDate).toBe("2025-02-01");
  });
});

describe("misc helpers", () => {
  it("only accepts http(s) join links", () => {
    expect(safeHttpUrl("https://meet.example.com/abc")).toBe("https://meet.example.com/abc");
    expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl("not a url")).toBeUndefined();
    expect(safeHttpUrl(null)).toBeUndefined();
  });

  it("compares mail domains", () => {
    expect(sameDomain("a@Example.com", "b@example.com")).toBe(true);
    expect(sameDomain("a@example.org", "b@example.com")).toBe(false);
    expect(sameDomain("a@example.org", undefined)).toBe(false);
  });

  it("collapses availability views", () => {
    expect(availabilityRanges("0022100")).toEqual([{ from: 2, to: 4, code: "2" }, { from: 4, to: 5, code: "1" }]);
    expect(availabilityRanges("000")).toEqual([]);
  });

  it("applies the week start preference to dayjs", () => {
    const wednesday = dayjs("2024-09-11T12:00:00");
    applyWeekStart(1);
    expect(wednesday.startOf("week").format("YYYY-MM-DD")).toBe("2024-09-09");
    applyWeekStart(0);
    expect(wednesday.startOf("week").format("YYYY-MM-DD")).toBe("2024-09-08");
    applyWeekStart(6);
    expect(wednesday.startOf("week").format("YYYY-MM-DD")).toBe("2024-09-07");
    applyWeekStart(0);
  });
});

import { weekNumber } from "../dates";
import { refusesLookups } from "../eventUtils";

describe("weekNumber", () => {
  it("uses ISO weeks when weeks start on Monday", () => {
    // 2024-12-30 belongs to ISO week 1 of 2025
    expect(weekNumber(new Date("2024-12-30T12:00:00"), 1)).toBe(1);
    expect(weekNumber(new Date("2024-10-28T12:00:00"), 1)).toBe(44);
  });
});

describe("working hours", () => {
  const prefs = { workDays: [1, 2, 3, 4, 5], workDayStart: 8, workDayEnd: 17 };
  const localMinutes = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };

  it("falls back to the local preferences without mailbox hours", () => {
    expect(workingTime(undefined, prefs)).toEqual({ days: [1, 2, 3, 4, 5], start: 480, end: 1020 });
    expect(workingTime({ daysOfWeek: [], startTime: "09:00:00", endTime: "17:00:00" }, prefs).start).toBe(480);
  });

  it("keeps half hours and the mailbox days", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const result = workingTime({ daysOfWeek: ["sunday", "monday", "saturday"], startTime: "08:30:00.0000000", endTime: "17:30:00.0000000", timeZone: { name: zone } }, prefs);
    expect(result).toEqual({ days: [0, 1, 6], start: 510, end: 1050 });
  });

  it("shifts the hours from the mailbox zone to the browser zone", () => {
    const reference = new Date("2024-09-11T12:00:00");
    const day = dayjs(reference).format("YYYY-MM-DD");
    const result = workingTime({ daysOfWeek: ["monday"], startTime: "08:30:00", endTime: "17:00:00", timeZone: { name: "UTC" } }, prefs, reference);
    expect(result.start).toBe(localMinutes(`${day}T08:30:00Z`));
    expect(result.end).toBe(localMinutes(`${day}T17:00:00Z`) || 1440);
  });

  it("compares minutes and handles hours that wrap around midnight", () => {
    const wednesday = (time: string) => new Date(`2024-09-11T${time}:00`);
    const day = { days: [3], start: 510, end: 1050 };
    expect(isWorkingTime(day, wednesday("08:00"))).toBe(false);
    expect(isWorkingTime(day, wednesday("08:30"))).toBe(true);
    expect(isWorkingTime(day, wednesday("17:00"))).toBe(true);
    expect(isWorkingTime(day, wednesday("17:30"))).toBe(false);
    expect(isWorkingTime(day, new Date("2024-09-12T09:00:00"))).toBe(false);
    const night = { days: [3], start: 1320, end: 360 };
    expect(isWorkingTime(night, wednesday("23:00"))).toBe(true);
    expect(isWorkingTime(night, wednesday("05:30"))).toBe(true);
    expect(isWorkingTime(night, wednesday("12:00"))).toBe(false);
  });
});

describe("timePattern", () => {
  it("translates the mailbox format and defaults to the locale's", () => {
    expect(timePattern("h:mm tt")).toBe("h:mm A");
    expect(timePattern("HH:mm")).toBe("HH:mm");
    expect(timePattern(undefined)).toBe("LT");
  });
});

describe("matchesSearch", () => {
  const event = { subject: "Budget Review", location: { displayName: "Room Vienna" }, bodyPreview: "Quarterly numbers", organizer: { emailAddress: { name: "Ada" } } };

  it("looks at subject, location, body and organizer", () => {
    expect(matchesSearch(event, "budget")).toBe(true);
    expect(matchesSearch(event, " VIENNA ")).toBe(true);
    expect(matchesSearch(event, "quarterly")).toBe(true);
    expect(matchesSearch(event, "ada")).toBe(true);
    expect(matchesSearch(event, "lunch")).toBe(false);
    expect(matchesSearch({}, "x")).toBe(false);
  });
});

describe("duplicatePayload", () => {
  it("copies the content without ids, attendees or the series", () => {
    const start = { dateTime: "2024-09-11T10:00:00", timeZone: "UTC" };
    const copy = duplicatePayload({
      id: "e1", subject: "Sync", start, end: start, isAllDay: false, showAs: "busy", categories: ["Blue"], seriesMasterId: "m1", type: "occurrence",
      attendees: [{ emailAddress: { address: "a@example.com" } }], recurrence: null, iCalUId: "uid", body: { contentType: "html", content: "<p>x</p>" },
    });
    expect(copy).toEqual({ subject: "Sync", start, end: start, isAllDay: false, showAs: "busy", categories: ["Blue"], body: { contentType: "html", content: "<p>x</p>" } });
  });

  // Created in New York, read in Berlin: the server only takes midnight
  it("moves an all-day event that reads shifted back to whole days", () => {
    const timeZone = browserTimeZone();
    const copy = duplicatePayload({
      subject: "Trip", isAllDay: true,
      start: { dateTime: "2026-07-06T06:00:00.0000000", timeZone }, end: { dateTime: "2026-07-07T06:00:00.0000000", timeZone },
    });
    expect(copy.start).toEqual({ dateTime: "2026-07-06T00:00:00", timeZone });
    expect(copy.end).toEqual({ dateTime: "2026-07-07T00:00:00", timeZone });
    const late = duplicatePayload({
      isAllDay: true, start: { dateTime: "2026-07-05T18:00:00", timeZone }, end: { dateTime: "2026-07-05T18:00:00", timeZone },
    });
    expect(late.start?.dateTime).toBe("2026-07-06T00:00:00");
    expect(late.end?.dateTime).toBe("2026-07-07T00:00:00");
  });
});

describe("refusesLookups", () => {
  it("takes a refused request for what it is on an organisation account", () => {
    // More addresses than the server takes, or one it cannot read
    expect(refusesLookups({ status: 400 }, false)).toBe(false);
    expect(refusesLookups({ status: 404 }, false)).toBe(false);
    expect(refusesLookups({ status: 429 }, false)).toBe(false);
    expect(refusesLookups({ status: 503 }, false)).toBe(false);
    expect(refusesLookups(new Error("offline"), false)).toBe(false);
  });

  it("stops asking where the account may not look other people up", () => {
    expect(refusesLookups({ status: 403 }, false)).toBe(true);
    expect(refusesLookups({ status: 400 }, true)).toBe(true);
    expect(refusesLookups({ status: 429 }, true)).toBe(false);
    expect(refusesLookups({ status: 500 }, true)).toBe(false);
  });
});
