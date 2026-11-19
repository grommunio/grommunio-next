import { describe, expect, it } from "vitest";
import reducer, { roamingApplied } from "../calendarSlice";
import { DEFAULT_CALENDAR_PREFS, loadCalendarPrefs, loadRoamingStamp } from "../prefs";
import { parseRoaming, roamingPrefs } from "../roaming";

describe("calendar roaming settings", () => {
  it("keeps the sidebar and the working hours out", () => {
    const prefs = roamingPrefs({ ...DEFAULT_CALENDAR_PREFS, timeStep: 15 });
    expect(prefs.timeStep).toBe(15);
    expect(prefs).not.toHaveProperty("sidebarVisible");
    expect(prefs).not.toHaveProperty("workDays");
    expect(prefs).not.toHaveProperty("workDayStart");
  });

  it("takes only what it understands from the stored value", () => {
    const parsed = parseRoaming(JSON.stringify({
      updated: 42,
      prefs: { weekStartsOn: 0, showWeekNumbers: "yes", sidebarVisible: false, unknown: 1 },
    }), DEFAULT_CALENDAR_PREFS);
    expect(parsed).toEqual({ updated: 42, prefs: { weekStartsOn: 0 } });
  });

  it("rejects values that are no settings", () => {
    expect(parseRoaming(null, DEFAULT_CALENDAR_PREFS)).toBeNull();
    expect(parseRoaming("not json", DEFAULT_CALENDAR_PREFS)).toBeNull();
    expect(parseRoaming(JSON.stringify({ prefs: {} }), DEFAULT_CALENDAR_PREFS)).toBeNull();
  });

  it("applies newer settings and stores them locally", () => {
    const state = reducer(undefined, roamingApplied({ updated: 1234, prefs: { showWeekNumbers: true } }));
    expect(state.prefs.showWeekNumbers).toBe(true);
    expect(state.prefs.sidebarVisible).toBe(DEFAULT_CALENDAR_PREFS.sidebarVisible);
    expect(loadCalendarPrefs().showWeekNumbers).toBe(true);
    expect(loadRoamingStamp()).toBe(1234);
  });
});
