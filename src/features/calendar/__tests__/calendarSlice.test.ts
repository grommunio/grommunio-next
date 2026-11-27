import { describe, expect, it } from "vitest";
import reducer, { addSharedCalendar, calendarColor, CALENDAR_COLORS, createCalendar, createCalendarGroup, deleteCalendar, deleteCalendarGroup, groupCalendars, loadCalendarGroups, loadCalendars, nextCalendarColor, renameCalendarGroup, loadEvents, makeSelectCalendarEvents, removeSharedCalendar, selectCalendarLoadFailed, selectCalendarLoading, toggleCalendarVisible } from "../calendarSlice";
import type { RootState } from "../../../store";

describe("calendar reducer", () => {
  const initial = reducer(undefined, { type: "init" });
  const week1 = { start: "2024-09-09T00:00:00.000Z", end: "2024-09-16T00:00:00.000Z" };
  const week2 = { start: "2024-09-16T00:00:00.000Z", end: "2024-09-23T00:00:00.000Z" };

  it("ignores responses for a range that is no longer requested", () => {
    let state = reducer(initial, loadEvents.pending("r1", { ...week1, calendarIds: ["cal"] }));
    state = reducer(state, loadEvents.pending("r2", { ...week2, calendarIds: ["cal"] }));
    state = reducer(state, loadEvents.fulfilled({ ...week2, byCalendar: { cal: [{ id: "new" }] }, errors: {} }, "r2", { ...week2, calendarIds: ["cal"] }));
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { cal: [{ id: "old" }] }, errors: {} }, "r1", { ...week1, calendarIds: ["cal"] }));
    expect(state.range).toEqual(week2);
    expect(state.events.cal.map(e => e.id)).toEqual(["new"]);
    expect(state.loading).toEqual({});
  });

  it("keeps the loading state when a stale request fails", () => {
    let state = reducer(initial, loadEvents.pending("r1", { ...week1, calendarIds: ["cal"] }));
    state = reducer(state, loadEvents.pending("r2", { ...week2, calendarIds: ["cal"] }));
    state = reducer(state, loadEvents.rejected(new Error("x"), "r1", { ...week1, calendarIds: ["cal"] }, "x"));
    expect(state.loading.cal).toBe("r2");
    expect(state.error).toBeUndefined();
  });

  it("stops loading when a calendar is hidden while a stale request is running", () => {
    let state = reducer(initial, loadCalendars.fulfilled([{ id: "a", isDefaultCalendar: true }, { id: "b" }], "r"));
    state = { ...state, visibleCalendarIds: ["a", "b"] };
    state = reducer(state, loadEvents.pending("r1", week1));
    state = reducer(state, toggleCalendarVisible("b"));
    expect(state.loading).toEqual({ a: "r1" });
    state = reducer(state, loadEvents.pending("r2", week2));
    state = reducer(state, loadEvents.fulfilled({ ...week2, byCalendar: { a: [] }, errors: {} }, "r2", week2));
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { a: [], b: [] }, errors: {} }, "r1", week1));
    expect(selectCalendarLoading({ calendar: state } as RootState)).toBe(false);
    expect(state.range).toEqual(week2);
  });

  it("clears the loading state of a stale request that nothing replaced", () => {
    let state = reducer(initial, loadEvents.pending("r1", { ...week1, calendarIds: ["a", "b"] }));
    state = reducer(state, loadEvents.pending("r2", { ...week2, calendarIds: ["a"] }));
    state = reducer(state, loadEvents.fulfilled({ ...week2, byCalendar: { a: [] }, errors: {} }, "r2", { ...week2, calendarIds: ["a"] }));
    expect(state.loading).toEqual({ b: "r1" });
    state = reducer(state, loadEvents.rejected(new Error("x"), "r1", { ...week1, calendarIds: ["a", "b"] }, "x"));
    expect(state.loading).toEqual({});
    expect(state.error).toBeUndefined();
  });

  it("counts saved changes", () => {
    const state = reducer(initial, { type: "calendar/deleteEvent/fulfilled", payload: "e1" });
    expect(state.changes).toBe(initial.changes + 1);
  });

  it("adds, shows and removes shared calendars", () => {
    let state = reducer(initial, loadCalendars.fulfilled([{ id: "own", name: "Calendar", isDefaultCalendar: true }], "r"));
    state = reducer(state, addSharedCalendar.fulfilled({ address: "bob@example.com", name: "Bob" }, "r", { address: "Bob@example.com" }));
    expect(state.calendars.map(c => c.id)).toEqual(["own", "shared:bob@example.com"]);
    expect(state.visibleCalendarIds).toContain("shared:bob@example.com");
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { "shared:bob@example.com": [] }, errors: { "shared:bob@example.com": "denied" } }, "r", { ...week1 }));
    expect(state.calendarErrors["shared:bob@example.com"]).toBe("denied");
    state = reducer(state, removeSharedCalendar("shared:bob@example.com"));
    expect(state.calendars.map(c => c.id)).toEqual(["own"]);
    expect(state.shared).toEqual([]);
    expect(state.calendarErrors).toEqual({});
  });

  it("keeps the shown calendars when the list is loaded again without a storage to remember them", () => {
    const list = [{ id: "a", isDefaultCalendar: true }, { id: "b" }, { id: "c" }];
    let state = reducer(initial, loadCalendars.fulfilled(list, "r"));
    expect(state.visibleCalendarIds).toEqual(["a"]);
    state = reducer(state, toggleCalendarVisible("b"));
    state = reducer(state, loadCalendars.fulfilled(list.slice(0, 2), "r2"));
    expect(state.visibleCalendarIds).toEqual(["a", "b"]);
  });

  it("keeps the events of a calendar whose reload failed", () => {
    let state = reducer(initial, loadCalendars.fulfilled([{ id: "a", isDefaultCalendar: true }, { id: "b" }], "r"));
    state = { ...state, visibleCalendarIds: ["a", "b"] };
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { a: [{ id: "a1" }], b: [{ id: "b1" }] }, errors: {} }, "r1", week1));
    state = reducer(state, loadEvents.pending("r2", week1));
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { a: [{ id: "a2" }] }, errors: { b: "throttled" } }, "r2", week1));
    expect(state.events.a.map(e => e.id)).toEqual(["a2"]);
    expect(state.events.b.map(e => e.id)).toEqual(["b1"]);
    expect(state.calendarErrors).toEqual({ b: "throttled" });
    expect(state.loading).toEqual({});
    expect(selectCalendarLoadFailed({ calendar: state } as RootState)).toBe(false);
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: {}, errors: { a: "x", b: "y" } }, "r3", week1));
    expect(selectCalendarLoadFailed({ calendar: state } as RootState)).toBe(true);
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { a: [], b: [] }, errors: {} }, "r4", week1));
    expect(state.calendarErrors).toEqual({});
  });

  it("reports a failed calendar list", () => {
    const state = reducer(initial, loadCalendars.rejected(new Error("x"), "r", undefined, "offline"));
    expect(selectCalendarLoadFailed({ calendar: state } as RootState)).toBe(true);
    expect(selectCalendarLoadFailed({ calendar: reducer(state, loadCalendars.pending("r2")) } as RootState)).toBe(false);
  });

  it("marks events of calendars without edit rights read-only and keeps cancelled meetings", () => {
    let state = reducer(initial, loadCalendars.fulfilled([{ id: "own", isDefaultCalendar: true }, { id: "birthdays", canEdit: false }], "r"));
    state = { ...state, visibleCalendarIds: ["own", "birthdays"] };
    const at = (dateTime: string) => ({ dateTime, timeZone: "UTC" });
    const event = (id: string, extra = {}) => ({ id, start: at("2024-09-11T10:00:00"), end: at("2024-09-11T11:00:00"), ...extra });
    state = reducer(state, loadEvents.fulfilled({ ...week1, byCalendar: { own: [event("e1"), event("e2", { isCancelled: true })], birthdays: [event("e3")] }, errors: {} }, "r", week1));
    const events = makeSelectCalendarEvents("#000")({ calendar: state } as RootState);
    expect(events.map(e => [e.id, e.readOnly])).toEqual([["e1", false], ["e2", false], ["e3", true]]);
    expect(events[1].isCancelled).toBe(true);
  });

  it("gives calendars without a color of their own different presets", () => {
    const calendars = [{ id: "a", color: "auto" as const, hexColor: "" }, { id: "b", color: "auto" as const }, { id: "c", color: "lightPink" as const }, { id: "d", hexColor: "#123456" }];
    expect(calendarColor(calendars[0], "#000", calendars)).toBe(CALENDAR_COLORS[0].hex);
    expect(calendarColor(calendars[1], "#000", calendars)).toBe(CALENDAR_COLORS[1].hex);
    expect(calendarColor(calendars[2], "#000", calendars)).toBe("#f4a9c7");
    expect(calendarColor(calendars[3], "#000", calendars)).toBe("#123456");
    expect(calendarColor(calendars[0], "#000")).toBe("#000");
    expect(calendarColor(undefined, "#000", calendars)).toBe("#000");
  });

  it("picks the first preset no calendar shows for a new calendar", () => {
    expect(nextCalendarColor([])).toBe("lightBlue");
    expect(nextCalendarColor([{ id: "a", color: "auto" }, { id: "b", color: "lightOrange" }, { id: "c", hexColor: CALENDAR_COLORS[1].hex.toUpperCase() }])).toBe("lightGray");
    const all = CALENDAR_COLORS.map((c, i) => ({ id: String(i), color: c.name as "lightBlue" }));
    expect(nextCalendarColor(all)).toBe(CALENDAR_COLORS[0].name);
  });

  it("keeps calendar groups in step with their calendars", () => {
    let state = reducer(initial, loadCalendars.fulfilled([{ id: "a", isDefaultCalendar: true }, { id: "b" }], "r"));
    state = reducer(state, loadCalendarGroups.fulfilled([{ id: "g1", name: "My Calendars", calendarIds: ["a"] }, { id: "g2", name: "Other Calendars", calendarIds: ["b"] }], "r"));
    state = reducer(state, createCalendarGroup.fulfilled({ id: "g3", name: "Team", calendarIds: [] }, "r", "Team"));
    state = reducer(state, createCalendar.fulfilled({ id: "c", name: "Sprints" }, "r", { name: "Sprints", groupId: "g3" }));
    state = reducer(state, renameCalendarGroup.fulfilled({ id: "g3", name: "Project" }, "r", { id: "g3", name: "Project" }));
    expect(state.groups[2]).toEqual({ id: "g3", name: "Project", calendarIds: ["c"] });
    state = reducer(state, deleteCalendar.fulfilled("c", "r", "c"));
    expect(state.groups[2].calendarIds).toEqual([]);
    state = reducer(state, deleteCalendarGroup.fulfilled("g3", "r", "g3"));
    expect(state.groups.map(g => g.id)).toEqual(["g1", "g2"]);
  });

  it("sorts calendars into their groups", () => {
    const calendars = [{ id: "a" }, { id: "b", isDefaultCalendar: true }, { id: "c" }, { id: "d" }];
    expect(groupCalendars([], calendars)).toEqual([{ calendars, isDefault: true }]);
    const sections = groupCalendars([{ id: "g1", name: "Other", calendarIds: ["a"] }, { id: "g2", name: "Mine", calendarIds: ["b", "c"] }], calendars);
    expect(sections.map(s => [s.id, s.isDefault, s.calendars.map(c => c.id)])).toEqual([["g1", false, ["a"]], ["g2", true, ["b", "c", "d"]]]);
  });
});
