import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../graph";
import { copyContact, deleteContactsBulk, getContactsOfFolders, getMessagesWith, getUpcomingEventsWith, moveContact, patchContactsBulk, postContactsBulk, runLimited } from "../contacts";

vi.mock("../graph", async () => {
  const actual = await vi.importActual<typeof import("../graph")>("../graph");
  return { ...actual, batch: vi.fn(), getAll: vi.fn(), get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn(), getBlob: vi.fn() };
});

const batch = vi.mocked(graph.batch);
const getAll = vi.mocked(graph.getAll);
const get = vi.mocked(graph.get);
const post = vi.mocked(graph.post);
const put = vi.mocked(graph.put);
const del = vi.mocked(graph.del);
const getBlob = vi.mocked(graph.getBlob);

describe("contact bulk requests", () => {
  beforeEach(() => vi.resetAllMocks());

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
    expect(result.indexes).toEqual([0, 1, 2, ...Array.from({ length: 18 }, (_, i) => i + 4)]);
  });

  it("patches contacts without sending the id in the body", async () => {
    batch.mockResolvedValueOnce([{ id: "0", status: 200 }, { id: "1", status: 412, body: { error: { message: "changed" } } }]);
    const patches = [{ id: "a", categories: ["Team"] }, { id: "b", categories: [] }];
    expect(await patchContactsBulk(patches)).toEqual({ ok: [patches[0]], failed: 1, error: "changed" });
    expect(batch.mock.calls[0][0][0]).toEqual({ id: "0", method: "PATCH", url: "/me/contacts/a", body: { categories: ["Team"] } });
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

  it("copies a contact without its read-only properties and with its photo", async () => {
    const photo = new Blob(["x"], { type: "image/png" });
    get.mockResolvedValueOnce({
      "@odata.etag": "W/1", "emailAddresses@odata.type": "#Collection", id: "a", parentFolderId: "old", changeKey: "ck",
      createdDateTime: "2024-01-01T00:00:00Z", lastModifiedDateTime: "2024-01-02T00:00:00Z", displayName: "Ada", singleValueExtendedProperties: [{ id: "p", value: "true" }],
    });
    post.mockResolvedValueOnce({ id: "b", displayName: "Ada" });
    getBlob.mockResolvedValueOnce(photo);
    const copy = await copyContact("a", "f1");
    expect(post).toHaveBeenCalledWith("/me/contactFolders/f1/contacts", { displayName: "Ada", singleValueExtendedProperties: [{ id: "p", value: "true" }] });
    expect(put.mock.calls[0].slice(0, 2)).toEqual(["/me/contacts/b/photo/$value", photo]);
    expect(copy).toEqual({ id: "b", displayName: "Ada", singleValueExtendedProperties: [{ id: "p", value: "true" }] });
    expect(del).not.toHaveBeenCalled();
  });

  it("deletes the original only after the copy exists", async () => {
    get.mockResolvedValue({ id: "a", displayName: "Ada" });
    post.mockRejectedValueOnce(new Error("quota"));
    await expect(moveContact("a", "f1")).rejects.toThrow("quota");
    expect(del).not.toHaveBeenCalled();

    post.mockResolvedValueOnce({ id: "b" });
    getBlob.mockResolvedValueOnce(null as any);
    expect((await moveContact("a")).id).toBe("b");
    expect(post).toHaveBeenLastCalledWith("/me/contacts", { displayName: "Ada" });
    expect(del).toHaveBeenCalledWith("/me/contacts/a");
    expect(post.mock.invocationCallOrder[1]).toBeLessThan(del.mock.invocationCallOrder[0]);
  });

  it("lists the newest messages with somebody, drafts left out", async () => {
    get.mockResolvedValueOnce({ value: [
      { id: "old", receivedDateTime: "2024-01-01T00:00:00Z" },
      { id: "draft", receivedDateTime: "2024-03-01T00:00:00Z", isDraft: true },
      { id: "new", receivedDateTime: "2024-02-01T00:00:00Z" },
    ] });
    expect((await getMessagesWith("ada@example.org", 1)).map(m => m.id)).toEqual(["new"]);
    expect(get.mock.calls[0][1]).toMatchObject({ search: "\"participants:ada@example.org\"" });
  });

  it("keeps the upcoming events somebody organizes or attends", async () => {
    const attendee = (address: string) => ({ emailAddress: { address } });
    getAll.mockResolvedValueOnce([
      { id: "organizer", organizer: attendee("ADA@example.org") },
      { id: "attendee", attendees: [attendee("bob@example.org"), attendee("ada@example.org")] },
      { id: "cancelled", isCancelled: true, attendees: [attendee("ada@example.org")] },
      { id: "other", attendees: [attendee("bob@example.org")] },
    ] as any);
    expect((await getUpcomingEventsWith("ada@example.org")).map(e => e.id)).toEqual(["organizer", "attendee"]);
    expect(getAll.mock.calls[0][0]).toMatch(/^\/me\/calendarView\?startDateTime=.+&endDateTime=.+/);
  });
});
