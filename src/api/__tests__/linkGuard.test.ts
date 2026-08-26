import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, checkLink, FOREIGN_LINK, getAll, getNextPage, isForeignLink, uploadTarget } from "../graph";
import { initGraphClient, resetGraphClient } from "../utils";
import { addFileAttachment, getMessagesDelta } from "../messages";
import { addEventFileAttachment } from "../calendar";
import { addTaskAttachment, getCompletedTasks } from "../tasks";
import { setCurrentSession } from "../../auth/session";
import type { BackendKind, SessionProvider } from "../../auth/types";

const GROMMUNIO = "https://mail.example.com/";
const MICROSOFT = "https://graph.microsoft.com/";

function signIn(kind: BackendKind, graphBaseUrl: string) {
  const session = { kind, graphBaseUrl, graphVersion: "v1.0", getAccessToken: async () => "token" } as unknown as SessionProvider;
  setCurrentSession(session);
  initGraphClient(session);
}

type Call = { url: string; method: string; authorization: string | null };
const calls: Call[] = [];
// The Prefer header of each call
const prefers: Array<string | null> = [];

// Answers by the first matching part of the URL, {} otherwise
function serve(answers: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    calls.push({ url, method: init.method || "GET", authorization: headers.get("Authorization") });
    prefers.push(headers.get("Prefer"));
    const key = Object.keys(answers).find(part => url.includes(part));
    const body = key ? answers[key] : {};
    return body instanceof Response ? body.clone() : new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
}

const bigFile = () => new File([new Uint8Array(3 * 1024 * 1024 + 1)], "big.bin");

async function refused(promise: Promise<unknown>) {
  const err = await promise.then(() => undefined, e => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.code).toBe(FOREIGN_LINK);
  expect(isForeignLink(err)).toBe(true);
}

afterEach(() => {
  calls.length = 0;
  prefers.length = 0;
  resetGraphClient();
  setCurrentSession(undefined);
  vi.unstubAllGlobals();
});

const HOSTILE = [
  ["another host", "https://evil.example.net/v1.0/me/messages?$skip=10"],
  ["Microsoft Graph", "https://graph.microsoft.com/v1.0/me/messages?$skip=10"],
  ["a subdomain", "https://x.mail.example.com/v1.0/me/messages"],
  ["a host that only starts alike", "https://mail.example.com.evil.net/v1.0/me/messages"],
  ["another port", "https://mail.example.com:8443/v1.0/me/messages"],
  ["http", "http://mail.example.com/v1.0/me/messages"],
  ["the server as user name", "https://mail.example.com@evil.example.net/v1.0/me/messages"],
  ["credentials for the own server", "https://user:secret@mail.example.com/v1.0/me/messages"],
  ["no scheme", "//evil.example.net/v1.0/me/messages"],
  ["backslashes", "\\\\evil.example.net\\v1.0\\me\\messages"],
  ["a backslash before the host", "https:\\\\evil.example.net/v1.0/me/messages"],
  ["a tab in the host", "https://evil.exam\tple.net/v1.0/me/messages"],
  ["a blank in front", " https://graph.microsoft.com/v1.0/me/messages"],
  ["a line break in front", "\nhttps://graph.microsoft.com/v1.0/me/messages"],
  ["another scheme", "javascript:alert(1)"],
  ["a data URL", "data:application/json,{}"],
  ["a host inside a path", "/me/https://graph.microsoft.com/v1.0/me/messages"],
  ["a host after a prefix", "xhttps://graph.microsoft.com/v1.0/me/messages"],
  ["nothing", ""],
] as const;

describe("checkLink on grommunio", () => {
  it.each(HOSTILE)("refuses %s", (_name, link) => {
    signIn("grommunio", GROMMUNIO);
    expect(() => checkLink(link)).toThrowError(ApiError);
    expect(() => checkLink(link)).toThrowError(/another server/);
  });

  it.each([
    "https://mail.example.com/v1.0/me/messages?$skip=10",
    "https://mail.example.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc",
    "https://MAIL.example.com/v1.0/me/messages",
    "https://mail.example.com:443/v1.0/me/messages",
    "/me/messages?$skip=10",
    "me/messages?$filter=subject eq 'a:b'",
  ])("keeps %s", link => {
    signIn("grommunio", GROMMUNIO);
    expect(checkLink(link)).toBe(link);
  });

  it("compares the port of the server", () => {
    signIn("grommunio", "https://mail.example.com:8443/");
    expect(checkLink("https://mail.example.com:8443/v1.0/me")).toBe("https://mail.example.com:8443/v1.0/me");
    expect(() => checkLink("https://mail.example.com/v1.0/me")).toThrowError(ApiError);
  });

  it("refuses every absolute link without a client", () => {
    expect(() => checkLink("https://mail.example.com/v1.0/me")).toThrowError(ApiError);
    expect(checkLink("/me/messages")).toBe("/me/messages");
  });
});

describe("checkLink on Microsoft", () => {
  it("keeps the links Graph hands out", () => {
    signIn("microsoft", MICROSOFT);
    const link = "https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages?%24select=id&%24top=50&%24skip=50";
    expect(checkLink(link)).toBe(link);
  });

  it.each([
    "https://mail.example.com/v1.0/me/messages",
    "https://graph.microsoft.com.evil.net/v1.0/me/messages",
    "https://graph.microsoft.us/v1.0/me/messages",
    "http://graph.microsoft.com/v1.0/me/messages",
    "https://graph.microsoft.com@evil.example.net/v1.0/me",
    "//evil.example.net/v1.0/me",
  ])("refuses %s", link => {
    signIn("microsoft", MICROSOFT);
    expect(() => checkLink(link)).toThrowError(ApiError);
  });
});

describe("paging", () => {
  it.each(HOSTILE)("getNextPage does not follow %s", async (_name, link) => {
    signIn("grommunio", GROMMUNIO);
    serve();
    await refused(getNextPage(link));
    expect(calls).toHaveLength(0);
  });

  it("getNextPage follows a link to the own server with the token", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ "$skip=10": { value: [{ id: "b" }] } });
    const page = await getNextPage("https://mail.example.com/v1.0/me/messages?$skip=10");
    expect(page.value).toEqual([{ id: "b" }]);
    expect(calls).toEqual([{ url: "https://mail.example.com/v1.0/me/messages?$skip=10", method: "GET", authorization: "Bearer token" }]);
  });

  it("getNextPage follows a relative link on the own server", async () => {
    signIn("grommunio", GROMMUNIO);
    serve();
    await getNextPage("/me/messages?$skip=10");
    expect(calls.map(c => c.url)).toEqual(["https://mail.example.com/v1.0/me/messages?$skip=10"]);
  });

  it("getAll stops at a next link to Microsoft Graph while on grommunio", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ "/me/contacts": { value: [{ id: "a" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/contacts?$skip=1" } });
    await refused(getAll("/me/contacts"));
    expect(calls.map(c => c.url)).toEqual(["https://mail.example.com/v1.0/me/contacts"]);
  });

  it("getAll stops at a next link to another server while on Microsoft", async () => {
    signIn("microsoft", MICROSOFT);
    serve({ "/me/contacts": { value: [{ id: "a" }], "@odata.nextLink": "https://mail.example.com/v1.0/me/contacts?$skip=1" } });
    await refused(getAll("/me/contacts"));
    expect(calls).toHaveLength(1);
  });

  it("getAll follows the next links of the own server", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({
      "$skip=1": { value: [{ id: "b" }] },
      "/me/contacts": { value: [{ id: "a" }], "@odata.nextLink": "https://mail.example.com/v1.0/me/contacts?$skip=1" },
    });
    expect(await getAll("/me/contacts")).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("does not load completed tasks from another server", async () => {
    signIn("grommunio", GROMMUNIO);
    serve();
    await refused(getCompletedTasks("L", "https://graph.microsoft.com/v1.0/me/todo/lists/L/tasks?$skip=100"));
    expect(calls).toHaveLength(0);
  });
});

describe("delta sync", () => {
  it.each([
    "https://evil.example.net/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x",
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x",
    "http://mail.example.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x",
    "//evil.example.net/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x",
    "https://mail.example.com@evil.example.net/delta?$deltatoken=x",
  ])("does not follow the delta link %s", async link => {
    signIn("grommunio", GROMMUNIO);
    serve();
    await refused(getMessagesDelta("inbox", link));
    expect(calls).toHaveLength(0);
  });

  it("does not follow a foreign next link of a delta round", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ "/messages/delta": { value: [{ id: "a" }], "@odata.nextLink": "https://evil.example.net/v1.0/delta?$skiptoken=x" } });
    await refused(getMessagesDelta("inbox"));
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).origin).toBe("https://mail.example.com");
  });

  it("continues from a delta link of the own server", async () => {
    signIn("grommunio", GROMMUNIO);
    const next = "https://mail.example.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=y";
    serve({ "$deltatoken=x": { value: [{ id: "a" }], "@odata.deltaLink": next } });
    const result = await getMessagesDelta("inbox", "https://mail.example.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x");
    expect(result).toEqual({ value: [{ id: "a" }], removed: [], deltaLink: next });
  });

  // The links of a grommunio server carry no page size
  it("asks for the page size on every page and every poll", async () => {
    signIn("grommunio", GROMMUNIO);
    const base = "https://mail.example.com/v1.0/me/mailFolders/inbox/messages/delta";
    serve({
      "$skiptoken=p2": { value: [{ id: "b" }], "@odata.deltaLink": `${base}?$deltatoken=d1` },
      "$deltatoken=d1": { value: [{ id: "c" }], "@odata.nextLink": `${base}?$skiptoken=p3` },
      "$skiptoken=p3": { value: [], "@odata.deltaLink": `${base}?$deltatoken=d2` },
      "/messages/delta": { value: [{ id: "a" }], "@odata.nextLink": `${base}?$skiptoken=p2` },
    });
    const first = await getMessagesDelta("inbox");
    expect(first.value.map(m => m.id)).toEqual(["a", "b"]);
    const poll = await getMessagesDelta("inbox", first.deltaLink, 25);
    expect(poll.deltaLink).toBe(`${base}?$deltatoken=d2`);
    expect(prefers).toEqual(["odata.maxpagesize=50", "odata.maxpagesize=50", "odata.maxpagesize=25", "odata.maxpagesize=25"]);
  });
});

const HOSTILE_UPLOADS = [
  "https://evil.example.net/v1.0/uploadSessions/t",
  "https://graph.microsoft.com/v1.0/uploadSessions/t",
  "https://outlook.office.com/api/v2.0/Users('u')/Messages('m')/AttachmentSessions('s')?authtoken=t",
  "http://mail.example.com/v1.0/uploadSessions/t",
  "https://mail.example.com@evil.example.net/v1.0/uploadSessions/t",
  "https://user:secret@mail.example.com/v1.0/uploadSessions/t",
  "//evil.example.net/v1.0/uploadSessions/t",
  "\\\\evil.example.net\\uploadSessions\\t",
];

describe("upload sessions on grommunio", () => {
  const OWN = "https://mail.example.com/v1.0/uploadSessions/t";
  const created = () => new Response(null, { status: 201, headers: { Location: "https://mail.example.com/v1.0/me/messages/m/attachments/att1" } });

  it.each(HOSTILE_UPLOADS)("mail sends nothing to %s", async uploadUrl => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl } });
    await refused(addFileAttachment("m", bigFile()));
    expect(calls.map(c => c.method)).toEqual(["POST"]);
  });

  it.each(HOSTILE_UPLOADS)("the calendar sends nothing to %s", async uploadUrl => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl } });
    await refused(addEventFileAttachment("e", bigFile()));
    expect(calls.map(c => c.method)).toEqual(["POST"]);
  });

  it.each(HOSTILE_UPLOADS)("tasks send nothing to %s", async uploadUrl => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl } });
    await refused(addTaskAttachment("L", "t", bigFile()));
    expect(calls.map(c => c.method)).toEqual(["POST"]);
  });

  it("mail uploads to the own server without the token", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl: OWN }, "uploadSessions/t": created() });
    const result = await addFileAttachment("m", bigFile());
    expect(result.id).toBe("att1");
    expect(calls[1]).toEqual({ url: OWN, method: "PUT", authorization: null });
  });

  it("the calendar uploads to the own server", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl: OWN }, "uploadSessions/t": created() });
    await addEventFileAttachment("e", bigFile());
    expect(calls[1]).toEqual({ url: OWN, method: "PUT", authorization: null });
  });

  it("tasks upload to the own server with the token", async () => {
    signIn("grommunio", GROMMUNIO);
    serve({ createUploadSession: { uploadUrl: OWN }, "uploadSessions/t": created(), "/attachments": { value: [] } });
    await addTaskAttachment("L", "t", bigFile());
    expect(calls[1]).toEqual({ url: OWN, method: "PUT", authorization: "Bearer token" });
  });

  it("sends a relative upload link to the Graph server, not to the page", async () => {
    signIn("grommunio", GROMMUNIO);
    expect(uploadTarget("/v1.0/uploadSessions/t")).toBe(OWN);
    serve({ createUploadSession: { uploadUrl: "/v1.0/uploadSessions/t" }, "uploadSessions/t": created() });
    await addFileAttachment("m", bigFile());
    expect(calls[1].url).toBe(OWN);
  });
});

describe("upload sessions on Microsoft", () => {
  const OUTLOOK = "https://outlook.office.com/api/v2.0/Users('u')/Messages('m')/AttachmentSessions('s')?authtoken=t";

  it("mail still uploads to Outlook without the token", async () => {
    signIn("microsoft", MICROSOFT);
    serve({ createUploadSession: { uploadUrl: OUTLOOK }, AttachmentSessions: new Response(null, { status: 201, headers: { Location: "https://outlook.office.com/api/v2.0/Users('u')/Messages('m')/Attachments('att1')" } }) });
    const result = await addFileAttachment("m", bigFile());
    expect(result.id).toBe("att1");
    expect(calls[1]).toEqual({ url: OUTLOOK, method: "PUT", authorization: null });
  });

  it("the calendar still uploads to Outlook", async () => {
    signIn("microsoft", MICROSOFT);
    serve({ createUploadSession: { uploadUrl: "https://outlook.office365.com/api/v2.0/s?authtoken=t" } });
    await addEventFileAttachment("e", bigFile());
    expect(calls[1].url).toBe("https://outlook.office365.com/api/v2.0/s?authtoken=t");
  });

  it("tasks upload to Graph with the token", async () => {
    signIn("microsoft", MICROSOFT);
    const uploadUrl = "https://graph.microsoft.com/v1.0/me/todo/lists/L/tasks/t/attachmentSessions/s";
    serve({ createUploadSession: { uploadUrl }, "/attachments": { value: [] } });
    await addTaskAttachment("L", "t", bigFile());
    expect(calls[1]).toEqual({ url: uploadUrl, method: "PUT", authorization: "Bearer token" });
  });

  it("tasks do not send the token to Outlook", async () => {
    signIn("microsoft", MICROSOFT);
    serve({ createUploadSession: { uploadUrl: OUTLOOK } });
    await refused(addTaskAttachment("L", "t", bigFile()));
    expect(calls.map(c => c.method)).toEqual(["POST"]);
  });

  it.each([
    "https://evil.example.net/upload",
    "http://outlook.office.com/api/v2.0/s",
    "https://outlook.office.com.evil.net/api/v2.0/s",
    "https://outlook.office.com@evil.example.net/api/v2.0/s",
    "//evil.example.net/upload",
  ])("mail sends nothing to %s", async uploadUrl => {
    signIn("microsoft", MICROSOFT);
    serve({ createUploadSession: { uploadUrl } });
    await refused(addFileAttachment("m", bigFile()));
    expect(calls.map(c => c.method)).toEqual(["POST"]);
  });
});
