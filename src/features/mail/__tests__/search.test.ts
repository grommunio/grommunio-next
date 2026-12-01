import { describe, expect, it } from "vitest";
import { setCurrentSession } from "../../../auth/session";
import type { SessionProvider } from "../../../auth/types";
import { buildSearchQuery, countSearchFilters, defaultSearchScope, EMPTY_SEARCH_FILTERS } from "../search";

describe("buildSearchQuery", () => {
  it("leaves plain text alone", () => {
    expect(buildSearchQuery("  invoice march ")).toBe("invoice march");
  });

  it("puts every filter into the query text", () => {
    const query = buildSearchQuery("invoice", {
      from: "anna@example.com", to: "Bob Miller", subject: "Q1 report", hasAttachments: true, unread: true, flagged: true,
      after: "2024-01-01", before: "2024-03-31",
    });
    expect(query).toBe('invoice from:anna@example.com to:"Bob Miller" subject:"Q1 report" hasattachments:true isread:false isflagged:true received>=2024-01-01 received<=2024-03-31');
  });

  it("works without text and drops quotes and broken dates", () => {
    expect(buildSearchQuery("", { ...EMPTY_SEARCH_FILTERS, subject: 'the "big" one', after: "yesterday" })).toBe('subject:"the  big  one"');
  });
});

describe("search filters", () => {
  it("counts the ones that are set", () => {
    expect(countSearchFilters(EMPTY_SEARCH_FILTERS)).toBe(0);
    expect(countSearchFilters({ ...EMPTY_SEARCH_FILTERS, from: " ", unread: true, before: "2024-03-31" })).toBe(2);
  });

  it("searches everywhere from the inbox only", () => {
    expect(defaultSearchScope("inbox")).toBe("all");
    expect(defaultSearchScope("sentitems")).toBe("folder");
    expect(defaultSearchScope(undefined)).toBe("folder");
    expect(defaultSearchScope("inbox", "microsoft")).toBe("all");
  });

  it("stays in the inbox on a grommunio server, which reads the mail text there only", () => {
    expect(defaultSearchScope("inbox", "grommunio")).toBe("folder");
    expect(defaultSearchScope("sentitems", "grommunio")).toBe("folder");
    setCurrentSession({ kind: "grommunio" } as SessionProvider);
    try {
      expect(defaultSearchScope("inbox")).toBe("folder");
    } finally {
      setCurrentSession(undefined);
    }
    expect(defaultSearchScope("inbox")).toBe("all");
  });
});
