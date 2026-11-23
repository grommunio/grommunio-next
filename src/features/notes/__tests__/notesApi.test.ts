import { beforeEach, describe, expect, it, vi } from "vitest";
import { getNotes, NOTE_CLASS, NOTE_COLOR, noteColorValue, patchNoteCategories, patchNoteColor, postNote, resetNoteClassSupport, resetNoteColorSupport, resetNotesFolderCache } from "../../../api/notes";
import * as graph from "../../../api/graph";

vi.mock("../../../api/graph", async () => {
  const actual = await vi.importActual<typeof import("../../../api/graph")>("../../../api/graph");
  return { ...actual, get: vi.fn(async () => ({ id: "folder" })), post: vi.fn(), patch: vi.fn(), getAll: vi.fn() };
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

  it("stores the color with a new note when one is given", async () => {
    mocked.post.mockResolvedValue({ id: "n" });
    await postNote({ subject: "Hi" }, 1);
    expect(mocked.post).toHaveBeenCalledWith("/me/mailFolders/folder/messages", {
      subject: "Hi",
      singleValueExtendedProperties: [{ id: "String 0x001A", value: NOTE_CLASS }, { id: NOTE_COLOR, value: "1" }],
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

describe("note colors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetNotesFolderCache();
    resetNoteColorSupport();
  });

  it("keeps the color where Outlook does, in PSETID_Note", () => {
    expect(NOTE_COLOR).toBe("Integer {0006200E-0000-0000-C000-000000000046} Id 0x8B00");
  });

  it("reads the color property whatever its casing", () => {
    expect(noteColorValue({ singleValueExtendedProperties: [{ id: NOTE_COLOR.toLowerCase(), value: "2" }] })).toBe(2);
    expect(noteColorValue({ singleValueExtendedProperties: [{ id: "String 0x001A", value: "IPM.StickyNote" }] })).toBeUndefined();
    expect(noteColorValue({})).toBeUndefined();
  });

  it("loads the notes with their color", async () => {
    mocked.getAll.mockResolvedValue([{ id: "n" }]);
    await getNotes();
    expect(mocked.getAll).toHaveBeenCalledWith("/me/mailFolders/folder/messages", expect.objectContaining({ expand: `singleValueExtendedProperties($filter=id eq '${NOTE_COLOR}')` }));
  });

  it("loads the notes without colors where extended properties are refused and remembers it", async () => {
    mocked.getAll.mockRejectedValueOnce(new graph.ApiError("Bad expand", 400, "BadRequest")).mockResolvedValue([{ id: "n" }]);
    expect(await getNotes()).toEqual([{ id: "n" }]);
    await getNotes();
    expect(mocked.getAll).toHaveBeenCalledTimes(3);
    expect(mocked.getAll.mock.calls[2][1]).not.toHaveProperty("expand");
  });

  it("writes the color as an extended property", async () => {
    mocked.patch.mockResolvedValue({});
    await patchNoteColor("n", 3);
    expect(mocked.patch).toHaveBeenCalledWith("/me/mailFolders/folder/messages/n", { singleValueExtendedProperties: [{ id: NOTE_COLOR, value: "3" }] });
  });
});

describe("note categories", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetNotesFolderCache();
  });

  it("patches only the categories", async () => {
    mocked.patch.mockResolvedValue({});
    await patchNoteCategories("n1", ["Work"]);
    expect(mocked.patch).toHaveBeenCalledWith("/me/mailFolders/folder/messages/n1", { categories: ["Work"] });
  });
});
