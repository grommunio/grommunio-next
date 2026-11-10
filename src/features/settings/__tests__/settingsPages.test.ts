import { afterEach, describe, expect, it } from "vitest";
import type { MessageRule } from "microsoft-graph";
import { lastSettingsPage, matchesSettingsSearch, rememberSettingsPage, settingsPageOf, withSettingsPage } from "../pages";
import { findForwardingRule, forwardingOf, forwardingRule, isEmailAddress } from "../forwarding";
import { autoRepliesActive, autoRepliesOff } from "../autoReplies";
import { browserLanguage } from "../language";
import { workTimeChanges, workTimePrefs } from "../workingHours";

describe("settings pages", () => {
  afterEach(() => window.sessionStorage.clear());

  it("reads the page from the URL", () => {
    expect(settingsPageOf("?q=x&settings=mail-rules")).toBe("mail-rules");
    expect(settingsPageOf("?settings=nope")).toBe("appearance");
    expect(settingsPageOf("?q=x")).toBeNull();
  });

  it("changes only its own parameter", () => {
    expect(withSettingsPage("?q=x", "calendar")).toBe("?q=x&settings=calendar");
    expect(withSettingsPage("?settings=calendar&q=x", null)).toBe("?q=x");
    expect(withSettingsPage("?settings=calendar", null)).toBe("");
  });

  it("reopens on the page used last in this tab", () => {
    expect(lastSettingsPage()).toBe("appearance");
    rememberSettingsPage("mail-focused");
    expect(lastSettingsPage()).toBe("mail-focused");
    window.sessionStorage.setItem("settings.lastPage", "gone");
    expect(lastSettingsPage()).toBe("appearance");
  });

  it("searches page and section titles", () => {
    const texts = ["Mail", "Layout", "Reading pane", "Mark as read"];
    expect(matchesSettingsSearch("", texts)).toBe(true);
    expect(matchesSettingsSearch("READ mail", texts)).toBe(true);
    expect(matchesSettingsSearch("signature", texts)).toBe(false);
  });
});

describe("forwarding", () => {
  const forward: MessageRule = { id: "f", sequence: 4, isEnabled: true, conditions: {}, actions: { redirectTo: [{ emailAddress: { address: "me@y.com" } }], delete: true, stopProcessingRules: true } };

  it("finds the rule that forwards everything and nothing else", () => {
    const rules: MessageRule[] = [
      { id: "a", conditions: { subjectContains: ["x"] }, actions: { forwardTo: [{ emailAddress: { address: "a@y.com" } }] } },
      { id: "b", actions: { redirectTo: [{ emailAddress: { address: "b@y.com" } }], markAsRead: true } },
      { id: "c", exceptions: { sentToMe: true }, actions: { redirectTo: [{ emailAddress: { address: "c@y.com" } }] } },
      { id: "d", isReadOnly: true, actions: { redirectTo: [{ emailAddress: { address: "d@y.com" } }] } },
      forward,
    ];
    expect(findForwardingRule(rules)?.id).toBe("f");
    expect(findForwardingRule(rules.slice(0, 4))).toBeUndefined();
  });

  it("reads the form values from the rule", () => {
    expect(forwardingOf(forward)).toEqual({ enabled: true, address: "me@y.com", keepCopy: false });
    expect(forwardingOf({ ...forward, isEnabled: false, actions: { forwardTo: forward.actions!.redirectTo } })).toEqual({ enabled: false, address: "me@y.com", keepCopy: true });
    expect(forwardingOf()).toEqual({ enabled: false, address: "", keepCopy: true });
  });

  it("builds a rule without conditions", () => {
    expect(forwardingRule({ enabled: true, address: " new@y.com ", keepCopy: true }, "Forwarding")).toEqual({
      displayName: "Forwarding", sequence: 1, isEnabled: true, conditions: {},
      actions: { redirectTo: [{ emailAddress: { address: "new@y.com", name: "new@y.com" } }], stopProcessingRules: false },
    });
    const updated = forwardingRule({ enabled: false, address: "new@y.com", keepCopy: false }, "Forwarding", { ...forward, displayName: "Mine" });
    expect(updated).toMatchObject({ displayName: "Mine", sequence: 4, isEnabled: false, actions: { delete: true, stopProcessingRules: true } });
  });

  it("checks addresses", () => {
    expect(isEmailAddress(" a@b.de ")).toBe(true);
    expect(isEmailAddress("a@b")).toBe(false);
    expect(isEmailAddress("a b@c.de")).toBe(false);
  });
});

describe("automatic replies state", () => {
  const now = new Date("2024-06-10T12:00:00Z");
  const range = (start: string, end: string) => ({ scheduledStartDateTime: { dateTime: start, timeZone: "UTC" }, scheduledEndDateTime: { dateTime: end, timeZone: "UTC" } });

  it("is on while enabled or inside the schedule", () => {
    expect(autoRepliesActive(undefined, now)).toBe(false);
    expect(autoRepliesActive({ status: "disabled" }, now)).toBe(false);
    expect(autoRepliesActive({ status: "alwaysEnabled" }, now)).toBe(true);
    expect(autoRepliesActive({ status: "scheduled", ...range("2024-06-10T08:00:00", "2024-06-11T08:00:00") }, now)).toBe(true);
    expect(autoRepliesActive({ status: "scheduled", ...range("2024-06-11T08:00:00", "2024-06-12T08:00:00") }, now)).toBe(false);
    expect(autoRepliesActive({ status: "scheduled", ...range("2024-06-01T08:00:00", "2024-06-10T11:59:00") }, now)).toBe(false);
  });

  it("keeps the messages when turning off", () => {
    expect(autoRepliesOff({ status: "scheduled", externalAudience: "all", internalReplyMessage: "<p>in</p>", externalReplyMessage: "<p>out</p>", ...range("2024-06-10T08:00:00", "2024-06-11T08:00:00") }))
      .toEqual({ status: "disabled", externalAudience: "all", internalReplyMessage: "<p>in</p>", externalReplyMessage: "<p>out</p>" });
  });
});

describe("browser language", () => {
  it("takes the first browser language that is offered", () => {
    const langs = ["en-US", "de-DE"];
    expect(browserLanguage(["fr-FR", "de-AT", "en-GB"], langs)).toBe("de-DE");
    expect(browserLanguage(["fr-FR"], langs)).toBeNull();
    expect(browserLanguage([], langs)).toBeNull();
  });
});

describe("working hours in the calendar", () => {
  const current = { workDays: [1, 2, 3, 4, 5], workDayStart: 8, workDayEnd: 17 };

  it("maps mailbox working hours to whole hours", () => {
    expect(workTimePrefs({ daysOfWeek: ["thursday", "monday", "tuesday", "wednesday"], startTime: "09:00:00.0000000", endTime: "17:30:00.0000000" }))
      .toEqual({ workDays: [1, 2, 3, 4], workDayStart: 9, workDayEnd: 18 });
    expect(workTimePrefs({ daysOfWeek: [], startTime: "18:00:00", endTime: "09:00:00" })).toEqual({});
    expect(workTimePrefs(null)).toEqual({});
  });

  it("reports only real differences", () => {
    expect(workTimeChanges(current, { daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"], startTime: "08:00:00", endTime: "17:00:00" })).toBeNull();
    expect(workTimeChanges(current, undefined)).toBeNull();
    expect(workTimeChanges(current, { daysOfWeek: ["monday"], startTime: "08:00:00", endTime: "17:00:00" })).toEqual({ workDays: [1], workDayStart: 8, workDayEnd: 17 });
    expect(workTimeChanges(current, { startTime: "09:00:00", endTime: "18:00:00" })).toEqual({ workDayStart: 9, workDayEnd: 18 });
  });
});
