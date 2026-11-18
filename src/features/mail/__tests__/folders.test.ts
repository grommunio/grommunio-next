import { beforeEach, describe, expect, it, vi } from "vitest";
import { getChildFolders, getFoldersById, getMailFolders, hideEmptySystemFolders } from "../../../api/folders";
import * as graph from "../../../api/graph";
import type { ExtendedMailFolder } from "../../../types/messages";

vi.mock("../../../api/graph", () => ({
  ApiError: class extends Error {},
  batch: vi.fn(),
  getAll: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

const api = vi.mocked(graph);

const folder = (id: string, extra: Partial<ExtendedMailFolder> = {}): ExtendedMailFolder =>
  ({ id, displayName: id, wellKnownName: "custom", totalItemCount: 0, ...extra });

const children = (n: number, prefix = "c") => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, displayName: `${prefix}${i}` }));

beforeEach(() => {
  vi.resetAllMocks();
  api.batch.mockImplementation(async requests => requests.map(r => {
    const name = r.url.match(/mailFolders\/([^?]+)/)![1];
    const ids: Record<string, string> = { inbox: "inbox-id", outbox: "outbox-id", syncissues: "sync-id", conflicts: "conflicts-id" };
    return ids[name] ? { id: r.id, status: 200, body: { id: ids[name] } } : { id: r.id, status: 404 };
  }));
});

describe("hideEmptySystemFolders", () => {
  const system = new Set(["sync", "conflicts"]);

  it("hides the outbox and sync issue folders while they are empty", () => {
    const tree = [
      folder("inbox", { wellKnownName: "inbox" }),
      folder("outbox", { wellKnownName: "outbox" }),
      folder("sync", { childFolderCount: 1, childFolders: [folder("conflicts")] }),
      folder("empty-custom"),
    ];
    expect(hideEmptySystemFolders(tree, system).map(f => f.id)).toEqual(["inbox", "empty-custom"]);
  });

  it("shows them once they or a subfolder hold items", () => {
    const tree = [
      folder("outbox", { wellKnownName: "outbox", totalItemCount: 1 }),
      folder("sync", { childFolderCount: 2, childFolders: [folder("conflicts"), folder("local", { totalItemCount: 3 })] }),
    ];
    const result = hideEmptySystemFolders(tree, new Set(["sync", "conflicts", "local"]));
    expect(result.map(f => f.id)).toEqual(["outbox", "sync"]);
    expect(result[1]).toMatchObject({ childFolderCount: 1, childFolders: [{ id: "local" }] });
  });
});

describe("folder listing", () => {
  it("fetches expanded subfolder lists that Graph cut off", async () => {
    api.getAll.mockImplementation(async path => {
      if (path === "/me/mailFolders") {
        return [
          { id: "inbox-id", childFolderCount: 15, childFolders: children(10), "childFolders@odata.nextLink": "next" },
          { id: "small", childFolderCount: 2, childFolders: children(2, "s") },
          { id: "outbox-id", totalItemCount: 0 },
          { id: "sync-id", totalItemCount: 0, childFolderCount: 1, childFolders: [{ id: "conflicts-id", totalItemCount: 0 }] },
        ] as any;
      }
      return children(15) as any;
    });
    const { value } = await getMailFolders();
    expect(api.getAll.mock.calls.map(c => c[0])).toEqual(["/me/mailFolders", "/me/mailFolders/inbox-id/childFolders"]);
    expect(value.map(f => f.id)).toEqual(["inbox-id", "small"]);
    expect(value[0]).toMatchObject({ wellKnownName: "inbox" });
    expect(value[0].childFolders).toHaveLength(15);
    expect(value[0]).not.toHaveProperty("childFolders@odata.nextLink");
  });

  it("completes cut off lists below a parent too", async () => {
    api.getAll.mockImplementation(async path => path === "/me/mailFolders/p/childFolders" ?
      [{ id: "a", childFolderCount: 12, childFolders: children(10) }] as any : children(12) as any);
    const result = await getChildFolders("p");
    expect(result[0].childFolders).toHaveLength(12);
  });

  it("hides Scheduled while it is empty and names well-known folders below a parent", async () => {
    api.batch.mockImplementation(async requests => requests.map(r => {
      const name = r.url.match(/mailFolders\/([^?]+)/)![1];
      const ids: Record<string, string> = { inbox: "inbox-id", scheduled: "sched-id", conversationhistory: "history-id" };
      return ids[name] ? { id: r.id, status: 200, body: { id: ids[name] } } : { id: r.id, status: 404 };
    }));
    api.getAll.mockResolvedValueOnce([{ id: "inbox-id" }, { id: "sched-id", totalItemCount: 0 }] as any);
    const { value } = await getMailFolders();
    expect(value.map(f => f.id)).toEqual(["inbox-id"]);
    api.getAll.mockResolvedValueOnce([{ id: "history-id" }, { id: "sched-id", totalItemCount: 2 }] as any);
    expect((await getChildFolders("p")).map(f => f.wellKnownName)).toEqual(["conversationhistory", "scheduled"]);
  });

  it("resolves single folders and marks missing ones", async () => {
    api.batch.mockResolvedValue([
      { id: "0", status: 200, body: { id: "a", displayName: "A" } },
      { id: "1", status: 404 },
      { id: "2", status: 503 },
    ]);
    expect(await getFoldersById(["a", "b", "c"])).toEqual({ a: { id: "a", displayName: "A", wellKnownName: "custom", childFolders: undefined }, b: null });
  });
});
