import { describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import reducer, { browseSettings, createRule, deleteFocusedOverride, deleteRule, loadFocusedOverrides, loadMailboxSettings, loadRules, loadTimeZones, newRuleRequested, rulePresetTaken, saveFocusedOverride, saveWorkingHours, setLanguage, showSettings, updateRule } from "../settingsSlice";
import calendarReducer from "../../calendar/calendarSlice";
import alertsReducer from "../../alerts/alertsSlice";
import * as settingsApi from "../../../api/settings";

vi.mock("../../../api/settings", () => ({ getMailboxSettings: vi.fn(), patchWorkingHours: vi.fn() }));
const api = vi.mocked(settingsApi);

describe("settings reducer", () => {
  const initial = reducer(undefined, { type: "init" });

  it("stores the language locally", () => {
    const state = reducer(initial, setLanguage("de-DE"));
    expect(state.language).toBe("de-DE");
    expect(window.localStorage.getItem("lang")).toBe("de-DE");
  });

  it("merges mailbox settings", () => {
    const state = reducer(initial, loadMailboxSettings.fulfilled({ timeZone: "Europe/Berlin", language: { locale: "de-DE" } }, "req"));
    expect(state.mailboxSettings.timeZone).toBe("Europe/Berlin");
    expect(state.mailboxSettingsLoaded).toBe(true);
  });

  it("does not mark failed mailbox settings as loaded, so they are loaded again", () => {
    let state = reducer(initial, loadMailboxSettings.pending("req"));
    expect(state.mailboxSettingsLoading).toBe(true);
    state = reducer(state, loadMailboxSettings.rejected(null, "req", undefined, "Network error"));
    expect(state.mailboxSettingsLoaded).toBe(false);
    expect(state.mailboxSettingsLoading).toBe(false);
    expect(state.mailboxSettingsError).toBe("Network error");
    state = reducer(state, loadMailboxSettings.fulfilled({ timeZone: "UTC" }, "req"));
    expect(state.mailboxSettingsLoaded).toBe(true);
    expect(state.mailboxSettingsError).toBeNull();
  });

  it("tracks loading and failure of the rules", () => {
    let state = reducer(initial, loadRules.pending("req"));
    expect(state.rulesLoading).toBe(true);
    state = reducer(state, loadRules.rejected(null, "req", undefined, "Network error"));
    expect(state).toMatchObject({ rulesLoaded: false, rulesLoading: false, rulesError: "Network error" });
    state = reducer(reducer(state, loadRules.pending("req")), loadRules.fulfilled([], "req"));
    expect(state).toMatchObject({ rulesLoaded: true, rulesLoading: false, rulesError: null });
  });

  it("remembers the time zone naming standard", () => {
    let state = reducer(initial, loadTimeZones.pending("req", "Windows"));
    expect(state.timeZoneStandard).toBe("Windows");
    state = reducer(state, loadTimeZones.rejected(null, "req", "Windows"));
    expect(state.timeZoneStandard).toBeNull();
  });

  it("keeps rules in sequence order", () => {
    let state = reducer(initial, loadRules.fulfilled([{ id: "b", sequence: 2 }, { id: "a", sequence: 1 }], "req"));
    expect(state.rules.map(r => r.id)).toEqual(["a", "b"]);
    state = reducer(state, createRule.fulfilled({ id: "c", sequence: 3 }, "req", {}));
    state = reducer(state, updateRule.fulfilled({ id: "a", isEnabled: false }, "req", { id: "a", rule: {} }));
    expect(state.rules.find(r => r.id === "a")?.isEnabled).toBe(false);
    state = reducer(state, deleteRule.fulfilled("b", "req", "b"));
    expect(state.rules.map(r => r.id)).toEqual(["a", "c"]);
  });

  it("keeps one override per sender", () => {
    let state = reducer(initial, loadFocusedOverrides.fulfilled([{ id: "1", classifyAs: "focused", senderEmailAddress: { address: "a@x.com" } }], "req"));
    expect(state.focusedOverridesLoaded).toBe(true);
    state = reducer(state, saveFocusedOverride.fulfilled({ id: "1", classifyAs: "other", senderEmailAddress: { address: "A@x.com" } }, "req", { address: "A@x.com", classifyAs: "other" }));
    state = reducer(state, saveFocusedOverride.fulfilled({ id: "2", classifyAs: "focused", senderEmailAddress: { address: "b@x.com" } }, "req", { address: "b@x.com", classifyAs: "focused" }));
    expect(state.focusedOverrides.map(o => [o.id, o.classifyAs])).toEqual([["1", "other"], ["2", "focused"]]);
    state = reducer(state, deleteFocusedOverride.fulfilled("1", "req", "1"));
    expect(state.focusedOverrides.map(o => o.id)).toEqual(["2"]);
  });

  it("opens the dialog on a page or on the list of pages", () => {
    let state = reducer(initial, browseSettings("appearance"));
    expect(state).toMatchObject({ dialogPage: "appearance", dialogBrowse: true });
    state = reducer(state, showSettings("mail-rules"));
    expect(state).toMatchObject({ dialogPage: "mail-rules", dialogBrowse: false });
    expect(reducer(state, showSettings(null)).dialogPage).toBeNull();
  });

  it("opens the rules with conditions for a new rule and forgets them on another page", () => {
    const asked = reducer(initial, newRuleRequested({ senderContains: ["a@x.com"] }));
    expect(asked.dialogPage).toBe("mail-rules");
    expect(asked.rulePreset).toEqual({ senderContains: ["a@x.com"] });
    expect(reducer(asked, rulePresetTaken()).rulePreset).toBeNull();
    expect(reducer(asked, showSettings(null)).rulePreset).toBeNull();
  });
});

describe("working hours of the mailbox", () => {
  const makeStore = () => configureStore({ reducer: combineReducers({ settings: reducer, calendar: calendarReducer, alerts: alertsReducer }) as never });
  const prefs = (store: ReturnType<typeof makeStore>) => (store.getState() as { calendar: { prefs: { workDays: number[]; workDayStart: number; workDayEnd: number } } }).calendar.prefs;

  it("are shaded in the calendar as soon as the mailbox settings load", async () => {
    const store = makeStore();
    api.getMailboxSettings.mockResolvedValue({ workingHours: { daysOfWeek: ["monday", "tuesday", "wednesday", "thursday"], startTime: "09:00:00.0000000", endTime: "18:00:00.0000000" } });
    await store.dispatch(loadMailboxSettings() as never);
    expect(prefs(store)).toMatchObject({ workDays: [1, 2, 3, 4], workDayStart: 9, workDayEnd: 18 });
  });

  it("follow a saved change", async () => {
    const store = makeStore();
    const hours = { daysOfWeek: ["saturday" as const], startTime: "10:00:00.0000000", endTime: "14:30:00.0000000" };
    api.patchWorkingHours.mockResolvedValue({ workingHours: hours });
    await store.dispatch(saveWorkingHours(hours) as never);
    expect(prefs(store)).toMatchObject({ workDays: [6], workDayStart: 10, workDayEnd: 15 });
  });
});
