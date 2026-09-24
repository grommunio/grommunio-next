import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../../../api/graph";
import { initGraphClient, resetGraphClient } from "../../../api/utils";
import type { SessionProvider } from "../../../auth/types";
import { addFileAttachment, createTaskFromMessage, getDraft, getMessage, getMessagesById, messageBatch, moveMessages } from "../../../api/messages";

vi.mock("../../../api/graph", async importOriginal => ({
  ...await importOriginal<typeof import("../../../api/graph")>(),
  batch: vi.fn(),
  get: vi.fn(),
  getAll: vi.fn(),
  post: vi.fn(),
}));

const batch = vi.mocked(graph.batch);
const get = vi.mocked(graph.get);
const post = vi.mocked(graph.post);
const getAll = vi.mocked(graph.getAll);
const session = { kind: "microsoft", graphBaseUrl: "https://graph.example.com/", graphVersion: "v1.0", getAccessToken: async () => "token" } as unknown as SessionProvider;
const requests = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), method: "DELETE" as const, url: `/me/messages/m${i}` }));

beforeEach(() => vi.resetAllMocks());

describe("messageBatch", () => {
  it("keeps results of earlier chunks when a later chunk fails", async () => {
    batch
      .mockImplementationOnce(async chunk => chunk.map(r => ({ id: r.id, status: 204 })))
      .mockRejectedValueOnce(new graph.ApiError("offline", 0));
    const responses = await messageBatch(requests(25));
    expect(responses).toHaveLength(25);
    expect(responses.slice(0, 20).every(r => r.status === 204)).toBe(true);
    expect(responses.slice(20).every(r => r.status === 0)).toBe(true);
  });

  it("retries throttled requests after Retry-After", async () => {
    batch
      .mockImplementationOnce(async chunk => chunk.map(r => r.id === "1" ?
        { id: r.id, status: 429, headers: { "Retry-After": "0" } } : { id: r.id, status: 204 }))
      .mockImplementationOnce(async chunk => chunk.map(r => ({ id: r.id, status: 204 })));
    const responses = await messageBatch(requests(3));
    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch.mock.calls[1][0].map(r => r.id)).toEqual(["1"]);
    expect(responses.map(r => r.status)).toEqual([204, 204, 204]);
  });

  it("returns responses in request order for message moves", async () => {
    batch.mockImplementationOnce(async chunk => [...chunk].reverse().map(r => ({ id: r.id, status: 201, body: { id: "new" + r.id } })));
    const responses = await moveMessages(["a", "b"], "archive");
    expect(responses.map(r => r.body?.id)).toEqual(["new0", "new1"]);
  });
});

describe("getMessagesById", () => {
  it("tells missing messages from failed lookups", async () => {
    batch.mockImplementationOnce(async chunk => [
      { id: chunk[0].id, status: 200, body: { id: "a", subject: "A" } },
      { id: chunk[1].id, status: 404 },
      { id: chunk[2].id, status: 500 },
    ]);
    expect(await getMessagesById(["a", "b", "c"])).toEqual({ a: { id: "a", subject: "A" }, b: null });
    expect(batch.mock.calls[0][0][0].url).toMatch(/^\/me\/messages\/a\?\$select=id,/);
  });
});

describe("getMessage", () => {
  it("loads the meeting properties of event messages with a second request", async () => {
    get
      .mockResolvedValueOnce({ id: "m1", subject: "Lunch", "@odata.type": "#microsoft.graph.eventMessageRequest" })
      .mockResolvedValueOnce({ id: "m1", subject: "ignored", meetingMessageType: "meetingRequest", isAllDay: false, startDateTime: { dateTime: "2024-09-01T10:00:00", timeZone: "UTC" } });
    const message: any = await getMessage("m1");
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1]).toEqual(["/me/messages/m1"]);
    expect(message.subject).toBe("Lunch");
    expect(message.meetingMessageType).toBe("meetingRequest");
    expect(message.startDateTime.dateTime).toBe("2024-09-01T10:00:00");
  });

  it("asks once for ordinary mail", async () => {
    get.mockResolvedValueOnce({ id: "m2", "@odata.type": "#microsoft.graph.message" });
    await getMessage("m2");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("still returns the message when the meeting properties cannot be loaded", async () => {
    get.mockResolvedValueOnce({ id: "m3", "@odata.type": "#microsoft.graph.eventMessage" }).mockRejectedValueOnce(new graph.ApiError("nope", 500));
    expect((await getMessage("m3")).id).toBe("m3");
  });
});

describe("addFileAttachment", () => {
  it("reports the progress of an upload session", async () => {
    initGraphClient(session);
    post.mockResolvedValueOnce({ uploadUrl: "https://graph.example.com/upload/session" });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers() })
      .mockResolvedValueOnce({ ok: true, status: 201, headers: new Headers({ Location: "https://x/Attachments('att1')" }) });
    vi.stubGlobal("fetch", fetchMock);
    const file = new File([new Uint8Array(5 * 1024 * 1024)], "big.bin");
    const progress: number[] = [];
    const result = await addFileAttachment("d1", file, false, undefined, fraction => progress.push(fraction));
    vi.unstubAllGlobals();
    resetGraphClient();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("https://graph.example.com/upload/session");
    expect(progress).toEqual([0.8, 1]);
    expect(result.id).toBe("att1");
  });
});

describe("getDraft", () => {
  it("asks for the sensitivity and falls back when the server cannot expand it", async () => {
    get.mockRejectedValueOnce(new graph.ApiError("bad expand", 400)).mockResolvedValueOnce({ id: "d1" });
    expect((await getDraft("d1")).id).toBe("d1");
    expect(get.mock.calls[0][1]?.expand).toContain("Integer 0x0036");
    expect(get.mock.calls[0][1]?.headers).toBeUndefined();
    expect(get.mock.calls[1][1]).not.toHaveProperty("expand");
  });

  it("passes other errors on", async () => {
    get.mockRejectedValueOnce(new graph.ApiError("gone", 404));
    await expect(getDraft("d2")).rejects.toThrow("gone");
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("createTaskFromMessage", () => {
  const message = { id: "m1", subject: "Invoice", bodyPreview: "Please pay", importance: "high" as const, webLink: "https://outlook.example/m1" };

  it("adds the task to the default list and links the message", async () => {
    getAll.mockResolvedValue([{ id: "other" }, { id: "tasks", wellknownListName: "defaultList" }]);
    post.mockResolvedValueOnce({ id: "t1" }).mockResolvedValueOnce({});
    expect((await createTaskFromMessage(message)).id).toBe("t1");
    expect(post.mock.calls[0]).toEqual(["/me/todo/lists/tasks/tasks", {
      title: "Invoice", body: { contentType: "text", content: "Please pay" }, importance: "high",
    }]);
    expect(post.mock.calls[1]).toEqual(["/me/todo/lists/tasks/tasks/t1/linkedResources", {
      webUrl: "https://outlook.example/m1", applicationName: "Mail", displayName: "Invoice", externalId: "m1",
    }]);
  });

  // A grommunio server answers webLink null, the caller names a window of the app
  it("links a message that has no page of its own", async () => {
    getAll.mockResolvedValue([{ id: "tasks", wellknownListName: "defaultList" }]);
    post.mockResolvedValueOnce({ id: "t1" }).mockResolvedValueOnce({});
    await createTaskFromMessage({ ...message, webLink: null }, "https://next.example/mail/inbox/m1?popout=message");
    expect(post.mock.calls[1]).toEqual(["/me/todo/lists/tasks/tasks/t1/linkedResources", {
      webUrl: "https://next.example/mail/inbox/m1?popout=message", applicationName: "Mail", displayName: "Invoice", externalId: "m1",
    }]);
  });

  it("keeps the reference to the message when there is no address at all", async () => {
    getAll.mockResolvedValue([{ id: "tasks", wellknownListName: "defaultList" }]);
    post.mockResolvedValueOnce({ id: "t1" }).mockResolvedValueOnce({});
    await createTaskFromMessage({ ...message, webLink: null });
    expect(post.mock.calls[1][1]).toEqual({ applicationName: "Mail", displayName: "Invoice", externalId: "m1" });
  });

  it("keeps the task when the link cannot be added", async () => {
    getAll.mockResolvedValue([{ id: "only" }]);
    post.mockResolvedValueOnce({ id: "t2" }).mockRejectedValueOnce(new graph.ApiError("no", 500));
    expect((await createTaskFromMessage(message)).id).toBe("t2");
  });

  it("fails without a task list", async () => {
    getAll.mockResolvedValue([]);
    await expect(createTaskFromMessage(message)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
});
