import { describe, expect, it } from "vitest";
import { accountStorageId, clearUserStorage, isUserStorageKey, takeUserPrefs } from "../storage";

describe("clearUserStorage", () => {
  it("removes per-mailbox keys and keeps device preferences", () => {
    const keep = { colorMode: "dark", colorTheme: "blue", lang: "de-DE", calendarView: "week" };
    const remove = {
      "mail.prefs": "{}", "mail.favoriteFolders": "[]", "mail.expandedFolders": "[]", pinnedMsgs: "[]",
      "calendar.shared": "[]", "calendar.visible": "[]", "calendar.prefs": "{}",
      "tasks.sort": "default", "tasks.showCompleted": "true", "notes.colors": "{}",
    };
    Object.entries({ ...keep, ...remove }).forEach(([k, v]) => window.localStorage.setItem(k, v));
    clearUserStorage();
    Object.keys(remove).forEach(k => expect(window.localStorage.getItem(k)).toBeNull());
    Object.entries(keep).forEach(([k, v]) => expect(window.localStorage.getItem(k)).toBe(v));
  });

  it("keeps the settings of an account for its next sign-in", () => {
    window.localStorage.setItem("mail.prefs", JSON.stringify({ signature: "<p>Bye</p>", density: "compact" }));
    window.localStorage.setItem("calendar.prefs", JSON.stringify({ weekStartsOn: 0 }));
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    clearUserStorage("account-a");
    expect(window.localStorage.getItem("mail.prefs")).toBeNull();
    expect(window.localStorage.getItem("calendar.prefs")).toBeNull();

    // Somebody else gets nothing of it
    expect(takeUserPrefs("account-b")).toEqual({});
    expect(takeUserPrefs(undefined)).toEqual({});
    expect(takeUserPrefs("account-a")).toEqual({ mail: { signature: "<p>Bye</p>", density: "compact" }, calendar: { weekStartsOn: 0 } });
    // Only once, afterwards the regular keys are the source again
    expect(takeUserPrefs("account-a")).toEqual({});
  });

  it("puts the signatures of an account back in place", () => {
    const signatures = JSON.stringify({ signatures: [{ id: "a", name: "Work", html: "<p>Bye</p>" }], defaultNew: "a", defaultReply: null });
    window.localStorage.setItem("mail.signatures", signatures);
    clearUserStorage("account-a");
    expect(window.localStorage.getItem("mail.signatures")).toBeNull();
    takeUserPrefs("account-b");
    expect(window.localStorage.getItem("mail.signatures")).toBeNull();
    takeUserPrefs("account-a");
    expect(window.localStorage.getItem("mail.signatures")).toBe(signatures);
    window.localStorage.clear();
  });

  it("survives a damaged stash", () => {
    window.localStorage.setItem("prefs.account-a", "{nope");
    expect(takeUserPrefs("account-a")).toEqual({});
    window.localStorage.setItem("prefs.account-a", JSON.stringify({ "mail.prefs": "[1]", "calendar.prefs": 5 }));
    expect(takeUserPrefs("account-a")).toEqual({ mail: undefined, calendar: undefined });
    window.localStorage.clear();
  });

  it("matches only the listed prefixes", () => {
    expect(isUserStorageKey("mailbox")).toBe(false);
    expect(isUserStorageKey("colorMode")).toBe(false);
    expect(isUserStorageKey("notes.colors")).toBe(true);
  });
});

describe("accountStorageId", () => {
  it("keeps the ids of Microsoft accounts as they were", () => {
    expect(accountStorageId("microsoft", "oid.tid")).toBe("oid.tid");
    expect(accountStorageId("microsoft", undefined)).toBeUndefined();
  });

  it("puts the backend in front of every other id, once", () => {
    expect(accountStorageId("grommunio", "oid.tid")).toBe("grommunio:oid.tid");
    expect(accountStorageId("grommunio", "grommunio:mail.example.com:sub")).toBe("grommunio:mail.example.com:sub");
    expect(accountStorageId("grommunio", undefined)).toBeUndefined();
  });

  it("keeps the same account apart per backend", () => {
    window.localStorage.setItem("mail.prefs", JSON.stringify({ density: "compact" }));
    clearUserStorage(accountStorageId("microsoft", "same"));
    expect(takeUserPrefs(accountStorageId("grommunio", "same"))).toEqual({});
    expect(takeUserPrefs(accountStorageId("microsoft", "same"))).toEqual({ mail: { density: "compact" }, calendar: undefined });
  });
});
