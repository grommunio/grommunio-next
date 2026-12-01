import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@microsoft/microsoft-graph-client";

type Handler = (url: string, init: RequestInit) => unknown;
let handler: Handler = () => ({});
const calls: { url: string; init: RequestInit }[] = [];

const testClient = Client.initWithMiddleware({
  baseUrl: "https://graph.example.com/",
  middleware: {
    execute: async (context: any) => {
      const url = typeof context.request === "string" ? context.request : context.request.url;
      calls.push({ url, init: context.options });
      const result = await handler(url, context.options);
      context.response = result instanceof Response ? result : new Response(JSON.stringify(result), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    },
  } as any,
});

vi.mock("../utils", () => ({ get graphClient() { return testClient; }, graphBaseOrigin: () => "https://graph.example.com" }));

const { request, get, post, patch, getAll, batch, retryDelay, schedule, setTruncationListener, isAborted, isNetworkError, NO_CONNECTION } = await import("../graph");

const fullUrl = (req: unknown) => (req as { buildFullUrl(): string }).buildFullUrl();

afterEach(() => {
  calls.length = 0;
  vi.useRealTimers();
});

describe("request", () => {
  it("encodes $filter, $orderby and $select values once", () => {
    const url = fullUrl(request("/me/contacts", {
      filter: "startswith(displayName,'AT&T') or emailAddresses/any(a:a/address eq 'john+news@x.com#1')",
      orderby: "displayName desc",
      select: ["id", "displayName"],
    }));
    const query = new URL(url).searchParams;
    expect(query.get("$filter")).toBe("startswith(displayName,'AT&T') or emailAddresses/any(a:a/address eq 'john+news@x.com#1')");
    expect(query.get("$orderby")).toBe("displayName desc");
    expect(query.get("$select")).toBe("id,displayName");
    expect(url).not.toContain("#");
  });

  it("does not double encode $search", () => {
    const query = new URL(fullUrl(request("/me/messages", { search: "\"100% & more\"" }))).searchParams;
    expect(query.get("$search")).toBe("\"100% & more\"");
  });

  it("keeps nested $expand options intact", () => {
    const query = new URL(fullUrl(request("/me/mailFolders", { expand: "childFolders($select=id,displayName)" }))).searchParams;
    expect(query.get("$expand")).toBe("childFolders($select=id,displayName)");
  });
});

const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

// In small steps, the SDK reads response bodies outside the fake clock
const advance = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) await vi.advanceTimersByTimeAsync(100);
};

const throttled = (retryAfter?: string) => new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "Slow down" } }), {
  status: 429, headers: { "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
});

describe("schedule", () => {
  it("runs at most four tasks at once, in order", async () => {
    const gates = Array.from({ length: 6 }, deferred);
    const started: number[] = [];
    const all = gates.map((gate, i) => schedule(() => { started.push(i); return gate.promise; }));
    expect(started).toEqual([0, 1, 2, 3]);
    gates[1].resolve(null);
    await all[1];
    expect(started).toEqual([0, 1, 2, 3, 4]);
    gates.forEach(gate => gate.resolve(null));
    await Promise.all(all);
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("lets writes pass queued reads and keeps background work to two slots", async () => {
    const gates = Array.from({ length: 4 }, deferred);
    const started: string[] = [];
    const task = (name: string, gate?: { promise: Promise<unknown> }) => () => { started.push(name); return gate ? gate.promise : Promise.resolve(null); };
    const running = [
      schedule(task("bg1", gates[0]), "background"),
      schedule(task("bg2", gates[1]), "background"),
      schedule(task("bg3", gates[2]), "background"),
      schedule(task("read1", gates[3])),
    ];
    expect(started).toEqual(["bg1", "bg2", "read1"]);
    const rest = [schedule(task("read2")), schedule(task("read3")), schedule(task("write"), "write")];
    expect(started).toEqual(["bg1", "bg2", "read1", "read2"]);
    await rest[0];
    await Promise.all(rest);
    expect(started.slice(4)).toEqual(["write", "read3"]);
    gates.forEach(gate => gate.resolve(null));
    await Promise.all(running);
    expect(started).toContain("bg3");
  });

  it("frees the slot when a task throws", async () => {
    await expect(schedule(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(schedule(() => Promise.resolve(1))).resolves.toBe(1);
  });
});

describe("get", () => {
  it("shares identical requests that overlap", async () => {
    const gate = deferred();
    handler = () => gate.promise;
    const first = get<{ value: number[] }>("/me/mailFolders", { top: 10 });
    const second = get<{ value: number[] }>("/me/mailFolders", { top: 10 });
    const other = get("/me/mailFolders", { top: 20 });
    gate.resolve({ value: [1] });
    const [a, b] = await Promise.all([first, second, other]);
    expect(calls).toHaveLength(2);
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
    await get("/me/mailFolders", { top: 10 });
    expect(calls).toHaveLength(3);
  });

  it("does not join a request that was sent before a change", async () => {
    const gate = deferred();
    handler = (_url, init) => init.method === "GET" ? gate.promise : {};
    const before = get("/me/messages/1");
    const change = patch("/me/messages/1", { isRead: true });
    const after = get("/me/messages/1");
    gate.resolve({ id: "1" });
    await Promise.all([before, change, after]);
    expect(calls.filter(c => c.init.method === "GET")).toHaveLength(2);
  });

  it("does not join a request that was sent while a change was on its way", async () => {
    const stale = deferred();
    const change = deferred();
    let reads = 0;
    handler = (_url, init) => init.method !== "GET" ? change.promise : ++reads === 1 ? stale.promise : { id: "1", isRead: true };
    const written = patch("/me/messages/1", { isRead: true });
    const during = get("/me/messages/1");
    change.resolve({});
    await written;
    const after = get<{ isRead: boolean }>("/me/messages/1");
    await expect(after).resolves.toEqual({ id: "1", isRead: true });
    stale.resolve({ id: "1", isRead: false });
    await expect(during).resolves.toEqual({ id: "1", isRead: false });
    expect(reads).toBe(2);
  });

  it("waits for Retry-After once and holds back other requests meanwhile", async () => {
    vi.useFakeTimers();
    handler = url => url.includes("/me/a") && calls.length === 1 ? throttled("3") : { ok: true };
    const first = get("/me/a");
    await vi.advanceTimersByTimeAsync(0);
    const second = get("/me/b");
    await vi.advanceTimersByTimeAsync(2900);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it("gives up after two retries", async () => {
    vi.useFakeTimers();
    handler = () => throttled();
    const result = get<any>("/me/c").catch((err: any) => err);
    await advance(4000);
    const err = await result;
    expect(err.status).toBe(429);
    expect(err.code).toBe("TooManyRequests");
    expect(calls).toHaveLength(3);
  });
});

describe("writes", () => {
  it("retries an idempotent PATCH after 503 but not a POST", async () => {
    vi.useFakeTimers();
    handler = () => new Response("{}", { status: 503, headers: { "Content-Type": "application/json" } });
    const posted = post<any>("/me/sendMail", {}).catch((err: any) => err);
    await advance(100);
    expect((await posted).status).toBe(503);
    expect(calls).toHaveLength(1);
    const patched = patch<any>("/me/messages/1", {}).catch((err: any) => err);
    await advance(4000);
    expect((await patched).status).toBe(503);
    expect(calls).toHaveLength(4);
  });
});

describe("getAll", () => {
  it("sends the request headers on every page", async () => {
    handler = url => url.includes("page2")
      ? { value: [{ id: 2 }] }
      : { value: [{ id: 1 }], "@odata.nextLink": "https://graph.example.com/v1.0/me/events?page2" };
    const items = await getAll("/me/events", { headers: { Prefer: "outlook.timezone=\"Europe/Vienna\"" } });
    expect(items).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls).toHaveLength(2);
    calls.forEach(c => expect(new Headers(c.init.headers).get("Prefer")).toBe("outlook.timezone=\"Europe/Vienna\""));
  });
});

describe("getAll limit", () => {
  it("reports a result that was cut off", async () => {
    const listener = vi.fn();
    setTruncationListener(listener);
    handler = () => ({ value: [{ id: 1 }, { id: 2 }], "@odata.nextLink": "https://graph.example.com/v1.0/me/contacts?next" });
    expect(await getAll("/me/contacts", undefined, 3)).toHaveLength(3);
    expect(listener).toHaveBeenCalledWith("/me/contacts", 3);
    listener.mockClear();
    handler = () => ({ value: [{ id: 1 }] });
    await getAll("/me/contacts", undefined, 3);
    expect(listener).not.toHaveBeenCalled();
    setTruncationListener(undefined);
  });
});

describe("cancelling and network failures", () => {
  it("passes the signal to fetch and does not share the request", async () => {
    handler = () => ({ ok: true });
    const controller = new AbortController();
    await Promise.all([get("/me/x", { signal: controller.signal }), get("/me/x")]);
    expect(calls).toHaveLength(2);
    expect(calls[0].init.signal).toBe(controller.signal);
  });

  it("does not send a request that was cancelled while queued", async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await get("/me/y", { signal: controller.signal }).catch(e => e);
    expect(isAborted(err)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("maps an aborted fetch", async () => {
    handler = () => { throw new DOMException("The user aborted a request.", "AbortError"); };
    expect(isAborted(await get("/me/z").catch(e => e))).toBe(true);
  });

  it("maps a failed fetch to a translatable message", async () => {
    handler = () => { throw new TypeError("Failed to fetch"); };
    const err = await get<any>("/me/offline").catch(e => e);
    expect(isNetworkError(err)).toBe(true);
    expect(err.status).toBe(0);
    expect(err.message).toBe(NO_CONNECTION);
  });

  it("skips background requests while offline", async () => {
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const err = await get("/me/poll", { background: true }).catch(e => e);
    onLine.mockRestore();
    expect(isNetworkError(err)).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("batch", () => {
  it("retries throttled sub-requests once after Retry-After", async () => {
    vi.useFakeTimers();
    let round = 0;
    handler = (_url, init) => {
      const { requests } = JSON.parse(String(init.body));
      round++;
      return {
        responses: requests.map((r: any) => round === 1 && r.id === "b"
          ? { id: r.id, status: 429, headers: { "Retry-After": "2" } }
          : { id: r.id, status: 200, body: { ok: r.id } }),
      };
    };
    const promise = batch([
      { id: "a", method: "GET", url: "/me/a" },
      { id: "b", method: "GET", url: "/me/b", dependsOn: ["a"] },
    ]);
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;
    expect(result.map(r => r.status)).toEqual([200, 200]);
    expect(calls).toHaveLength(2);
    const retried = JSON.parse(String(calls[1].init.body)).requests;
    expect(retried).toHaveLength(1);
    expect(retried[0].id).toBe("b");
    expect(retried[0].dependsOn).toBeUndefined();
  });

  it("sends no more parts per call than the mailbox runs at once", async () => {
    handler = (_url, init) => ({
      responses: JSON.parse(String(init.body)).requests.map((r: any) => ({ id: r.id, status: 200 })),
    });
    const result = await batch(Array.from({ length: 6 }, (_v, i) => ({ id: String(i), method: "GET" as const, url: `/me/${i}` })));
    expect(result.map(r => r.id)).toEqual(["0", "1", "2", "3", "4", "5"]);
    expect(calls.map(c => JSON.parse(String(c.init.body)).requests.length)).toEqual([4, 2]);
  });

  it("reports a still throttled item after one retry", async () => {
    vi.useFakeTimers();
    handler = (_url, init) => ({
      responses: JSON.parse(String(init.body)).requests.map((r: any) => ({ id: r.id, status: 503 })),
    });
    const promise = batch([{ id: "x", method: "GET", url: "/me/x" }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await promise)[0].status).toBe(503);
    expect(calls).toHaveLength(2);
  });
});

describe("retryDelay", () => {
  it("uses the largest Retry-After, case-insensitive, capped", () => {
    expect(retryDelay([{ id: "a", status: 429, headers: { "retry-after": "3" } }, { id: "b", status: 429, headers: { "Retry-After": "5" } }])).toBe(5);
    expect(retryDelay([{ id: "a", status: 503 }])).toBe(1);
    expect(retryDelay([{ id: "a", status: 429, headers: { "Retry-After": "120" } }])).toBe(10);
    expect(retryDelay([{ id: "a", status: 429, headers: { "Retry-After": "0" } }])).toBe(0);
  });
});
