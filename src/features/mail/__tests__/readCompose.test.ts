import { describe, expect, it } from "vitest";
import type { Attachment, FileAttachment } from "microsoft-graph";
import { hasMeetingDetails, inlineCandidates, isMeetingMessage, listedAttachments, prepareMailHtml, referencedCids, uniqueBodyContent } from "../utils";
import {
  carriesFiles, composeFocusTarget, defaultSendTime, dropsAsAttachments, eventFromMessage, htmlToPlainText, matchRank, mentionsAttachment,
  messageSensitivity, nextHalfHour, readingParagraphs, replaceInlineImageSources, resolveCidSources, sensitivityProperty, templateHtml, toDateTimeLocal,
} from "../utils-compose";
import { DEFAULT_MAIL_PREFS, MAX_TEMPLATES, validTemplates } from "../prefs";
import { parseRoaming } from "../roaming";

describe("remote content blocking", () => {
  const block = (body: string) => prepareMailHtml(body, { blockRemote: true });

  it("removes remote media sources and posters", () => {
    const result = block(`<video src="https://t.example/v.mp4" poster="https://t.example/p.png"></video>
      <audio><source src="//t.example/a.mp3"></audio><video><track src="https://t.example/t.vtt"></video>`);
    expect(result.html).not.toContain("t.example");
    expect(result.blockedRemote).toBe(4);
  });

  it("drops @import rules even without url()", () => {
    const result = block(`<style>@import "https://t.example/x.css"; p { color: red; }</style><p>x</p>`);
    expect(result.html).not.toContain("t.example");
    expect(result.html).toContain("color: red");
    expect(result.blockedRemote).toBe(1);
  });

  it("neutralises quoted URLs in image-set()", () => {
    const result = block(`<div style='background-image: image-set("https://t.example/a.png" 1x)'>x</div>`);
    expect(result.html).not.toContain("t.example");
    expect(result.blockedRemote).toBe(1);
  });

  it("keeps local content and counts nothing", () => {
    const result = block(`<style>p { color: red; }</style><p style="color: blue">x</p><img src="data:image/png;base64,AAAA">`);
    expect(result.blockedRemote).toBe(0);
    expect(result.html).toContain("data:image/png;base64,AAAA");
  });

  it("catches url() with an escaped scheme", () => {
    const result = block(`<div style="background:url(\\68ttps://t.example/p.png)">x</div><style>p { background: u\\72l(\\000068 ttps://t.example/q.png) }</style>`);
    expect(result.blockedRemote).toBe(2);
    expect(result.html).not.toContain("t.example");
  });

  it("keeps harmless escapes as they are", () => {
    const result = block(`<style>p::before { content: "\\201C"; }</style><p>x</p>`);
    expect(result.blockedRemote).toBe(0);
    expect(result.html).toContain("\\201C");
  });

  it("gives the frame a policy without network access", () => {
    const { html } = block("<p>x</p>");
    const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1] || "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("img-src data: blob:;");
    expect(policy).not.toContain("http");
    expect(html.indexOf("<meta")).toBeLessThan(html.indexOf("<style"));
  });

  it("allows only images and media when they are shown", () => {
    const { html } = prepareMailHtml("<p>x</p>", {});
    const policy = html.match(/Content-Security-Policy" content="([^"]*)"/)?.[1] || "";
    expect(policy).toContain("img-src data: blob: http: https:");
    expect(policy).toContain("font-src data:");
    expect(policy).toContain("default-src 'none'");
  });

  it("does not let the mail set a policy of its own", () => {
    const { html } = block(`<meta http-equiv="Content-Security-Policy" content="default-src *"><p>x</p>`);
    expect(html.match(/Content-Security-Policy/g)).toHaveLength(1);
    expect(html).not.toContain("default-src *");
  });

  it("leaves remote media alone when not blocking", () => {
    const result = prepareMailHtml(`<video src="https://t.example/v.mp4"></video>`, { blockRemote: false });
    expect(result.html).toContain("https://t.example/v.mp4");
  });
});

describe("inlineCandidates", () => {
  it("prefers attachments flagged inline", () => {
    const list: Attachment[] = [
      { id: "1", isInline: true, contentType: "image/png" },
      { id: "2", isInline: false, contentType: "image/jpeg" },
    ];
    expect(inlineCandidates(list).map(a => a.id)).toEqual(["1"]);
  });

  it("falls back to images when nothing is flagged inline", () => {
    const list: Attachment[] = [
      { id: "1", isInline: false, contentType: "application/pdf" },
      { id: "2", isInline: false, contentType: "IMAGE/PNG" },
    ];
    expect(inlineCandidates(list).map(a => a.id)).toEqual(["2"]);
  });
});

describe("resolveCidSources", () => {
  it("shows cid: images through URLs and restores them on save", () => {
    const html = `<p><img src="cid:image001.png@01D" alt=""><img src="cid:missing"></p>`;
    const urls = new Map([["image001.png@01D", "blob:http://app/1"]]);
    const resolved = resolveCidSources(html, urls);
    expect(resolved.html).toBe(`<p><img src="blob:http://app/1" alt=""><img src="cid:missing"></p>`);
    expect(replaceInlineImageSources(resolved.html, resolved.sources)).toBe(html);
  });

  it("matches encoded and bracketed Content-IDs", () => {
    const resolved = resolveCidSources(`<img src="cid:a%40b">`, new Map([["a@b", "blob:x"]]));
    expect(resolved.html).toBe(`<img src="blob:x">`);
    expect(resolved.sources.get("blob:x")).toBe("cid:a%40b");
  });

  it("returns the body unchanged without URLs", () => {
    expect(resolveCidSources(`<img src="cid:a">`, new Map()).html).toBe(`<img src="cid:a">`);
  });
});

describe("dark mode rendering", () => {
  const body = '<table><tr><td bgcolor="#1d4b99" style="color:#ffffff">Title</td></tr></table><p style="color:#000000">Text</p><p>Plain</p>';

  it("declares the dark color scheme and keeps inheritance", () => {
    const { html } = prepareMailHtml(body, { dark: true });
    expect(html).toContain("color-scheme: dark");
    expect(html).not.toContain("color-scheme: light");
    expect(html).toContain("<p>Plain</p>");
    expect(html).not.toMatch(/color:\s*#000000/);
  });

  it("shows the original on a white page", () => {
    const { html } = prepareMailHtml(body, { dark: true, keepColors: true });
    expect(html).toContain("color-scheme: light");
    expect(html).not.toContain("color-scheme: dark");
    expect(html).toContain("background: #fff");
    expect(html).toContain('bgcolor="#1d4b99"');
    expect(html).toMatch(/color:\s*(#000000|rgb\(0, 0, 0\))/);
  });

  it("declares the light color scheme otherwise", () => {
    const { html } = prepareMailHtml(body, {});
    expect(html).toContain("color-scheme: light");
    expect(html).not.toContain("background: #fff");
  });
});

describe("inline images that are still loading", () => {
  it("uses a placeholder and reports nothing missing", () => {
    const result = prepareMailHtml('<img src="cid:one">', { inlinePending: true });
    expect(result.missingInline).toBe(0);
    expect(result.html).toContain("data:image/gif;base64,");
  });

  it("reports them once loading is over", () => {
    const result = prepareMailHtml('<img src="cid:one">', {});
    expect(result.missingInline).toBe(1);
    expect(result.html).not.toContain("data:image/gif");
  });
});

describe("meeting messages", () => {
  it("recognises them by type when the meeting properties are not loaded", () => {
    const listed = { id: "a", "@odata.type": "#microsoft.graph.eventMessageRequest" };
    expect(isMeetingMessage(listed)).toBe(true);
    expect(hasMeetingDetails(listed)).toBe(false);
    expect(isMeetingMessage({ id: "b", "@odata.type": "#microsoft.graph.message" } as any)).toBe(false);
    expect(isMeetingMessage({ id: "c" })).toBe(false);
  });

  it("uses the meeting type once it is there", () => {
    expect(hasMeetingDetails({ id: "a", meetingMessageType: "meetingRequest" } as any)).toBe(true);
    expect(isMeetingMessage({ id: "a", meetingMessageType: "none", "@odata.type": "#microsoft.graph.eventMessage" } as any)).toBe(false);
  });
});

describe("attachment well", () => {
  const pdf: Attachment = { id: "1", name: "scan.pdf", isInline: true, contentType: "application/pdf" };
  const logo: FileAttachment = { id: "2", name: "logo.png", isInline: true, contentType: "image/png", contentId: "<logo@x>", contentBytes: "AAAA" };
  const file: Attachment = { id: "3", name: "a.docx", isInline: false };

  it("lists inline files of a body without cid references", () => {
    expect(listedAttachments([pdf, file], "<p>See the scan</p>", false).map(a => a.id)).toEqual(["1", "3"]);
  });

  it("hides only what the body shows", () => {
    const unused: FileAttachment = { ...pdf, contentId: "scan@x", contentBytes: "AAAA" };
    const body = '<img src="cid:logo@x">';
    expect(listedAttachments([unused, logo, file], body, true).map(a => a.id)).toEqual(["1", "3"]);
  });

  it("holds inline files back until their Content-ID is known", () => {
    const body = '<img src="cid:logo@x">';
    expect(listedAttachments([pdf, file], body, false).map(a => a.id)).toEqual(["3"]);
    expect(listedAttachments([pdf, file], body, true).map(a => a.id)).toEqual(["1", "3"]);
  });

  it("reads encoded references", () => {
    expect([...referencedCids('<img src="cid:a%40b"><td background="cid:c@d">')]).toEqual(["a@b", "c@d"]);
  });
});

describe("uniqueBodyContent", () => {
  const quoted = "<blockquote>" + "Earlier text of the conversation. ".repeat(10) + "</blockquote>";

  it("returns the new part of a reply", () => {
    const message = { body: { contentType: "html" as const, content: `<p>Thanks!</p>${quoted}` }, uniqueBody: { contentType: "html" as const, content: "<html><body><p>Thanks!</p></body></html>" } };
    expect(uniqueBodyContent(message)).toBe(message.uniqueBody.content);
  });

  it("keeps the body when the unique part is empty or about as long", () => {
    const body = { contentType: "html" as const, content: `<p>Thanks!</p>${quoted}` };
    expect(uniqueBodyContent({ body, uniqueBody: { contentType: "html", content: "<html><body><div>&nbsp;</div></body></html>" } })).toBeNull();
    expect(uniqueBodyContent({ body, uniqueBody: { contentType: "html", content: body.content } })).toBeNull();
    expect(uniqueBodyContent({ body })).toBeNull();
  });
});

describe("compose helpers", () => {
  const to = [{ emailAddress: { address: "a@b.c" } }];

  it("starts replies in the body and forwards in the To field", () => {
    expect(composeFocusTarget("reply", { toRecipients: to, subject: "Re: x" })).toBe("body");
    expect(composeFocusTarget("replyAll", { toRecipients: [], subject: "Re: x" })).toBe("body");
    expect(composeFocusTarget("forward", { toRecipients: [], subject: "Fw: x" })).toBe("to");
    expect(composeFocusTarget("new", { toRecipients: [], subject: "" })).toBe("to");
    expect(composeFocusTarget("new", { toRecipients: to, subject: "" })).toBe("subject");
    expect(composeFocusTarget("draft", { toRecipients: to, subject: "x" })).toBe("body");
  });

  it("ranks an exact address before prefixes and substrings", () => {
    const term = "ann@example.org";
    expect(matchRank("ann@example.org", "Ann", term)).toBe(0);
    expect(matchRank("joann@example.org", "Jo Ann", term)).toBe(3);
    expect(matchRank("bob@example.org", "Bob", term)).toBe(-1);
    expect(matchRank("ann.lee@example.org", "Lee, Ann", "ann")).toBe(1);
    expect(matchRank("lee@example.org", "Lee Annabel", "ann")).toBe(2);
  });

  it("tells file drags and non-image drops apart", () => {
    expect(carriesFiles({ types: ["text/plain", "Files"] })).toBe(true);
    expect(carriesFiles({ types: ["text/html"] })).toBe(false);
    expect(carriesFiles(null)).toBe(false);
    expect(dropsAsAttachments([{ type: "image/png" }])).toBe(false);
    expect(dropsAsAttachments([{ type: "image/png" }, { type: "application/pdf" }])).toBe(true);
    expect(dropsAsAttachments([{ type: "" }])).toBe(true);
  });

  it("notices a mentioned attachment only in the new text", () => {
    expect(mentionsAttachment("<p>Please find the report attached.</p>")).toBe(true);
    expect(mentionsAttachment("<p>Die Datei ist im Anhang.</p>")).toBe(true);
    expect(mentionsAttachment('<p>Thanks</p><hr><div id="divRplyFwdMsg">see attachment</div>')).toBe(false);
    expect(mentionsAttachment('<p>Ok</p><div class="signature">Attachments are scanned</div>')).toBe(false);
    expect(mentionsAttachment("<p>See you tomorrow</p>")).toBe(false);
  });

  it("proposes tomorrow morning in local time", () => {
    const next = defaultSendTime(new Date(2026, 0, 31, 17, 45));
    expect(toDateTimeLocal(next)).toBe("2026-02-01T08:00");
  });
});

describe("plain text, templates and items made from a message", () => {
  it("turns formatted text into lines", () => {
    expect(htmlToPlainText("<style>p{color:red}</style><p>Hello&nbsp;<b>you</b></p><div>one<br>two</div><p></p><p></p><p>end</p>"))
      .toBe("Hello you\none\ntwo\n\nend");
    expect(htmlToPlainText("")).toBe("");
  });

  it("splits a message into paragraphs to read", () => {
    expect(readingParagraphs("<h1>Title</h1><p>First.</p><p> </p><table><tr><td>Cell</td></tr></table>")).toEqual(["Title", "First.", "Cell"]);
    expect(readingParagraphs("a\n\n<b>\n", "text")).toEqual(["a", "<b>"]);
  });

  it("keeps templates free of scripts and of images that belong to a draft", () => {
    const html = templateHtml('<p onclick="x()">Hi</p><img src="cid:a@b"><img src="blob:http://x/1"><img src="https://example.com/logo.png"><script>x()</script>');
    expect(html).toBe('<p>Hi</p><img src="https://example.com/logo.png">');
  });

  it("drops stored templates it cannot use", () => {
    const good = { id: "1", title: "Thanks", html: "<p>Thanks</p>" };
    expect(validTemplates([good, { id: "2", title: 3, html: "" }, null, { ...good, extra: true }])).toEqual([good, good]);
    expect(validTemplates("x")).toEqual([]);
    expect(validTemplates(Array.from({ length: 30 }, () => good))).toHaveLength(MAX_TEMPLATES);
    const roamed = parseRoaming(JSON.stringify({ updated: 1, prefs: { templates: [good, { id: 1 }] } }), DEFAULT_MAIL_PREFS);
    expect(roamed?.prefs.templates).toEqual([good]);
  });

  it("reads and writes the sensitivity property", () => {
    expect(messageSensitivity({})).toBe("normal");
    expect(messageSensitivity({ singleValueExtendedProperties: [{ id: "Integer 0x36", value: "2" }] })).toBe("normal");
    expect(messageSensitivity({ singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }] })).toBe("private");
    expect(messageSensitivity({ singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "9" }] })).toBe("normal");
    expect(sensitivityProperty("confidential")).toEqual({ id: "Integer 0x0036", value: "3" });
  });

  it("builds an event with the text of the message", () => {
    const event = eventFromMessage(
      { subject: "Offer", body: { contentType: "html", content: "<p>Details</p><script>x()</script>" } }, "", "2024-09-02T10:30", "2024-09-02T11:00", "Europe/Vienna");
    expect(event).toEqual({
      subject: "Offer",
      body: { contentType: "html", content: "<p>Details</p>" },
      start: { dateTime: "2024-09-02T10:30:00", timeZone: "Europe/Vienna" },
      end: { dateTime: "2024-09-02T11:00:00", timeZone: "Europe/Vienna" },
    });
    expect(eventFromMessage({ bodyPreview: "Short" }, "Call", "2024-09-02T10:30", "2024-09-02T11:00", "UTC"))
      .toMatchObject({ subject: "Call", body: { contentType: "text", content: "Short" } });
  });

  it("starts events at the next half hour", () => {
    expect(toDateTimeLocal(nextHalfHour(new Date(2024, 8, 2, 10, 5, 30)))).toBe("2024-09-02T10:30");
    expect(toDateTimeLocal(nextHalfHour(new Date(2024, 8, 2, 23, 30)))).toBe("2024-09-03T00:00");
  });
});
