import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOTE_CLASS, postNote, resetNoteClassSupport, resetNotesFolderCache } from "../../../api/notes";
import * as graph from "../../../api/graph";

vi.mock("../../../api/graph", async () => {
  const actual = await vi.importActual<typeof import("../../../api/graph")>("../../../api/graph");
  return { ...actual, get: vi.fn(async () => ({ id: "folder" })), post: vi.fn() };
});
const mocked = vi.mocked(graph);

describe("postNote", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetNotesFolderCache();
    resetNoteClassSupport();
  });

  it("creates notes with the sticky note class", async () => {
    mocked.post.mockResolvedValue({ id: "n" });
    await postNote({ subject: "Hi" });
    expect(mocked.post).toHaveBeenCalledWith("/me/mailFolders/folder/messages", {
      subject: "Hi",
      singleValueExtendedProperties: [{ id: "String 0x001A", value: NOTE_CLASS }],
    });
  });

  it("falls back to a plain message where the class is refused and remembers it", async () => {
    mocked.post.mockRejectedValueOnce(new graph.ApiError("Invalid property", 400, "ErrorInvalidProperty")).mockResolvedValue({ id: "n" });
    expect(await postNote({ subject: "Hi" })).toEqual({ id: "n" });
    expect(mocked.post).toHaveBeenLastCalledWith("/me/mailFolders/folder/messages", { subject: "Hi" });
    await postNote({ subject: "Again" });
    expect(mocked.post).toHaveBeenCalledTimes(3);
    expect(mocked.post).toHaveBeenLastCalledWith("/me/mailFolders/folder/messages", { subject: "Again" });
  });

  it("does not retry on unrelated errors", async () => {
    mocked.post.mockRejectedValue(new graph.ApiError("Busy", 503, "ServiceUnavailable"));
    await expect(postNote({ subject: "Hi" })).rejects.toThrow("Busy");
    expect(mocked.post).toHaveBeenCalledTimes(1);
  });
});
