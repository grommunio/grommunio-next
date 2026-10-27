import { describe, expect, it } from "vitest";
import { applyWeekStart } from "../dates";
import { createLocalizer } from "../localizer";

// Node re-reads TZ on assignment, so this file runs in a zone with an offset and DST
process.env.TZ = "Europe/Berlin";

const stamp = (d: Date | null) => d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`;

describe("calendar localizer", () => {
  const localizer = createLocalizer(1);

  it("runs in a zone with a UTC offset", () => {
    expect(new Date(2026, 10, 30).getTimezoneOffset()).toBe(-60);
  });

  it("merges date and time without shifting by the UTC offset", () => {
    const day = new Date(2026, 10, 30, 15, 20);
    expect(stamp(localizer.merge(day, new Date(2020, 0, 1, 0, 0)))).toBe("2026-11-30 0:0");
    expect(stamp(localizer.merge(day, new Date(2020, 0, 1, 23, 59)))).toBe("2026-11-30 23:59");
  });

  it("starts days and weeks at local midnight around DST changes", () => {
    expect(stamp(localizer.startOf(new Date(2026, 2, 29, 10, 15), "day"))).toBe("2026-3-29 0:0");
    expect(stamp(localizer.startOf(new Date(2026, 9, 25, 10, 15), "day"))).toBe("2026-10-25 0:0");
    // A week that starts on the day the clocks change
    applyWeekStart(0);
    const startOf = localizer.startOf as (date: Date, unit: string) => Date;
    expect(stamp(startOf(new Date(2026, 9, 28, 10, 15), "week"))).toBe("2026-10-25 0:0");
  });

  it("uses the configured week start", () => {
    expect(localizer.startOfWeek("en")).toBe(1);
    expect(createLocalizer(0).startOfWeek("en")).toBe(0);
  });
});
