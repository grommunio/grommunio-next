import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@microsoft/microsoft-graph-client";

type Handler = (url: string, init: RequestInit) => unknown;
let handler: Handler = () => ({});
const calls: string[] = [];

const testClient = Client.initWithMiddleware({
  baseUrl: "https://mail.example.com/v1.0/",
  middleware: {
    execute: async (context: any) => {
      const url = typeof context.request === "string" ? context.request : context.request.url;
      calls.push(url);
      const result = await handler(url, context.options);
      context.response = result instanceof Response ? result : new Response(JSON.stringify(result), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    },
  } as any,
});

vi.mock("../utils", () => ({ get graphClient() { return testClient; }, graphBaseOrigin: () => "https://mail.example.com" }));

const { get, post, batch, putChunk } = await import("../graph");
const { getFileContent } = await import("../fileContent");
const { setCurrentSession } = await import("../../auth/session");

// In small steps, the SDK reads response bodies outside the fake clock
const advance = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) await vi.advanceTimersByTimeAsync(100);
};

const busy = (retryAfter: string) => new Response(JSON.stringify({ error: { code: "ErrorServerBusy", message: "E-6161" } }), {
  status: 429, headers: { "Content-Type": "application/json", "Retry-After": retryAfter },
});

afterEach(() => {
  calls.length = 0;
  handler = () => ({});
  setCurrentSession(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("throttling on the grommunio backend", () => {
  it("lets other requests through while a refused one waits", async () => {
    vi.useFakeTimers();
    setCurrentSession({ kind: "grommunio" } as any);
    let sessions = 0;
    handler = url => url.includes("createUploadSession") && !sessions++ ? busy("30") : { ok: true };
    const session = post<any>("/me/messages/1/attachments/createUploadSession", {});
    await advance(100);
    await expect(get("/me/mailFolders")).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    await advance(30000);
    await expect(session).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it("does not hold the queue for a throttled $batch item either", async () => {
    vi.useFakeTimers();
    setCurrentSession({ kind: "grommunio" } as any);
    let batches = 0;
    handler = url => url.endsWith("$batch")
      ? { responses: [batches++ ? { id: "1", status: 200 } : { id: "1", status: 429, headers: { "Retry-After": "5" } }] }
      : { ok: true };
    const result = batch([{ id: "1", method: "GET", url: "/me/messages?$filter=x" }]);
    await advance(100);
    await expect(get("/me/calendars")).resolves.toEqual({ ok: true });
    await advance(5000);
    expect((await result)[0].status).toBe(200);
  });

  it("still holds everything back for a mailbox throttle of Exchange", async () => {
    vi.useFakeTimers();
    setCurrentSession({ kind: "microsoft" } as any);
    let first = true;
    handler = url => url.includes("/me/a") && first ? (first = false, busy("3")) : { ok: true };
    const a = get("/me/a");
    await advance(100);
    const b = get("/me/b");
    await advance(2000);
    expect(calls).toHaveLength(1);
    await advance(1000);
    await expect(a).resolves.toEqual({ ok: true });
    await expect(b).resolves.toEqual({ ok: true });
  });
});

describe("putChunk", () => {
  const url = "https://mail.example.com/v1.0/upload/abc";
  const data = new Blob([new Uint8Array(10)]);

  it("sends a refused piece again after Retry-After", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "5" } }))
      .mockResolvedValueOnce(new Response("", { status: 201, headers: { Location: "x/attachments/A1" } }));
    vi.stubGlobal("fetch", fetchMock);
    const sent = putChunk(url, data, 20, 30);
    await vi.advanceTimersByTimeAsync(4900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect((await sent).status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [target, init] of fetchMock.mock.calls) {
      expect(target).toBe(url);
      expect(init.method).toBe("PUT");
      expect(init.headers["Content-Range"]).toBe("bytes 20-29/30");
      expect(init.headers.Authorization).toBeUndefined();
    }
  });

  it("gives up after three more attempts", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response("", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const sent = putChunk(url, data, 0, 10).catch((err: Error) => err);
    await vi.advanceTimersByTimeAsync(10000);
    expect(String(await sent)).toContain("status 503");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not repeat a piece the server turned down", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 416 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(putChunk(url, data, 0, 10)).rejects.toThrow("status 416");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("getFileContent", () => {
  const tooLarge = () => new Response(JSON.stringify({ error: { code: "ErrorInvalidRequest", message: "E-6163" } }), {
    status: 400, headers: { "Content-Type": "application/json" },
  });

  it("reads $value when contentBytes are refused", async () => {
    handler = url => {
      if (url.endsWith("/$value")) return new Response("hello", { status: 200, headers: { "Content-Type": "text/plain" } });
      if (url.includes("$select=")) return { id: "A1", name: "a.txt", contentType: "text/plain", size: 5 };
      return tooLarge();
    };
    const file = await getFileContent<any>("/me/messages/1/attachments/A1", ["id", "name", "contentType", "size"]);
    expect(file).toEqual({ id: "A1", name: "a.txt", contentType: "text/plain", size: 5, contentBytes: btoa("hello") });
    expect(calls.some(url => url.endsWith("/me/messages/1/attachments/A1/$value"))).toBe(true);
  });

  it("takes contentBytes when the server sends them", async () => {
    handler = () => ({ id: "A1", contentBytes: "aGk=" });
    await expect(getFileContent<any>("/me/messages/1/attachments/A2", ["id"])).resolves.toEqual({ id: "A1", contentBytes: "aGk=" });
    expect(calls).toHaveLength(1);
  });

  it("reports the first refusal when $value fails too", async () => {
    handler = url => url.endsWith("/$value") ? new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } }) : tooLarge();
    const err = await getFileContent<any>("/me/messages/1/attachments/A3", ["id"]).catch((e: any) => e);
    expect(err.status).toBe(400);
    expect(err.message).toBe("E-6163");
  });
});
