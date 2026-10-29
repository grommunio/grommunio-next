import { beforeEach, describe, expect, it } from "vitest";
import { withQuery } from "../layout/SearchContext";
import { addRecent, loadRecent, saveRecent, MAX_RECENT } from "../layout/recentSearches";
import { isUserStorageKey } from "../../features/session/storage";

describe("withQuery", () => {
  it("sets, replaces and removes q and keeps other parameters", () => {
    expect(withQuery("", "invoice & tax")).toBe("?q=invoice+%26+tax");
    expect(withQuery("?view=week&q=old", "new")).toBe("?view=week&q=new");
    expect(withQuery("?view=week&q=old", "")).toBe("?view=week");
    expect(withQuery("?q=old", "")).toBe("");
  });
});

describe("recent searches", () => {
  beforeEach(() => window.localStorage.clear());

  it("puts the newest first without duplicates", () => {
    expect(addRecent(["b", "a"], " A ")).toEqual(["A", "b"]);
    expect(addRecent(["a"], "  ")).toEqual(["a"]);
    const full = Array.from({ length: MAX_RECENT }, (_v, i) => "q" + i);
    expect(addRecent(full, "new")).toEqual(["new", ...full.slice(0, MAX_RECENT - 1)]);
  });

  it("is stored per module under a key that sign-out clears", () => {
    saveRecent("mail", ["invoice"]);
    saveRecent("tasks", ["report"]);
    expect(loadRecent("mail")).toEqual(["invoice"]);
    expect(loadRecent("calendar")).toEqual([]);
    expect(Object.keys(window.localStorage).every(isUserStorageKey)).toBe(true);
  });

  it("survives broken storage content", () => {
    window.localStorage.setItem("search.recent", "[1,2");
    expect(loadRecent("mail")).toEqual([]);
  });
});
