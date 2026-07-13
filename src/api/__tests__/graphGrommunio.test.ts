import { afterEach, describe, expect, it, vi } from "vitest";
import { putChunk } from "../graph";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
