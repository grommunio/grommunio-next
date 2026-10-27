import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../graph";
import { deleteContactsBulk, getContactsOfFolders, postContactsBulk, runLimited } from "../contacts";

vi.mock("../graph", async () => {
  const actual = await vi.importActual<typeof import("../graph")>("../graph");
  return { ...actual, batch: vi.fn(), getAll: vi.fn() };
});

const batch = vi.mocked(graph.batch);
const getAll = vi.mocked(graph.getAll);

describe("contact bulk requests", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports deleted and failed contacts separately", async () => {
    batch.mockResolvedValueOnce([{ id: "0", status: 204 }, { id: "1", status: 404 }, { id: "2", status: 429, body: { error: { message: "busy" } } }]);
    expect(await deleteContactsBulk(["a", "b", "c"])).toEqual({ ok: ["a", "b"], failed: 1, error: "busy" });
    expect(batch.mock.calls[0][0][0]).toMatchObject({ method: "DELETE", url: "/me/contacts/a" });
  });

  it("keeps going when one batch call fails", async () => {
    const ids = Array.from({ length: 25 }, (_, i) => "c" + i);
    batch.mockRejectedValueOnce(new Error("offline"));
    batch.mockImplementationOnce(async requests => requests.map(r => ({ id: r.id, status: 204 })));
    const result = await deleteContactsBulk(ids);
    expect(result.ok).toEqual(ids.slice(20));
    expect(result.failed).toBe(20);
    expect(result.error).toBe("offline");
  });

  it("posts contacts in batches into the folder and reports progress", async () => {
    batch.mockImplementation(async requests => requests.map(r => r.body && (r.body as any).displayName === "bad"
      ? { id: r.id, status: 400, body: { error: { message: "invalid" } } }
      : { id: r.id, status: 201, body: { ...(r.body as object), id: "new" } }));
    const contacts = Array.from({ length: 22 }, (_, i) => ({ displayName: i === 3 ? "bad" : "c" + i }));
    const progress: number[] = [];
    const result = await postContactsBulk(contacts, "f1", done => progress.push(done));
    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch.mock.calls[0][0][0]).toMatchObject({ method: "POST", url: "/me/contactFolders/f1/contacts" });
    expect(result.ok).toHaveLength(21);
    expect(result.failed).toBe(1);
    expect(progress).toEqual([20, 22]);
  });

  it("loads the folders with bounded concurrency and without duplicates", async () => {
    let active = 0, peak = 0;
    getAll.mockImplementation(async path => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return [{ id: "same" }, { id: path, displayName: path }] as any;
    });
    const contacts = await getContactsOfFolders(Array.from({ length: 9 }, (_, i) => "f" + i));
    expect(peak).toBeLessThanOrEqual(4);
    expect(contacts).toHaveLength(11);
  });

  it("runs nothing for an empty list", async () => {
    expect(await runLimited([], 4, async x => x)).toEqual([]);
  });
});
