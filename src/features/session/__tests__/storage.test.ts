import { beforeEach, describe, expect, it } from "vitest";
import { accountStorageId, claimUserStorage, clearUserStorage, isUserStorageKey, ownsUserStorage, OWNER_KEY, takeUserPrefs } from "../storage";
import { readItem, removeItem, writeItem } from "../../../safeStorage";
import { loadSignatures, saveSignatures } from "../../settings/signatures";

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

describe("claimUserStorage", () => {
  beforeEach(() => window.localStorage.clear());

  it("records the owner and leaves the keys of the same account", () => {
    expect(claimUserStorage("account-a")).toBe(false);
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("account-a");
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    expect(claimUserStorage("account-a")).toBe(false);
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBe("[\"a\"]");
  });

  it("clears what another account left and keeps its settings for it", () => {
    claimUserStorage("account-a");
    window.localStorage.setItem("mail.prefs", JSON.stringify({ density: "compact" }));
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    window.localStorage.setItem("colorMode", "dark");
    expect(claimUserStorage("grommunio:mail.example.com:b")).toBe(true);
    expect(window.localStorage.getItem("mail.prefs")).toBeNull();
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBeNull();
    expect(window.localStorage.getItem("colorMode")).toBe("dark");
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("grommunio:mail.example.com:b");
    // Asked again after the reload
    expect(claimUserStorage("grommunio:mail.example.com:b")).toBe(false);
    expect(takeUserPrefs("account-a")).toEqual({ mail: { density: "compact" }, calendar: undefined });
  });

  it("lets only an account from before inherit keys without an owner", () => {
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    expect(claimUserStorage("oid.tid", true)).toBe(false);
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBe("[\"a\"]");

    window.localStorage.clear();
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    expect(claimUserStorage("grommunio:mail.example.com:b")).toBe(true);
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBeNull();
  });

  it("has nothing to clear in an empty storage", () => {
    window.localStorage.setItem("colorMode", "dark");
    expect(claimUserStorage("grommunio:mail.example.com:b")).toBe(false);
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("grommunio:mail.example.com:b");
  });

  it("gives the keys up at sign-out", () => {
    claimUserStorage("account-a");
    clearUserStorage("account-a");
    expect(window.localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(isUserStorageKey(OWNER_KEY)).toBe(false);
  });

  it("does nothing without an account or a storage", () => {
    expect(claimUserStorage(undefined)).toBe(false);
    expect(window.localStorage.getItem(OWNER_KEY)).toBeNull();
    const broken = { getItem: () => { throw new Error("denied"); } } as unknown as Storage;
    expect(claimUserStorage("account-a", false, broken)).toBe(false);
  });
});

// Sessions are per tab, the keys per device: the sign-in of another tab is
// played by writing the owner key the way that tab does
describe("a tab that lost the per-mailbox keys", () => {
  const ALICE = "grommunio:mail.example.com:alice";
  const OTHER = "oid.tid";
  const otherTabSignsIn = () => {
    window.localStorage.clear();
    window.localStorage.setItem(OWNER_KEY, OTHER);
  };

  beforeEach(() => {
    window.localStorage.clear();
    claimUserStorage(ALICE);
  });

  it("writes while the keys are its own", () => {
    writeItem("mail.favoritePeople", "[\"bob@example.com\"]");
    expect(ownsUserStorage()).toBe(true);
    expect(readItem("mail.favoritePeople")).toBe("[\"bob@example.com\"]");
  });

  it("no longer writes its data into the keys of the other account", () => {
    otherTabSignsIn();
    expect(ownsUserStorage()).toBe(false);
    writeItem("mail.prefs", JSON.stringify({ templates: ["alice"] }));
    writeItem("mail.roamingStamp", "99999999999999");
    writeItem("pinnedMsgs", "[\"m1\"]");
    saveSignatures({ signatures: [{ id: "a", name: "Work", html: "<p>Alice</p>" }], defaultNew: "a", defaultReply: null });
    ["mail.prefs", "mail.roamingStamp", "pinnedMsgs", "mail.signatures"].forEach(key => expect(window.localStorage.getItem(key)).toBeNull());
    // Device settings are nobody's
    writeItem("colorMode", "dark");
    expect(window.localStorage.getItem("colorMode")).toBe("dark");
  });

  it("neither reads nor removes what the other account keeps there", () => {
    otherTabSignsIn();
    const signatures = JSON.stringify({ signatures: [{ id: "b", name: "Other", html: "<p>Other</p>" }], defaultNew: "b", defaultReply: null });
    window.localStorage.setItem("mail.roamingStamp", "5");
    window.localStorage.setItem("mail.signatures", signatures);
    expect(readItem("mail.roamingStamp")).toBeNull();
    expect(loadSignatures({ signature: "", signatureOnNew: false, signatureOnReply: false }, "Signature").signatures).toEqual([]);
    removeItem("mail.roamingStamp");
    expect(window.localStorage.getItem("mail.roamingStamp")).toBe("5");
  });

  it("leaves the keys of the other account alone when it signs out", () => {
    otherTabSignsIn();
    window.localStorage.setItem("mail.prefs", JSON.stringify({ density: "compact" }));
    clearUserStorage(ALICE);
    expect(window.localStorage.getItem(OWNER_KEY)).toBe(OTHER);
    expect(window.localStorage.getItem("mail.prefs")).not.toBeNull();
    expect(takeUserPrefs(ALICE)).toEqual({});
  });

  it("does not write keys without an owner after the other account signed out", () => {
    otherTabSignsIn();
    window.localStorage.removeItem(OWNER_KEY);
    writeItem("mail.favoritePeople", "[\"bob@example.com\"]");
    expect(window.localStorage.getItem("mail.favoritePeople")).toBeNull();
    // Nothing is left for a Microsoft account to inherit
    expect(claimUserStorage(OTHER, true)).toBe(false);
    expect(window.localStorage.getItem("mail.favoritePeople")).toBeNull();
  });

  it("owns them again after its own sign-out and sign-in", () => {
    clearUserStorage(ALICE);
    expect(ownsUserStorage()).toBe(true);
    claimUserStorage(ALICE);
    writeItem("pinnedMsgs", "[\"m1\"]");
    expect(window.localStorage.getItem("pinnedMsgs")).toBe("[\"m1\"]");
  });
});
