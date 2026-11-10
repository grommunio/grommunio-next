import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../../../api/graph";
import { addEventFileAttachment, CALENDAR_SELECT, copyFileAttachment, createCalendarGroup, createUserCalendar, deleteCalendarGroup, getCalendarGroupCalendarIds, getCalendarView, patchCalendarGroup, getSharedCalendarView, MAX_ATTACHMENT_SIZE, patchEvent, postEvent } from "../../../api/calendar";

vi.mock("../../../api/graph", async () => {
  const actual = await vi.importActual<typeof import("../../../api/graph")>("../../../api/graph");
  return { ...actual, get: vi.fn(), getAll: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };
});

const post = vi.mocked(graph.post);
const patch = vi.mocked(graph.patch);
const getAll = vi.mocked(graph.getAll);
const del = vi.mocked(graph.del);
const prefer = { headers: { Prefer: 'outlook.timezone="Europe/Vienna"' } };

describe("calendar api time zone", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requests POST and PATCH responses in the given zone", async () => {
    await postEvent({ subject: "x" }, "cal", "Europe/Vienna");
    expect(post).toHaveBeenCalledWith("/me/calendars/cal/events", { subject: "x" }, prefer);
    await patchEvent({ id: "e1", subject: "y" }, "Europe/Vienna");
    expect(patch).toHaveBeenCalledWith("/me/events/e1", { subject: "y" }, prefer);
  });

  it("passes the Prefer header to getAll for every calendarView page", async () => {
    getAll.mockResolvedValue([]);
    await getCalendarView("cal", "a", "b", "Europe/Vienna");
    await getSharedCalendarView("bob@example.com", "a", "b", "Europe/Vienna");
    getAll.mock.calls.forEach(call => expect(call[1]).toMatchObject(prefer));
  });

  it("rejects files above the Graph limit before uploading", async () => {
    const big = { name: "huge.iso", size: MAX_ATTACHMENT_SIZE + 1, type: "" } as File;
    await expect(addEventFileAttachment("e1", big)).rejects.toThrow("The file is too large");
    expect(post).not.toHaveBeenCalled();
  });
});

describe("calendar groups api", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates calendars in a group or in the default one", async () => {
    await createUserCalendar({ name: "Team" }, "g1");
    expect(post).toHaveBeenLastCalledWith("/me/calendarGroups/g1/calendars", { name: "Team" });
    await createUserCalendar("Private");
    expect(post).toHaveBeenLastCalledWith("/me/calendars", { name: "Private" });
  });

  it("lists, creates, renames and deletes groups", async () => {
    getAll.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    expect(await getCalendarGroupCalendarIds("g1")).toEqual(["a", "b"]);
    expect(getAll.mock.calls[0][0]).toBe("/me/calendarGroups/g1/calendars");
    await createCalendarGroup("Team");
    expect(post).toHaveBeenLastCalledWith("/me/calendarGroups", { name: "Team" });
    await patchCalendarGroup("g1", "Project");
    expect(patch).toHaveBeenLastCalledWith("/me/calendarGroups/g1", { name: "Project" });
    await deleteCalendarGroup("g1");
    expect(del).toHaveBeenLastCalledWith("/me/calendarGroups/g1");
  });

  it("asks for the online meeting providers of a calendar", () => {
    expect(CALENDAR_SELECT).toEqual(expect.arrayContaining(["allowedOnlineMeetingProviders", "defaultOnlineMeetingProvider"]));
  });
});

describe("copyFileAttachment", () => {
  beforeEach(() => vi.clearAllMocks());

  it("posts a small file as it was read, with its content id", async () => {
    await copyFileAttachment("e2", { id: "a1", name: "logo.png", contentType: "image/png", contentBytes: "eA==", contentId: "logo", isInline: true });
    expect(post).toHaveBeenCalledWith("/me/events/e2/attachments", {
      "@odata.type": "#microsoft.graph.fileAttachment", name: "logo.png", contentType: "image/png", contentBytes: "eA==", contentId: "logo", isInline: true,
    });
  });
});
