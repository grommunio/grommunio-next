import { beforeEach, describe, expect, it, vi } from "vitest";
import { addTaskAttachment, getMyDayDates, getUserTasks, MY_DAY_EXTENSION, moveTask, patchTask, resetTaskExpandSupport, setMyDayDate, SMALL_TASK_ATTACHMENT, taskCopyProps } from "../../../api/tasks";
import * as graph from "../../../api/graph";
import { initGraphClient, resetGraphClient } from "../../../api/utils";
import type { SessionProvider } from "../../../auth/types";

vi.mock("../../../api/graph", async () => {
  const actual = await vi.importActual<typeof import("../../../api/graph")>("../../../api/graph");
  return { ...actual, get: vi.fn(), getAll: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() };
});
const mocked = vi.mocked(graph);
const session = { kind: "microsoft", graphBaseUrl: "https://graph.example.com/", graphVersion: "v1.0", getAccessToken: async () => "token" } as unknown as SessionProvider;

beforeEach(() => {
  vi.resetAllMocks();
  resetTaskExpandSupport();
});

describe("getUserTasks", () => {
  it("loads steps and linked resources with the tasks", async () => {
    mocked.getAll.mockResolvedValue([]);
    await getUserTasks("L");
    expect(mocked.getAll).toHaveBeenCalledWith("/me/todo/lists/L/tasks", expect.objectContaining({ expand: "checklistItems,linkedResources" }));
  });

  it("falls back to the steps where the linked resources cannot be expanded", async () => {
    mocked.getAll.mockRejectedValueOnce(new graph.ApiError("Bad expand", 400, "BadRequest")).mockResolvedValue([{ id: "t" }]);
    expect(await getUserTasks("L")).toEqual([{ id: "t" }]);
    await getUserTasks("L");
    expect(mocked.getAll.mock.calls.map(c => c[1]?.expand)).toEqual(["checklistItems,linkedResources", "checklistItems", "checklistItems"]);
  });

  it("passes other errors on", async () => {
    mocked.getAll.mockRejectedValue(new graph.ApiError("Busy", 503, "ServiceUnavailable"));
    await expect(getUserTasks("L")).rejects.toThrow("Busy");
    expect(mocked.getAll).toHaveBeenCalledTimes(1);
  });
});

describe("addTaskAttachment", () => {
  const big = () => new File([new Uint8Array(SMALL_TASK_ATTACHMENT + 1024)], "big.bin", { type: "application/zip" });
  const upload = async (listed: object[]) => {
    initGraphClient(session);
    mocked.post.mockResolvedValue({ uploadUrl: "https://graph.example.com/upload/session" });
    mocked.put.mockResolvedValue(undefined);
    mocked.getAll.mockResolvedValue(listed);
    try {
      return await addTaskAttachment("L", "t", big());
    } finally {
      resetGraphClient();
    }
  };

  it("finds the uploaded file where the server counts more than its bytes", async () => {
    const size = SMALL_TASK_ATTACHMENT + 1024;
    const added = await upload([{ id: "old", name: "big.bin", size: 7 }, { id: "other", name: "x.bin", size }, { id: "new", name: "big.bin", size: size + 311 }]);
    expect(added.id).toBe("new");
  });

  it("prefers the file with the exact size", async () => {
    const size = SMALL_TASK_ATTACHMENT + 1024;
    const added = await upload([{ id: "exact", name: "big.bin", size }, { id: "later", name: "big.bin", size: 7 }]);
    expect(added.id).toBe("exact");
  });

  it("answers without an id when the list does not have the file", async () => {
    const added = await upload([{ id: "other", name: "x.bin", size: 1 }]);
    expect(added).toEqual({ name: "big.bin", size: SMALL_TASK_ATTACHMENT + 1024, contentType: "application/zip" });
  });
});

describe("patchTask", () => {
  it("sends neither the id nor what lives in other resources", async () => {
    mocked.patch.mockResolvedValue({});
    await patchTask({ id: "t", title: "x", checklistItems: [], linkedResources: [], hasAttachments: true }, "L");
    expect(mocked.patch).toHaveBeenCalledWith("/me/todo/lists/L/tasks/t", { title: "x" });
  });
});

describe("My Day", () => {
  it("reads the day from the extension of each task", async () => {
    mocked.getAll.mockResolvedValue([
      { id: "a", extensions: [{ id: `microsoft.graph.openTypeExtension.${MY_DAY_EXTENSION}`, date: "2024-05-01" }] },
      { id: "b", extensions: [] },
      { id: "c" },
    ]);
    expect(await getMyDayDates("L")).toEqual({ a: "2024-05-01", b: null, c: null });
  });

  it("creates the extension when the task has none yet", async () => {
    mocked.patch.mockRejectedValue(new graph.ApiError("Not found", 404, "ErrorItemNotFound"));
    mocked.post.mockResolvedValue({});
    await setMyDayDate("L", "t", "2024-05-01");
    expect(mocked.post).toHaveBeenCalledWith("/me/todo/lists/L/tasks/t/extensions", { "@odata.type": "microsoft.graph.openTypeExtension", extensionName: MY_DAY_EXTENSION, date: "2024-05-01" });
  });

  it("has nothing to clear on a task without the extension", async () => {
    mocked.patch.mockRejectedValue(new graph.ApiError("Not found", 404, "ErrorItemNotFound"));
    await setMyDayDate("L", "t", null);
    expect(mocked.post).not.toHaveBeenCalled();
  });
});

describe("moveTask", () => {
  const task = {
    id: "t", title: "Call", importance: "high" as const, status: "notStarted" as const, createdDateTime: "2024-01-01T00:00:00Z",
    body: { contentType: "text" as const, content: "notes" }, categories: ["Work"],
    dueDateTime: { dateTime: "2024-05-01T00:00:00", timeZone: "UTC" },
    checklistItems: [{ id: "s1", displayName: "one", isChecked: true }],
    linkedResources: [{ id: "r1", applicationName: "Outlook", displayName: "Mail", externalId: "x", webUrl: "https://example.com" }],
  };

  it("copies what Graph lets a client set", () => {
    expect(taskCopyProps(task)).toEqual({ title: "Call", importance: "high", status: "notStarted", body: task.body, categories: ["Work"], dueDateTime: task.dueDateTime });
    expect(taskCopyProps({ title: "x", reminderDateTime: { dateTime: "2024-05-01T08:00:00", timeZone: "UTC" }, isReminderOn: false })).toEqual({ title: "x", importance: undefined, status: undefined });
  });

  it("copies the task with its steps and links, then deletes the original", async () => {
    mocked.post.mockImplementation(async (path: string, body: any) => path.endsWith("/tasks") ? { id: "n", ...body } : { id: "new", ...body });
    mocked.del.mockResolvedValue();
    const moved = await moveTask(task, "A", "B");
    expect(mocked.post.mock.calls.map(c => c[0])).toEqual(["/me/todo/lists/B/tasks", "/me/todo/lists/B/tasks/n/checklistItems", "/me/todo/lists/B/tasks/n/linkedResources"]);
    expect(mocked.del.mock.calls).toEqual([["/me/todo/lists/A/tasks/t"]]);
    expect(moved.id).toBe("n");
    expect(moved.checklistItems).toEqual([{ id: "new", displayName: "one", isChecked: true }]);
    expect(moved.linkedResources).toHaveLength(1);
  });

  it("copies the files as well", async () => {
    mocked.post.mockResolvedValue({ id: "n" });
    mocked.getAll.mockResolvedValue([{ id: "f1" }]);
    mocked.get.mockResolvedValue({ id: "f1", name: "a.txt", contentType: "text/plain", contentBytes: "eA==" });
    mocked.del.mockResolvedValue();
    const moved = await moveTask({ id: "t", title: "x", hasAttachments: true }, "A", "B");
    expect(mocked.post).toHaveBeenLastCalledWith("/me/todo/lists/B/tasks/n/attachments", { "@odata.type": "#microsoft.graph.taskFileAttachment", name: "a.txt", contentType: "text/plain", contentBytes: "eA==" });
    expect(moved.hasAttachments).toBe(true);
  });

  it("copies a file over 3 MB through an upload session", async () => {
    const size = SMALL_TASK_ATTACHMENT + 1024;
    initGraphClient(session);
    mocked.post.mockImplementation(async (path: string) => path.endsWith("/createUploadSession") ? { uploadUrl: "https://graph.example.com/upload/session" } : { id: "n" });
    mocked.getAll.mockResolvedValue([{ id: "f1" }]);
    mocked.get.mockResolvedValue({ id: "f1", name: "big.bin", contentType: "application/zip", contentBytes: btoa("x".repeat(size)) });
    mocked.put.mockResolvedValue(undefined);
    mocked.del.mockResolvedValue();
    const moved = await moveTask({ id: "t", title: "x", hasAttachments: true }, "A", "B");
    expect(mocked.post).toHaveBeenLastCalledWith("/me/todo/lists/B/tasks/n/attachments/createUploadSession", { attachmentInfo: { attachmentType: "file", name: "big.bin", size, contentType: "application/zip" } });
    expect(mocked.put).toHaveBeenCalledTimes(1);
    resetGraphClient();
    expect(mocked.put.mock.calls[0][0]).toBe("https://graph.example.com/upload/session");
    expect((mocked.put.mock.calls[0][1] as Blob).size).toBe(size);
    expect(mocked.put.mock.calls[0][2]).toEqual({ headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes 0-${size - 1}/${size}` } });
    expect(mocked.del.mock.calls).toEqual([["/me/todo/lists/A/tasks/t"]]);
    expect(moved.hasAttachments).toBe(true);
  });

  it("keeps the original and removes the copy when a step cannot be copied", async () => {
    mocked.post.mockResolvedValueOnce({ id: "n" }).mockRejectedValue(new graph.ApiError("Busy", 503, "ServiceUnavailable"));
    mocked.del.mockResolvedValue();
    await expect(moveTask(task, "A", "B")).rejects.toThrow("Busy");
    expect(mocked.del.mock.calls).toEqual([["/me/todo/lists/B/tasks/n"]]);
  });
});
