import { afterEach, describe, expect, it, vi } from "vitest";
import DOMPurify from "dompurify";
import { dateGroup, emlFileName, isOwnPopout, messageLink, flagDueDate, flagForPreset, formatListDate, formatRecipient, isValidEmail, normalizeCid, prepareMailHtml, previewText, recipientsSummary, splitAddresses, toRecipient } from "../utils";
import { needsOutline } from "../categories";
import { purify, replaceInlineImageSources, tinymceLanguage } from "../utils-compose";

const now = new Date("2024-09-11T15:00:00"); // Wednesday

describe("dateGroup", () => {
  it("groups by day relative to today", () => {
    expect(dateGroup("2024-09-11T08:00:00", now)).toBe("Today");
    expect(dateGroup("2024-09-10T23:59:00", now)).toBe("Yesterday");
    expect(dateGroup("2024-09-09T10:00:00", now)).toBe("This week");
    expect(dateGroup("2024-09-06T10:00:00", now)).toBe("Last week");
    expect(dateGroup("2024-08-28T10:00:00", now)).toBe("Two weeks ago");
    expect(dateGroup("2024-08-21T10:00:00", now)).toBe("Three weeks ago");
    expect(dateGroup("2024-08-05T10:00:00", now)).toBe("Last month");
    expect(dateGroup("2024-05-01T10:00:00", now)).toBe("Older");
  });

  it("has an earlier-this-month bucket before last month", () => {
    const monday = new Date("2024-09-30T12:00:00");
    expect(dateGroup("2024-09-02T10:00:00", monday)).toBe("Earlier this month");
    expect(dateGroup("2024-08-30T10:00:00", monday)).toBe("Last month");
  });

  it("handles missing or invalid dates", () => {
    expect(dateGroup(undefined, now)).toBe("Older");
    expect(dateGroup("not a date", now)).toBe("Older");
  });
});

describe("formatListDate", () => {
  it("shows only the time for today", () => {
    expect(formatListDate("2024-09-11T08:05:00", now)).toMatch(/8:05|08:05/);
  });
  it("shows the weekday within the last week", () => {
    expect(formatListDate("2024-09-09T10:00:00", now)).toMatch(/Mon/);
  });
  it("shows day and month in the same year and the full date otherwise", () => {
    expect(formatListDate("2024-03-02T10:00:00", now)).toMatch(/Mar/);
    expect(formatListDate("2023-03-02T10:00:00", now)).toMatch(/2023|23/);
  });
  it("returns an empty string for invalid input", () => {
    expect(formatListDate(null, now)).toBe("");
    expect(formatListDate("garbage", now)).toBe("");
  });
});

describe("recipients", () => {
  it("parses typed addresses", () => {
    expect(toRecipient("alice@example.com")).toEqual({ emailAddress: { address: "alice@example.com", name: "" } });
    expect(toRecipient("Alice Example <alice@example.com>")).toEqual({ emailAddress: { name: "Alice Example", address: "alice@example.com" } });
    expect(toRecipient('"Example, Alice" <alice@example.com>').emailAddress?.name).toBe("Example, Alice");
  });
  it("splits pasted address lists outside quotes", () => {
    expect(splitAddresses("a@x.org, b@y.org;c@z.org\nd@w.org")).toEqual(["a@x.org", "b@y.org", "c@z.org", "d@w.org"]);
    expect(splitAddresses('"Doe, John" <john@x.org>, b@y.org')).toEqual(['"Doe, John" <john@x.org>', "b@y.org"]);
  });
  it("formats recipients", () => {
    expect(formatRecipient({ emailAddress: { name: "Alice", address: "a@x.org" } })).toBe("Alice <a@x.org>");
    expect(formatRecipient({ emailAddress: { address: "a@x.org" } })).toBe("a@x.org");
  });
  it("validates addresses", () => {
    expect(isValidEmail("alice@example.com")).toBe(true);
    expect(isValidEmail("alice@localhost")).toBe(false);
    expect(isValidEmail("<alice@example.com>")).toBe(false);
  });
  it("summarises recipients", () => {
    expect(recipientsSummary({ toRecipients: [{ emailAddress: { name: "A" } }, { emailAddress: { address: "b@x.org" } }] })).toBe("A, b@x.org");
  });
});

describe("previewText", () => {
  it("collapses whitespace and truncates", () => {
    expect(previewText({ bodyPreview: "Hello\n\n   world" })).toBe("Hello world");
    expect(previewText({ bodyPreview: "x".repeat(200) }, 20)).toHaveLength(20);
  });
});

describe("prepareMailHtml", () => {
  it("removes scripts and event handlers but keeps formatting", () => {
    const { html } = prepareMailHtml('<p onclick="x()" style="color:red">Hi<script>alert(1)</script></p>', {});
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).toContain('style="color:red"');
  });

  it("opens links in a new tab without opener access", () => {
    const { html } = prepareMailHtml('<a href="https://example.com">x</a>', {});
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("drops javascript: urls", () => {
    const { html } = prepareMailHtml('<a href="javascript:alert(1)">x</a><img src="javascript:alert(2)">', {});
    expect(html).not.toContain("javascript:");
  });

  it("resolves inline images and counts missing ones", () => {
    const result = prepareMailHtml('<img src="cid:one"><img src="cid:two">', {
      inlineAttachments: [{ contentId: "one", contentBytes: "QUJD", contentType: "image/png" } as any],
    });
    expect(result.html).toContain("data:image/png;base64,QUJD");
    expect(result.missingInline).toBe(1);
  });

  it("renders plain text bodies escaped", () => {
    const { html } = prepareMailHtml("a < b & c", { contentType: "text" });
    expect(html).toContain("<pre>a &lt; b &amp; c</pre>");
  });
});

describe("reading pane safety", () => {
  it("does not throw on malformed cid escapes", () => {
    expect(normalizeCid("image001.png@01DA%AB")).toBe("image001.png@01DA%AB");
    expect(normalizeCid("%3Cimg%40x%3E")).toBe("img@x");
    expect(() => prepareMailHtml('<img src="cid:bad%ZZ">', {})).not.toThrow();
  });

  it("blocks remote images and backgrounds when asked", () => {
    const body = '<img src="https://t.example/p.gif"><div style="background:url(http://x/y.png)">x</div><img src="data:image/png;base64,QUJD">';
    const blocked = prepareMailHtml(body, { blockRemote: true });
    expect(blocked.blockedRemote).toBe(2);
    expect(blocked.html).not.toContain("t.example");
    expect(blocked.html).not.toContain("http://x/y.png");
    expect(blocked.html).toContain("data:image/png");
    expect(prepareMailHtml(body, {}).html).toContain("https://t.example/p.gif");
  });

  it("does not leak reading pane link rewriting into compose sanitising", () => {
    prepareMailHtml('<a href="https://example.com">x</a>', {});
    expect(purify('<a href="https://example.com">x</a>')).not.toContain("_blank");
    expect(DOMPurify.sanitize('<a href="https://example.com">x</a>')).not.toContain("noopener");
  });
});

describe("compose helpers", () => {
  it("maps app locales to TinyMCE language packs", () => {
    expect(tinymceLanguage("de-DE")).toBe("de-DE");
    expect(tinymceLanguage("en-US")).toBeUndefined();
    expect(tinymceLanguage("is-IS")).toBeUndefined();
    expect(tinymceLanguage("sl-SI")).toBe("sl-SL");
  });

  it("references uploaded inline images by cid", () => {
    const html = '<p><img src="blob:http://app/123" alt=""><img src="https://x/y.png"></p>';
    expect(replaceInlineImageSources(html, new Map([["blob:http://app/123", "cid:abc@grommunio"]])))
      .toBe('<p><img src="cid:abc@grommunio" alt=""><img src="https://x/y.png"></p>');
  });
});

describe("messageLink", () => {
  it("is the page the server names for the message", () => {
    expect(messageLink({ id: "m1", webLink: "https://outlook.example/m1" })).toBe("https://outlook.example/m1");
  });

  it("is a window of this app where the server has no page", () => {
    const link = messageLink({ id: "a/b=", webLink: null }, "archive", "https://next.example");
    expect(link).toBe("https://next.example/mail/archive/a%2Fb%3D?popout=message");
    expect(isOwnPopout(link!, "https://next.example")).toBe(true);
    expect(messageLink({ webLink: null })).toBeUndefined();
  });

  it("tells its own windows from other addresses", () => {
    expect(isOwnPopout("https://outlook.example/mail/inbox/m1?popout=message", "https://next.example")).toBe(false);
    expect(isOwnPopout("https://next.example/tasks", "https://next.example")).toBe(false);
    expect(isOwnPopout("nonsense", "https://next.example")).toBe(false);
  });
});

describe("emlFileName", () => {
  it("builds a file name the file system accepts", () => {
    expect(emlFileName("Re: Q3/Q4 \"plan\"?")).toBe("Re Q3 Q4 plan.eml");
    expect(emlFileName("  ...  ")).toBe("message.eml");
    expect(emlFileName(null)).toBe("message.eml");
    expect(emlFileName("x".repeat(300))).toHaveLength(104);
  });
});

describe("follow-up flags", () => {
  // A date with a zone is the wall clock of the browser, one in UTC an instant
  const local = (flag: ReturnType<typeof flagForPreset>, key: "startDateTime" | "dueDateTime") =>
    new Date(flag[key]!.dateTime + (flag[key]!.timeZone === "UTC" ? "Z" : ""));
  const zone = (timeZone: string) => vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

  afterEach(() => { vi.restoreAllMocks(); });

  it("sets start and due dates for the presets", () => {
    // now is a Wednesday
    const today = flagForPreset("today", now);
    expect(today.flagStatus).toBe("flagged");
    expect(local(today, "startDateTime")).toEqual(new Date(2024, 8, 11));
    expect(local(today, "dueDateTime")).toEqual(new Date(2024, 8, 11));
    expect(local(flagForPreset("tomorrow", now), "dueDateTime")).toEqual(new Date(2024, 8, 12));
    const thisWeek = flagForPreset("thisWeek", now);
    expect(local(thisWeek, "startDateTime")).toEqual(new Date(2024, 8, 11));
    expect(local(thisWeek, "dueDateTime")).toEqual(new Date(2024, 8, 13));
    const nextWeek = flagForPreset("nextWeek", now);
    expect(local(nextWeek, "startDateTime")).toEqual(new Date(2024, 8, 16));
    expect(local(nextWeek, "dueDateTime")).toEqual(new Date(2024, 8, 20));
  });

  it("is due the same day when the working week is over", () => {
    const sunday = new Date("2024-09-15T12:00:00");
    expect(local(flagForPreset("thisWeek", sunday), "dueDateTime")).toEqual(new Date(2024, 8, 15));
    expect(local(flagForPreset("nextWeek", sunday), "startDateTime")).toEqual(new Date(2024, 8, 16));
  });

  it("sends the local day with the zone of the browser", () => {
    zone("Europe/Berlin");
    const tomorrow = flagForPreset("tomorrow", now);
    expect(tomorrow.startDateTime).toEqual({ dateTime: "2024-09-12T00:00:00", timeZone: "Europe/Berlin" });
    expect(tomorrow.dueDateTime).toEqual({ dateTime: "2024-09-12T00:00:00", timeZone: "Europe/Berlin" });
    expect(flagDueDate({ flag: tomorrow })).toContain("12");
  });

  it("sends the instant in UTC when the browser names no zone", () => {
    for (const name of ["", "UTC", "Etc/Unknown"]) {
      zone(name);
      const today = flagForPreset("today", now);
      expect(today.dueDateTime!.timeZone).toBe("UTC");
      expect(new Date(today.dueDateTime!.dateTime + "Z")).toEqual(new Date(2024, 8, 11));
      vi.restoreAllMocks();
    }
  });

  it("sends no dates for the other presets", () => {
    expect(flagForPreset("noDate")).toEqual({ flagStatus: "flagged" });
    expect(flagForPreset("complete")).toEqual({ flagStatus: "complete" });
    expect(flagForPreset("clear")).toEqual({ flagStatus: "notFlagged" });
  });

  it("shows a due date only for open flags", () => {
    const flag = flagForPreset("today", now);
    expect(flagDueDate({ flag })).toContain("2024");
    expect(flagDueDate({ flag: { ...flag, flagStatus: "complete" } })).toBe("");
    expect(flagDueDate({ flag: { flagStatus: "flagged" } })).toBe("");
  });
});

describe("category colors", () => {
  it("outlines presets that have no contrast on the surface", () => {
    expect(needsOutline("#1f1f1f", "#1b1e22")).toBe(true);
    expect(needsOutline("#605e5c", "#1b1e22")).toBe(true);
    expect(needsOutline("#ff8c00", "#1b1e22")).toBe(false);
  });
});
