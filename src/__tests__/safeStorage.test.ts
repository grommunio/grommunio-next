import { afterEach, describe, expect, it, vi } from "vitest";
import { readItem, removeItem, writeItem } from "../safeStorage";
import { loadView } from "../features/calendar/prefs";
import { loadRecent, saveRecent } from "../components/layout/recentSearches";
import { clearUserStorage, takeUserPrefs } from "../features/session/storage";
import { loadSignatures } from "../features/settings/signatures";

describe("safeStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("reads, writes and removes", () => {
    writeItem("safe.test", "1");
    expect(readItem("safe.test")).toBe("1");
    removeItem("safe.test");
    expect(readItem("safe.test")).toBeNull();
  });

  it("carries on without a storage", () => {
    // Blocked site data makes the getter itself throw
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    expect(readItem("safe.test")).toBeNull();
    expect(() => { writeItem("safe.test", "1"); removeItem("safe.test"); }).not.toThrow();
    expect(loadView()).toBe("week");
    saveRecent("mail", ["a"]);
    expect(loadRecent("mail")).toEqual([]);
    expect(() => clearUserStorage("account")).not.toThrow();
    expect(takeUserPrefs("account")).toEqual({});
    expect(loadSignatures({ signature: "", signatureOnNew: false, signatureOnReply: false }, "Signature").signatures).toEqual([]);
  });
});
