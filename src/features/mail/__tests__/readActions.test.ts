import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attachment, Event } from "microsoft-graph";
import { buildPrintDocument, inMailAnchor, parseListUnsubscribe, parseMailto, prepareMailHtml, textToHtml } from "../utils";
import { itemFileExtension, itemKind } from "../attachments";
import { meetingConflicts, proposedTime } from "../meetings";
import { requestUnsubscribe } from "../unsubscribe";
import * as messagesApi from "../../../api/messages";

vi.mock("../../../api/messages", () => ({ sendMail: vi.fn(() => Promise.resolve()), getAttachment: vi.fn(), getAttachments: vi.fn() }));

describe("links in the reading frame", () => {
  const html = (body: string) => prepareMailHtml(body, {}).html;

  it("keeps jumps inside the mail in the frame", () => {
    const result = html('<a href="#terms">Terms</a><h2 id="terms">Terms</h2>');
    expect(result).toContain('href="about:srcdoc#terms"');
    expect(result).not.toContain("_blank");
  });

  it("opens everything else in a new tab", () => {
    const result = html('<a href="https://example.com/#top">Site</a><a href="mailto:a@example.com">Mail</a>');
    expect(result.match(/target="_blank"/g)).toHaveLength(2);
    expect(result).toContain('href="mailto:a@example.com"');
  });

  it("reads the fragment of in-mail links only", () => {
    expect(inMailAnchor("#terms")).toBe("terms");
    expect(inMailAnchor("about:srcdoc#K%C3%A4se")).toBe("Käse");
    expect(inMailAnchor("#")).toBe("");
    expect(inMailAnchor("https://example.com/#terms")).toBeNull();
    expect(inMailAnchor(undefined)).toBeNull();
  });
});

describe("parseMailto", () => {
  it("reads recipients, subject and body", () => {
    const link = parseMailto("mailto:a@example.com,b@example.com?cc=c@example.com&bcc=d@example.com&subject=Hello%20there&body=Line%201%0D%0ALine%202");
    expect(link?.to.map(r => r.emailAddress?.address)).toEqual(["a@example.com", "b@example.com"]);
    expect(link?.cc.map(r => r.emailAddress?.address)).toEqual(["c@example.com"]);
    expect(link?.bcc.map(r => r.emailAddress?.address)).toEqual(["d@example.com"]);
    expect(link?.subject).toBe("Hello there");
    expect(link?.body).toBe("Line 1\r\nLine 2");
  });

  it("accepts a to field, broken escapes and no address at all", () => {
    expect(parseMailto("MAILTO:?to=a%40example.com&subject=50%")?.to[0].emailAddress?.address).toBe("a@example.com");
    expect(parseMailto("mailto:?to=a%40example.com&subject=50%")?.subject).toBe("50%");
    expect(parseMailto("mailto:")?.to).toEqual([]);
  });

  it("ignores other links", () => {
    expect(parseMailto("https://example.com/?mailto:a@example.com")).toBeNull();
    expect(parseMailto(null)).toBeNull();
  });

  it("turns the body into editor content", () => {
    expect(textToHtml("a <b>\nc")).toBe("a &lt;b&gt;<br>c");
  });
});

describe("parseListUnsubscribe", () => {
  it("reads mail and web targets", () => {
    const info = parseListUnsubscribe([
      { name: "List-Unsubscribe", value: "<mailto:leave@example.com?subject=unsubscribe%20me>,\r\n <https://example.com/u?id=1>" },
    ]);
    expect(info?.mailto?.to[0].emailAddress?.address).toBe("leave@example.com");
    expect(info?.mailto?.subject).toBe("unsubscribe me");
    expect(info?.url).toBe("https://example.com/u?id=1");
    expect(info?.oneClick).toBe(false);
  });

  it("notices one-click support", () => {
    const info = parseListUnsubscribe([
      { name: "list-unsubscribe", value: "<https://example.com/u>" },
      { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
    ]);
    expect(info).toEqual({ url: "https://example.com/u", oneClick: true });
  });

  it("returns nothing without a usable target", () => {
    expect(parseListUnsubscribe([{ name: "List-Unsubscribe", value: "<http://example.com/u>, <javascript:alert(1)>" }])).toBeNull();
    expect(parseListUnsubscribe([{ name: "Subject", value: "Hi" }])).toBeNull();
    expect(parseListUnsubscribe(undefined)).toBeNull();
  });
});

describe("requestUnsubscribe", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(messagesApi.sendMail).mockClear();
  });

  const mailto = parseMailto("mailto:leave@example.com")!;

  it("posts to one-click targets", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", fetchMock);
    expect(await requestUnsubscribe({ url: "https://example.com/u", oneClick: true, mailto })).toBe("sent");
    expect(fetchMock).toHaveBeenCalledWith("https://example.com/u", expect.objectContaining({ method: "POST", mode: "no-cors", body: "List-Unsubscribe=One-Click" }));
    expect(messagesApi.sendMail).not.toHaveBeenCalled();
  });

  it("falls back to mail when the post fails", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await requestUnsubscribe({ url: "https://example.com/u", oneClick: true, mailto })).toBe("sent");
    expect(messagesApi.sendMail).toHaveBeenCalledWith(expect.objectContaining({ toRecipients: mailto.to, subject: "unsubscribe" }));
  });

  it("opens the page when there is nothing else", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    expect(await requestUnsubscribe({ url: "https://example.com/u", oneClick: false })).toBe("page");
    expect(open).toHaveBeenCalledWith("https://example.com/u", "_blank", "noopener,noreferrer");
  });
});

describe("buildPrintDocument", () => {
  it("keeps $ sequences of the subject as text", () => {
    const html = buildPrintDocument({ subject: "Save $100 today, $& and $' too" }, '<html><body class="mail"><p>Body</p></body></html>');
    expect(html).toContain("Save $100 today, $&amp; and $&#39; too</h2>");
    expect(html).toContain('<body class="mail"><h2');
    expect(html.match(/<p>Body<\/p>/g)).toHaveLength(1);
  });
});

describe("item attachments", () => {
  const item = (type?: string): Attachment => ({ id: "1", ...(type ? { item: { "@odata.type": type } } : {}) } as Attachment);

  it("tells messages, events and contacts apart", () => {
    expect(itemKind(item("#microsoft.graph.message"))).toBe("message");
    expect(itemKind(item("#microsoft.graph.eventMessage"))).toBe("message");
    expect(itemKind(item("#microsoft.graph.event"))).toBe("event");
    expect(itemKind(item("#microsoft.graph.contact"))).toBe("contact");
    expect(itemKind(item())).toBeUndefined();
  });

  it("names the raw file after the kind or its content", async () => {
    expect(await itemFileExtension(new Blob(["x"]), "event")).toBe(".ics");
    expect(await itemFileExtension(new Blob(["x"], { type: "text/calendar; charset=utf-8" }))).toBe(".ics");
    expect(await itemFileExtension(new Blob(["BEGIN:VCARD\r\nVERSION:3.0"]))).toBe(".vcf");
    expect(await itemFileExtension(new Blob(["\r\nbegin:vcalendar\r\n"]))).toBe(".ics");
    expect(await itemFileExtension(new Blob(["Received: from mail.example.com"]))).toBe(".eml");
  });
});

describe("meeting invitations", () => {
  const event = (id: string, from: string, to: string, extra: Partial<Event> = {}): Event => ({
    id, start: { dateTime: from, timeZone: "UTC" }, end: { dateTime: to, timeZone: "UTC" }, ...extra,
  });
  const meeting = event("m", "2024-09-11T10:00:00", "2024-09-11T11:00:00", { iCalUId: "uid" });

  it("lists what overlaps and takes up time", () => {
    const conflicts = meetingConflicts(meeting, [
      meeting,
      event("before", "2024-09-11T09:00:00", "2024-09-11T10:00:00"),
      event("overlap", "2024-09-11T10:30:00", "2024-09-11T12:00:00"),
      event("free", "2024-09-11T10:00:00", "2024-09-11T11:00:00", { showAs: "free" }),
      event("cancelled", "2024-09-11T10:00:00", "2024-09-11T11:00:00", { isCancelled: true }),
      event("same", "2024-09-11T10:00:00", "2024-09-11T11:00:00", { iCalUId: "uid" }),
    ]);
    expect(conflicts.map(e => e.id)).toEqual(["overlap"]);
  });

  it("turns picker values into a proposed time", () => {
    const time = proposedTime("2024-09-11T10:00", "2024-09-11T11:30");
    expect(time?.start).toEqual({ dateTime: new Date("2024-09-11T10:00").toISOString().slice(0, 19), timeZone: "UTC" });
    expect(time?.end.timeZone).toBe("UTC");
    expect(proposedTime("2024-09-11T10:00", "2024-09-11T10:00")).toBeNull();
    expect(proposedTime("", "2024-09-11T10:00")).toBeNull();
  });
});
