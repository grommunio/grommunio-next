import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../../api/tasks";
import { taskNotesText } from "../taskNotes";
import { ApiError } from "../../../api/graph";
import reducer, { addChecklistItem, createTask, deleteTask, dropBeforeId, loadCompletedTasks, loadMyDay, loadTaskLists, loadTasks, moveTask, orderTasks, reorderIds, setCompletedOpen, setListsVisible, setMyDay, setTaskOrder, setTaskSort, sortCompleted, taskAttachmentsChanged, todayKey, updateChecklistItem, updateTask } from "../tasksSlice";

vi.mock("../../../api/tasks", () => ({ setMyDayDate: vi.fn(), patchTask: vi.fn(), patchChecklistItem: vi.fn(), getUserTasks: vi.fn(async () => []), getCompletedTasks: vi.fn() }));
const mocked = vi.mocked(api);

describe("tasks reducer", () => {
  const initial = reducer(undefined, { type: "init" });

  it("orders the well-known lists first", () => {
    const state = reducer(initial, loadTaskLists.fulfilled([
      { id: "c", displayName: "Zeta" },
      { id: "f", displayName: "Flagged", wellknownListName: "flaggedEmails" },
      { id: "a", displayName: "Alpha" },
      { id: "d", displayName: "Tasks", wellknownListName: "defaultList" },
    ], "req"));
    expect(state.lists.map(l => l.id)).toEqual(["d", "f", "a", "c"]);
  });

  it("tracks tasks per list and keeps steps across updates", () => {
    let state = reducer(initial, loadTasks.fulfilled({ listId: "L", tasks: [{ id: "t1", title: "one", checklistItems: [{ id: "s1", displayName: "step" }] }] }, "req", { listId: "L" }));
    expect(state.loaded.L).toBe(true);
    state = reducer(state, updateTask.fulfilled({ listId: "L", task: { id: "t1", status: "completed", checklistItems: state.tasks.L[0].checklistItems } }, "req", { listId: "L", task: { id: "t1" } }));
    expect(state.tasks.L[0].status).toBe("completed");
    expect(state.tasks.L[0].checklistItems).toHaveLength(1);
    state = reducer(state, addChecklistItem.fulfilled({ listId: "L", taskId: "t1", item: { id: "s2", displayName: "two" } }, "req", { listId: "L", taskId: "t1", displayName: "two" }));
    expect(state.tasks.L[0].checklistItems).toHaveLength(2);
    state = reducer(state, createTask.fulfilled({ listId: "L", task: { id: "t2", title: "new" } }, "req", { listId: "L", task: {} }));
    expect(state.tasks.L[0].id).toBe("t2");
    state = reducer(state, deleteTask.fulfilled({ listId: "L", taskId: "t1" }, "req", { listId: "L", taskId: "t1" }));
    expect(state.tasks.L.map(t => t.id)).toEqual(["t2"]);
  });

  it("keeps load errors per list instead of marking the list loaded", () => {
    let state = reducer(initial, loadTasks.pending("req", { listId: "L" }));
    state = reducer(state, loadTasks.rejected(null, "req", { listId: "L" }, "boom"));
    expect(state.loaded.L).toBeUndefined();
    expect(state.loading.L).toBeUndefined();
    expect(state.errors.L).toBe("boom");
    state = reducer(state, loadTasks.pending("req", { listId: "L", force: true }));
    expect(state.errors.L).toBeUndefined();
    state = reducer(state, loadTaskLists.rejected(null, "req", undefined, "nope"));
    expect(state.listsError).toBe("nope");
  });

  it("keeps a failed background reload quiet", () => {
    let state = reducer(initial, loadTasks.fulfilled({ listId: "L", tasks: [{ id: "t1" }] }, "req", { listId: "L" }));
    state = reducer(state, loadTasks.rejected(null, "req", { listId: "L", force: true }, "offline"));
    expect(state.errors.L).toBeUndefined();
    expect(state.tasks.L).toHaveLength(1);
  });

  it("adds completed tasks page by page and keeps them across reloads of the open ones", () => {
    let state = reducer(initial, loadTasks.fulfilled({ listId: "L", tasks: [{ id: "t1" }, { id: "t2" }] }, "req", { listId: "L" }));
    expect(state.completedLoaded.L).toBeUndefined();
    state = reducer(state, loadCompletedTasks.fulfilled({ listId: "L", tasks: [{ id: "c1", status: "completed" }], next: "next" }, "req", { listId: "L" }));
    expect(state.completedLoaded.L).toBe(true);
    expect(state.completedNext.L).toBe("next");
    state = reducer(state, loadCompletedTasks.fulfilled({ listId: "L", tasks: [{ id: "c2", status: "completed" }] }, "req", { listId: "L", more: true }));
    expect(state.completedNext.L).toBeUndefined();
    expect(state.tasks.L.map(t => t.id)).toEqual(["t1", "t2", "c1", "c2"]);
    // c1 was reopened and t2 completed elsewhere
    state = reducer(state, loadTasks.fulfilled({ listId: "L", tasks: [{ id: "t1" }, { id: "c1", status: "notStarted" }] }, "req", { listId: "L", force: true }));
    expect(state.tasks.L.map(t => t.id)).toEqual(["t1", "c1", "c2"]);
    state = reducer(state, loadTasks.fulfilled({ listId: "L", tasks: [{ id: "t1" }], completed: { tasks: [{ id: "t2", status: "completed" }] } }, "req", { listId: "L", force: true }));
    expect(state.tasks.L.map(t => t.id)).toEqual(["t1", "t2"]);
  });

  it("remembers a failed first load of completed tasks", () => {
    let state = reducer(initial, loadCompletedTasks.pending("req", { listId: "L" }));
    expect(state.completedLoading.L).toBe(true);
    state = reducer(state, loadCompletedTasks.rejected(null, "req", { listId: "L" }, "boom"));
    expect(state.completedLoading.L).toBeUndefined();
    expect(state.completedLoaded.L).toBe(false);
  });

  it("persists the sort preference", () => {
    const state = reducer(initial, setTaskSort("dueDate"));
    expect(state.sort).toBe("dueDate");
    expect(window.localStorage.getItem("tasks.sort")).toBe("dueDate");
  });

  it("remembers the collapsed sections and the hidden list pane", () => {
    expect(initial.completedOpen).toBe(true);
    expect(initial.listsVisible).toBe(true);
    const state = reducer(reducer(initial, setCompletedOpen(false)), setListsVisible(false));
    expect(state.completedOpen).toBe(false);
    expect(state.listsVisible).toBe(false);
    expect(window.localStorage.getItem("tasks.completedOpen")).toBe("false");
    expect(window.localStorage.getItem("tasks.listsVisible")).toBe("false");
  });

  it("keeps working when the storage refuses to write", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    try {
      expect(reducer(initial, setTaskSort("importance")).sort).toBe("importance");
      expect(reducer(initial, setTaskOrder({ listId: "L", ids: ["a"] })).order.L).toEqual(["a"]);
    } finally {
      setItem.mockRestore();
    }
  });

  it("lists the most recently completed tasks first", () => {
    const done = (id: string, dateTime?: string, lastModifiedDateTime?: string) => ({ id, lastModifiedDateTime, completedDateTime: dateTime ? { dateTime, timeZone: "UTC" } : undefined });
    expect(sortCompleted([
      done("old", "2026-01-05T00:00:00.0000000"),
      done("new", "2026-03-01T00:00:00.0000000"),
      done("unknown", undefined, "2026-02-01T10:00:00Z"),
    ]).map(t => t.id)).toEqual(["new", "unknown", "old"]);
  });
});

describe("updateTask", () => {
  beforeEach(() => vi.clearAllMocks());

  const setup = (task: any) => {
    let state = { tasks: reducer(reducer(undefined, { type: "init" }), loadTasks.fulfilled({ listId: "L", tasks: [task] }, "r", { listId: "L" })) } as any;
    const dispatch = vi.fn((action: any) => {
      if (typeof action === "function") return action(dispatch, () => state, undefined);
      if (action?.type) state = { tasks: reducer(state.tasks, action) };
      return action;
    });
    return { dispatch, getState: () => state };
  };

  it("keeps steps added while the PATCH is in flight", async () => {
    const { dispatch, getState } = setup({ id: "t1", title: "a", checklistItems: [{ id: "s1" }] });
    let resolve: (t: any) => void = () => {};
    mocked.patchTask.mockReturnValue(new Promise(r => { resolve = r; }));
    const pending = updateTask({ listId: "L", task: { id: "t1", title: "b" } })(dispatch as any, getState, undefined);
    dispatch(addChecklistItem.fulfilled({ listId: "L", taskId: "t1", item: { id: "s2" } }, "r", { listId: "L", taskId: "t1", displayName: "x" }));
    resolve({ id: "t1", title: "b" });
    await pending;
    expect(getState().tasks.tasks.L[0].title).toBe("b");
    expect(getState().tasks.tasks.L[0].checklistItems.map((s: any) => s.id)).toEqual(["s1", "s2"]);
  });

  it("takes the series off a completed occurrence", async () => {
    const recurrence = { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"] }, range: { type: "noEnd", startDate: "2026-01-05" } };
    const { dispatch, getState } = setup({ id: "t1", title: "a", status: "notStarted", recurrence });
    // The server answers with the dead occurrence, the next one is a new task
    mocked.patchTask.mockResolvedValue({ id: "t1", title: "a", status: "completed", recurrence: null } as any);
    await updateTask({ listId: "L", task: { id: "t1", status: "completed" } })(dispatch as any, getState, undefined);
    await Promise.resolve();
    const task = getState().tasks.tasks.L.find((t: any) => t.id === "t1");
    expect(task.status).toBe("completed");
    expect(task.recurrence).toBeNull();
  });

  it("keeps the series of a task that is changed otherwise", async () => {
    const recurrence = { pattern: { type: "daily", interval: 1 }, range: { type: "noEnd", startDate: "2026-01-05" } };
    const { dispatch, getState } = setup({ id: "t1", title: "a", status: "notStarted", recurrence });
    mocked.patchTask.mockResolvedValue({ id: "t1", title: "b", status: "notStarted" } as any);
    await updateTask({ listId: "L", task: { id: "t1", title: "b" } })(dispatch as any, getState, undefined);
    expect(getState().tasks.tasks.L[0].recurrence).toEqual(recurrence);
  });

  it("rolls back only the patched fields", async () => {
    const { dispatch, getState } = setup({ id: "t1", title: "a", importance: "normal", checklistItems: [] });
    mocked.patchTask.mockRejectedValue(new Error("boom"));
    const pending = updateTask({ listId: "L", task: { id: "t1", importance: "high" } })(dispatch as any, getState, undefined);
    dispatch(addChecklistItem.fulfilled({ listId: "L", taskId: "t1", item: { id: "s2" } }, "r", { listId: "L", taskId: "t1", displayName: "x" }));
    await pending;
    expect(getState().tasks.tasks.L[0].importance).toBe("normal");
    expect(getState().tasks.tasks.L[0].checklistItems).toHaveLength(1);
  });

  it("does not let an older response overwrite newer edits", async () => {
    const { dispatch, getState } = setup({ id: "t1", title: "a", importance: "normal", body: { contentType: "text", content: "" } });
    const resolvers: Array<(t: any) => void> = [];
    mocked.patchTask.mockImplementation(() => new Promise(r => { resolvers.push(r); }));
    const first = updateTask({ listId: "L", task: { id: "t1", importance: "high" } })(dispatch as any, getState, undefined);
    const second = updateTask({ listId: "L", task: { id: "t1", importance: "normal" } })(dispatch as any, getState, undefined);
    const third = updateTask({ listId: "L", task: { id: "t1", title: "b" } })(dispatch as any, getState, undefined);
    // Out of order, each response carries the whole task as of its request
    resolvers[1]({ id: "t1", title: "a", importance: "normal", lastModifiedDateTime: "2" });
    resolvers[0]({ id: "t1", title: "a", importance: "high", lastModifiedDateTime: "1" });
    await Promise.all([first, second]);
    expect(getState().tasks.tasks.L[0]).toMatchObject({ title: "b", importance: "normal" });
    resolvers[2]({ id: "t1", title: "b", importance: "normal", lastModifiedDateTime: "3" });
    await third;
    expect(getState().tasks.tasks.L[0]).toMatchObject({ title: "b", importance: "normal", lastModifiedDateTime: "3" });
  });

  it("leaves a field alone when an older update of it fails", async () => {
    const { dispatch, getState } = setup({ id: "t1", importance: "normal" });
    let reject: (e: Error) => void = () => {};
    mocked.patchTask.mockReturnValueOnce(new Promise((_r, rej) => { reject = rej; })).mockResolvedValueOnce({ id: "t1", importance: "low" });
    const first = updateTask({ listId: "L", task: { id: "t1", importance: "high" } })(dispatch as any, getState, undefined);
    await updateTask({ listId: "L", task: { id: "t1", importance: "low" } })(dispatch as any, getState, undefined);
    reject(new Error("boom"));
    await first;
    expect(getState().tasks.tasks.L[0].importance).toBe("low");
  });

  it("rolls a step back when its update fails", async () => {
    const { dispatch, getState } = setup({ id: "t1", checklistItems: [{ id: "s1", displayName: "step", isChecked: false }] });
    mocked.patchChecklistItem.mockRejectedValue(new Error("boom"));
    const pending = updateChecklistItem({ listId: "L", taskId: "t1", item: { id: "s1", isChecked: true } })(dispatch as any, getState, undefined);
    expect(getState().tasks.tasks.L[0].checklistItems[0].isChecked).toBe(true);
    await pending;
    expect(getState().tasks.tasks.L[0].checklistItems[0]).toEqual({ id: "s1", displayName: "step", isChecked: false });
  });

  it("reloads the list after completing a recurring task", async () => {
    const { dispatch, getState } = setup({ id: "t1", status: "notStarted", recurrence: { pattern: { type: "daily", interval: 1 } } });
    mocked.patchTask.mockResolvedValue({ id: "t1", status: "completed" });
    await updateTask({ listId: "L", task: { id: "t1", status: "completed" } })(dispatch as any, getState, undefined);
    expect(mocked.getUserTasks).toHaveBeenCalledWith("L");
  });

  it("does not reload for non-recurring tasks", async () => {
    const { dispatch, getState } = setup({ id: "t1", status: "notStarted" });
    mocked.patchTask.mockResolvedValue({ id: "t1", status: "completed" });
    await updateTask({ listId: "L", task: { id: "t1", status: "completed" } })(dispatch as any, getState, undefined);
    expect(mocked.getUserTasks).not.toHaveBeenCalled();
  });
});

describe("taskNotesText", () => {
  it("returns text bodies unchanged and converts HTML bodies to text", () => {
    expect(taskNotesText({ contentType: "text", content: "a <b>" })).toBe("a <b>");
    expect(taskNotesText({ contentType: "html", content: "<html><head><style>p{}</style></head><body><p>One</p><p>Two<br>Three &amp; four</p><script>x()</script></body></html>" })).toBe("One\nTwo\nThree & four");
    expect(taskNotesText(undefined)).toBe("");
  });
});

describe("manual order", () => {
  const tasks = [
    { id: "a", createdDateTime: "2024-01-01T00:00:00Z" },
    { id: "b", createdDateTime: "2024-01-02T00:00:00Z" },
    { id: "c", createdDateTime: "2024-01-03T00:00:00Z" },
    { id: "d", createdDateTime: "2024-01-04T00:00:00Z" },
  ];

  it("keeps the stored order and puts tasks not placed yet on top, newest first", () => {
    expect(orderTasks(tasks, ["b", "a"]).map(t => t.id)).toEqual(["d", "c", "b", "a"]);
    expect(orderTasks(tasks).map(t => t.id)).toEqual(["d", "c", "b", "a"]);
  });

  it("moves a task in front of another or to the end", () => {
    expect(reorderIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderIds(["a", "b", "c"], "a", "c")).toEqual(["b", "a", "c"]);
    expect(reorderIds(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
    expect(reorderIds(["a", "b", "c"], "b", "b")).toEqual(["a", "b", "c"]);
  });

  it("drops a task above or below the row under the pointer", () => {
    expect(dropBeforeId(["b", "c"], "c", false)).toBe("c");
    expect(dropBeforeId(["b", "c"], "b", true)).toBe("c");
    expect(dropBeforeId(["b", "c"], "c", true)).toBeUndefined();
    expect(reorderIds(["a", "b", "c"], "a", dropBeforeId(["b", "c"], "c", true))).toEqual(["b", "c", "a"]);
  });

  it("remembers the order per list", () => {
    const state = reducer(reducer(undefined, { type: "init" }), setTaskOrder({ listId: "L", ids: ["b", "a"] }));
    expect(state.order.L).toEqual(["b", "a"]);
    expect(JSON.parse(window.localStorage.getItem("tasks.order")!).L).toEqual(["b", "a"]);
  });
});

describe("My Day", () => {
  beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear(); });

  const run = async (thunk: any, start = reducer(undefined, { type: "init" })) => {
    let state = { tasks: start } as any;
    const dispatch = vi.fn((action: any) => {
      if (typeof action === "function") return action(dispatch, () => state, undefined);
      state = { tasks: reducer(state.tasks, action) };
      return action;
    });
    await thunk(dispatch as any, () => state, undefined);
    return state.tasks as ReturnType<typeof reducer>;
  };

  it("adds and removes a task for today and saves it with the task", async () => {
    mocked.setMyDayDate.mockResolvedValue();
    let state = await run(setMyDay({ listId: "L", taskId: "t", on: true }));
    expect(state.myDay.t).toBe(todayKey());
    expect(mocked.setMyDayDate).toHaveBeenCalledWith("L", "t", todayKey());
    state = await run(setMyDay({ listId: "L", taskId: "t", on: false }), state);
    expect(state.myDay.t).toBeUndefined();
    expect(mocked.setMyDayDate).toHaveBeenLastCalledWith("L", "t", null);
  });

  it("stays in this browser once the server refused the extension", async () => {
    mocked.setMyDayDate.mockRejectedValue(new ApiError("Not supported", 501, "NotImplemented"));
    let state = await run(setMyDay({ listId: "L", taskId: "t", on: true }));
    expect(state.myDay.t).toBe(todayKey());
    state = await run(setMyDay({ listId: "L", taskId: "u", on: true }), state);
    expect(mocked.setMyDayDate).toHaveBeenCalledTimes(1);
    expect(Object.keys(state.myDay)).toEqual(["t", "u"]);
  });

  it("takes over what the server knows, other days do not count", () => {
    let state = reducer(undefined, { type: "init" });
    state = reducer(state, { type: "tasks/myDaySet", payload: { taskId: "gone", date: todayKey() } });
    state = reducer(state, { type: "tasks/myDaySet", payload: { taskId: "other", date: todayKey() } });
    state = reducer(state, loadMyDay.fulfilled({ listId: "L", dates: { a: todayKey(), old: "2020-01-01", gone: null } }, "req", "L"));
    expect(state.myDay).toEqual({ other: todayKey(), a: todayKey() });
  });

  it("forgets deleted tasks", () => {
    let state = reducer(undefined, { type: "init" });
    state = reducer(state, { type: "tasks/myDaySet", payload: { taskId: "t", date: todayKey() } });
    state = reducer(state, deleteTask.fulfilled({ listId: "L", taskId: "t" }, "req", { listId: "L", taskId: "t" }));
    expect(state.myDay).toEqual({});
  });
});

describe("moving and attachments", () => {
  it("takes a moved task out of its list and puts the copy on top of the other", () => {
    let state = reducer(undefined, { type: "init" });
    state = reducer(state, loadTasks.fulfilled({ listId: "A", tasks: [{ id: "t1" }, { id: "t2" }] }, "req", { listId: "A" }));
    state = reducer(state, loadTasks.fulfilled({ listId: "B", tasks: [{ id: "t3" }] }, "req", { listId: "B" }));
    state = reducer(state, moveTask.fulfilled({ listId: "A", toListId: "B", taskId: "t1", task: { id: "n1" } }, "req", { listId: "A", taskId: "t1", toListId: "B" }));
    expect(state.tasks.A.map(t => t.id)).toEqual(["t2"]);
    expect(state.tasks.B.map(t => t.id)).toEqual(["n1", "t3"]);
  });

  it("tracks whether a task has files", () => {
    let state = reducer(undefined, { type: "init" });
    state = reducer(state, loadTasks.fulfilled({ listId: "A", tasks: [{ id: "t1" }] }, "req", { listId: "A" }));
    state = reducer(state, taskAttachmentsChanged({ listId: "A", taskId: "t1", hasAttachments: true }));
    expect(state.tasks.A[0].hasAttachments).toBe(true);
  });
});
