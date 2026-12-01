import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import reducer, { createNote, deleteNote, trashNote, isEmptyNote, loadNotes, noteColor, notePreview, noteSubject, noteText, setNoteCategories, setNoteColor, setNoteSort, sortNotes, updateNote } from "../notesSlice";
import * as api from "../../../api/notes";
import { ApiError } from "../../../api/graph";
import { setCurrentSession } from "../../../auth/session";
import type { SessionProvider } from "../../../auth/types";
import { hasUndoHandler } from "../../alerts/alertsSlice";

vi.mock("../../../api/notes", async () => {
  const actual = await vi.importActual<typeof import("../../../api/notes")>("../../../api/notes");
  return { isNonDraftUpdateError: actual.isNonDraftUpdateError, noteColorValue: actual.noteColorValue, NOTE_COLOR: actual.NOTE_COLOR, patchNote: vi.fn(), patchNoteColor: vi.fn(), patchNoteCategories: vi.fn(), postNote: vi.fn(), deleteNote: vi.fn(), trashNote: vi.fn(), restoreNote: vi.fn(), getNotes: vi.fn() };
});
const mocked = vi.mocked(api);

describe("noteSubject", () => {
  it("uses the first non-empty text line and truncates", () => {
    expect(noteSubject("<p></p><p>  Shopping </p><p>milk</p>")).toBe("Shopping");
    expect(noteSubject("<p>" + "x".repeat(100) + "</p>")).toHaveLength(80);
    expect(noteSubject("<p><br></p>")).toBe("");
  });
});

describe("notePreview", () => {
  it("does not repeat the title in the preview", () => {
    expect(notePreview({ subject: "Milch kaufen", bodyPreview: "Milch kaufen" })).toEqual({ title: "Milch kaufen", preview: "" });
    expect(notePreview({ subject: "Shopping", bodyPreview: "Shopping\r\nmilk\r\neggs" })).toEqual({ title: "Shopping", preview: "milk eggs" });
    expect(notePreview({ subject: "x".repeat(79) + "…", bodyPreview: "x".repeat(90) + " more" })).toEqual({ title: "x".repeat(79) + "…", preview: "…" + "x".repeat(11) + " more" });
  });

  it("keeps a preview that does not start with the title", () => {
    expect(notePreview({ subject: "Title", bodyPreview: "Other text" })).toEqual({ title: "Title", preview: "Other text" });
    expect(notePreview({ subject: "", bodyPreview: "Only text" })).toEqual({ title: "", preview: "Only text" });
  });

  it("has no title for empty notes, also for the ones saved as \"Note\"", () => {
    expect(notePreview({ subject: "", bodyPreview: "" })).toEqual({ title: "", preview: "" });
    expect(notePreview({ subject: "Note", bodyPreview: "" })).toEqual({ title: "", preview: "" });
    expect(notePreview({ subject: "Note", bodyPreview: "Note" })).toEqual({ title: "Note", preview: "" });
  });
});

describe("isEmptyNote", () => {
  it("only counts notes without any content as empty", () => {
    expect(isEmptyNote("<p></p>")).toBe(true);
    expect(isEmptyNote("<p><br></p><p>&nbsp;</p>")).toBe(true);
    expect(isEmptyNote("<p>x</p>")).toBe(false);
    expect(isEmptyNote("<p><img src=\"cid:1\"></p>")).toBe(false);
  });
});

describe("noteColor", () => {
  const stored = (value: string) => ({ id: "a", singleValueExtendedProperties: [{ id: "Integer {0006200e-0000-0000-c000-000000000046} Id 0x8b00", value }] });

  it("prefers the color saved with the note", () => {
    expect(noteColor(stored("1"), {})).toBe("green");
    expect(noteColor(stored("0"), { a: "pink" })).toBe("blue");
    expect(noteColor(stored("4"), {})).toBe("gray");
  });

  it("falls back to the browser's copy, then to yellow", () => {
    expect(noteColor({ id: "a" }, { a: "blue" })).toBe("blue");
    expect(noteColor({ id: "a" }, {})).toBe("yellow");
    expect(noteColor(stored("9"), {})).toBe("yellow");
  });

  it("keeps purple apart from pink, which is what gets stored for it", () => {
    expect(noteColor(stored("2"), { a: "purple" })).toBe("purple");
    expect(noteColor(stored("2"), {})).toBe("pink");
  });
});

describe("setNoteColor", () => {
  beforeEach(() => vi.clearAllMocks());

  const run = async (color: "green" | "purple") => {
    let state = { notes: reducer(reducer(undefined, { type: "init" }), loadNotes.fulfilled([{ id: "a" }], "r")) } as any;
    const dispatch = vi.fn((action: any) => { if (action?.type) state = { notes: reducer(state.notes, action) }; return action; });
    await setNoteColor({ id: "a", color })(dispatch as any, () => state, undefined);
    return state.notes;
  };

  it("saves the color with the note", async () => {
    mocked.patchNoteColor.mockResolvedValue();
    const state = await run("green");
    expect(mocked.patchNoteColor).toHaveBeenCalledWith("a", 1);
    expect(noteColor(state.notes[0], {})).toBe("green");
  });

  it("keeps the color in the browser when the server refuses it", async () => {
    mocked.patchNoteColor.mockRejectedValue(new ApiError("Invalid property", 400, "ErrorInvalidProperty"));
    const state = await run("purple");
    expect(state.colors.a).toBe("purple");
    expect(noteColor(state.notes[0], state.colors)).toBe("purple");
  });
});

describe("noteText", () => {
  it("returns the text of the whole note, far beyond the preview", () => {
    const html = "<p>Title</p><ul><li>one</li><li>two</li></ul><p>" + "x ".repeat(300) + "<b>needle</b></p>";
    const text = noteText(html);
    expect(text.startsWith("Title one two x x")).toBe(true);
    expect(text.endsWith("needle")).toBe(true);
    expect(noteText("")).toBe("");
  });
});

describe("sortNotes", () => {
  const notes = [
    { id: "a", subject: "beta", createdDateTime: "2026-01-01T00:00:00Z", lastModifiedDateTime: "2026-03-01T00:00:00Z" },
    { id: "b", subject: "Alpha", createdDateTime: "2026-02-01T00:00:00Z", lastModifiedDateTime: "2026-02-01T00:00:00Z" },
    { id: "c", subject: "gamma", createdDateTime: "2026-03-01T00:00:00Z", lastModifiedDateTime: "2026-01-01T00:00:00Z" },
  ];

  it("sorts by change, creation or title", () => {
    expect(sortNotes(notes, "modified").map(n => n.id)).toEqual(["a", "b", "c"]);
    expect(sortNotes(notes, "created").map(n => n.id)).toEqual(["c", "b", "a"]);
    expect(sortNotes(notes, "title").map(n => n.id)).toEqual(["b", "a", "c"]);
  });

  it("remembers the chosen order", () => {
    const state = reducer(undefined, setNoteSort("title"));
    expect(state.sort).toBe("title");
    expect(window.localStorage.getItem("notes.sort")).toBe("title");
  });
});

describe("setNoteCategories", () => {
  beforeEach(() => vi.clearAllMocks());

  const run = async (categories: string[]) => {
    let state = { notes: reducer(reducer(undefined, { type: "init" }), loadNotes.fulfilled([{ id: "a", categories: ["Old"] }], "r")) } as any;
    const dispatch = vi.fn((action: any) => { if (action?.type) state = { notes: reducer(state.notes, action) }; return action; });
    await setNoteCategories({ id: "a", categories })(dispatch as any, () => state, undefined);
    return state.notes;
  };

  it("saves the categories with the note", async () => {
    mocked.patchNoteCategories.mockResolvedValue();
    const state = await run(["Old", "Work"]);
    expect(mocked.patchNoteCategories).toHaveBeenCalledWith("a", ["Old", "Work"]);
    expect(state.notes[0].categories).toEqual(["Old", "Work"]);
  });

  it("puts them back when saving fails", async () => {
    mocked.patchNoteCategories.mockRejectedValue(new ApiError("Busy", 503, "ServiceUnavailable"));
    const state = await run([]);
    expect(state.notes[0].categories).toEqual(["Old"]);
  });
});

describe("notes reducer", () => {
  const initial = reducer(undefined, { type: "init" });

  it("loads, creates, updates and deletes notes", () => {
    let state = reducer(initial, loadNotes.fulfilled([{ id: "a", subject: "A", lastModifiedDateTime: "2024-01-02T00:00:00Z" }], "req"));
    state = reducer(state, createNote.fulfilled({ id: "b", subject: "B", lastModifiedDateTime: "2024-01-03T00:00:00Z" }, "req", { content: "" }));
    expect(state.notes.map(n => n.id)).toEqual(["b", "a"]);
    state = reducer(state, updateNote.fulfilled({ note: { id: "a", subject: "A2", lastModifiedDateTime: "2024-01-04T00:00:00Z" } }, "req", { id: "a", content: "" }));
    expect(state.notes.map(n => n.id)).toEqual(["a", "b"]);
    state = reducer(state, deleteNote.fulfilled("a", "req", "a"));
    expect(state.notes.map(n => n.id)).toEqual(["b"]);
  });

  it("keeps load errors without marking the notes loaded", () => {
    let state = reducer(initial, loadNotes.pending("req"));
    state = reducer(state, loadNotes.rejected(null, "req", undefined, "boom"));
    expect(state.loaded).toBe(false);
    expect(state.error).toBe("boom");
    state = reducer(state, loadNotes.pending("req"));
    expect(state.error).toBeUndefined();
  });
});

describe("updateNote", () => {
  beforeEach(() => vi.clearAllMocks());

  const run = async (notes: any[], arg: { id: string; content: string }) => {
    let state = { notes: reducer(reducer(undefined, { type: "init" }), loadNotes.fulfilled(notes, "r")) } as any;
    const dispatch = vi.fn((action: any) => { if (action?.type) state = { notes: reducer(state.notes, action) }; return action; });
    const result = await updateNote(arg)(dispatch as any, () => state, undefined);
    return { result, state: state.notes, dispatch };
  };

  it("patches draft notes", async () => {
    mocked.patchNote.mockResolvedValue({ id: "a", subject: "Hi" });
    const { state } = await run([{ id: "a", isDraft: true }], { id: "a", content: "<p>Hi</p>" });
    expect(mocked.postNote).not.toHaveBeenCalled();
    expect(state.notes.map((n: any) => n.id)).toEqual(["a"]);
  });

  it("replaces a non-draft note when the PATCH is refused", async () => {
    mocked.patchNote.mockRejectedValue(new ApiError("Update not allowed on a sent message", 400, "ErrorInvalidPropertyUpdateSentMessage"));
    mocked.postNote.mockResolvedValue({ id: "b", subject: "Hi", isDraft: true });
    mocked.deleteNote.mockResolvedValue();
    const { result, state } = await run([{ id: "a", categories: ["Work"] }], { id: "a", content: "<p>Hi</p>" });
    expect(mocked.postNote).toHaveBeenCalledWith(expect.objectContaining({ subject: "Hi", categories: ["Work"] }), 3);
    expect(mocked.deleteNote).toHaveBeenCalledWith("a");
    expect(result.payload).toEqual({ note: { id: "b", subject: "Hi", isDraft: true }, replacedId: "a" });
    expect(state.notes.map((n: any) => n.id)).toEqual(["b"]);
    expect(state.replaced).toEqual({ a: "b" });
  });

  it("saves empty notes without a made-up subject", async () => {
    mocked.patchNote.mockResolvedValue({ id: "a", subject: "" });
    await run([{ id: "a", isDraft: true }], { id: "a", content: "<p></p>" });
    expect(mocked.patchNote).toHaveBeenCalledWith(expect.objectContaining({ subject: "" }));
  });

  it("takes the color along when a note is replaced", async () => {
    mocked.postNote.mockResolvedValue({ id: "b" });
    mocked.deleteNote.mockResolvedValue();
    const props = [{ id: "Integer {0006200e-0000-0000-c000-000000000046} Id 0x8b00", value: "1" }];
    const { state } = await run([{ id: "a", isDraft: false, singleValueExtendedProperties: props }], { id: "a", content: "<p>x</p>" });
    expect(mocked.postNote).toHaveBeenCalledWith(expect.anything(), 1);
    expect(noteColor(state.notes[0], state.colors)).toBe("green");
  });

  it("replaces notes known to be non-drafts without trying to patch", async () => {
    mocked.postNote.mockResolvedValue({ id: "b" });
    mocked.deleteNote.mockResolvedValue();
    await run([{ id: "a", isDraft: false }], { id: "a", content: "<p>x</p>" });
    expect(mocked.patchNote).not.toHaveBeenCalled();
    expect(mocked.postNote).toHaveBeenCalled();
  });

  describe("on a grommunio server", () => {
    beforeEach(() => setCurrentSession({ kind: "grommunio" } as SessionProvider));
    afterEach(() => setCurrentSession(undefined));

    it("patches a note that is no draft, the server takes that", async () => {
      mocked.patchNote.mockResolvedValue({ id: "a", subject: "x", isDraft: false });
      const { result, state } = await run([{ id: "a", isDraft: false }], { id: "a", content: "<p>x</p>" });
      expect(mocked.patchNote).toHaveBeenCalledWith(expect.objectContaining({ id: "a", subject: "x" }));
      expect(mocked.postNote).not.toHaveBeenCalled();
      expect(mocked.deleteNote).not.toHaveBeenCalled();
      expect(result.payload).toEqual({ note: { id: "a", subject: "x", isDraft: false } });
      expect(state.notes.map((n: any) => n.id)).toEqual(["a"]);
    });

    it("still replaces the note when the PATCH is refused", async () => {
      mocked.patchNote.mockRejectedValue(new ApiError("Update not allowed on a sent message", 400, "ErrorInvalidPropertyUpdateSentMessage"));
      mocked.postNote.mockResolvedValue({ id: "b" });
      mocked.deleteNote.mockResolvedValue();
      const { result } = await run([{ id: "a", isDraft: false }], { id: "a", content: "<p>x</p>" });
      expect(result.payload).toEqual({ note: { id: "b" }, replacedId: "a" });
    });
  });

  it("drops the copy again when the original cannot be deleted", async () => {
    mocked.postNote.mockResolvedValue({ id: "b" });
    mocked.deleteNote.mockRejectedValueOnce(new ApiError("Busy", 503, "ServiceUnavailable")).mockResolvedValue();
    const { result, state } = await run([{ id: "a", isDraft: false }], { id: "a", content: "<p>x</p>" });
    expect(mocked.deleteNote.mock.calls).toEqual([["a"], ["b"]]);
    expect(result.type).toBe("notes/update/rejected");
    expect(state.notes.map((n: any) => n.id)).toEqual(["a"]);
  });

  it("treats an original that is already gone as replaced", async () => {
    mocked.postNote.mockResolvedValue({ id: "b" });
    mocked.deleteNote.mockRejectedValue(new ApiError("Not found", 404, "ErrorItemNotFound"));
    const { result, state } = await run([{ id: "a", isDraft: false }], { id: "a", content: "<p>x</p>" });
    expect(mocked.deleteNote).toHaveBeenCalledTimes(1);
    expect(result.payload).toEqual({ note: { id: "b" }, replacedId: "a" });
    expect(state.notes.map((n: any) => n.id)).toEqual(["b"]);
  });

  it("does not replace notes on other errors", async () => {
    mocked.patchNote.mockRejectedValue(new ApiError("Server error", 500, "InternalServerError"));
    const { result } = await run([{ id: "a" }], { id: "a", content: "<p>x</p>" });
    expect(result.type).toBe("notes/update/rejected");
    expect(mocked.postNote).not.toHaveBeenCalled();
  });
});

describe("trashNote", () => {
  it("removes the note and offers to bring it back", async () => {
    mocked.trashNote.mockResolvedValue("trashed");
    let state = { notes: reducer(reducer(undefined, { type: "init" }), loadNotes.fulfilled([{ id: "a" }, { id: "b" }], "r")) } as any;
    const dispatch = vi.fn((action: any) => { if (action?.type) state = { notes: reducer(state.notes, action) }; return action; });
    await trashNote("a")(dispatch as any, () => state, undefined);
    expect(mocked.trashNote).toHaveBeenCalledWith("a");
    expect(state.notes.notes.map((n: any) => n.id)).toEqual(["b"]);
    const alert = dispatch.mock.calls.map(([action]) => action).find(action => action?.payload?.message === "Note deleted");
    expect(hasUndoHandler(alert.payload.id)).toBe(true);
  });
});
