// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { ChecklistItem, TodoTask, TodoTaskList } from "microsoft-graph";
import type { RootState } from "../../store";
import * as api from "../../api/tasks";
import { ApiError } from "../../api/graph";
import { readItem, writeItem } from "../../safeStorage";
import { pushAlertStack } from "../../features/alerts/alertsSlice";

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);
type ThunkApi = { state: RootState; rejectValue: string };

export type TaskSort = "default" | "importance" | "dueDate" | "alphabetical" | "created" | "manual";

export type TasksState = {
  lists: TodoTaskList[];
  listsLoaded: boolean;
  tasks: Record<string, TodoTask[]>;
  loading: Record<string, boolean>;
  loaded: Record<string, boolean>;
  // Completed tasks are fetched per list on demand; false after a failed attempt
  completedLoaded: Record<string, boolean>;
  completedLoading: Record<string, boolean>;
  completedNext: Record<string, string>;
  sort: TaskSort;
  showCompleted: boolean;
  completedOpen: boolean;
  listsVisible: boolean;
  // Task id -> the day it was added to My Day
  myDay: Record<string, string>;
  myDayLoaded: Record<string, boolean>;
  // Hand-sorted task ids per list, kept in this browser
  order: Record<string, string[]>;
  errors: Record<string, string>;
  listsError?: string;
};

export const loadTaskLists = createAsyncThunk<TodoTaskList[], void, ThunkApi>("tasks/loadLists", async (_a, { rejectWithValue }) => {
  try { return await api.getUserTaskLists(); } catch (err) { return rejectWithValue(errorMessage(err)); }
});

export const createTaskList = createAsyncThunk<TodoTaskList, string, ThunkApi>("tasks/createList", async (displayName, { dispatch, rejectWithValue }) => {
  try { return await api.postTaskList({ displayName }); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const renameTaskList = createAsyncThunk<TodoTaskList, { id: string; displayName: string }, ThunkApi>("tasks/renameList", async ({ id, displayName }, { dispatch, rejectWithValue }) => {
  try { return await api.patchTaskList(id, displayName); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const deleteTaskList = createAsyncThunk<string, string, ThunkApi>("tasks/deleteList", async (id, { dispatch, rejectWithValue }) => {
  try { await api.deleteTaskList(id); return id; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

type CompletedPage = { tasks: TodoTask[]; next?: string };

export const loadTasks = createAsyncThunk<{ listId: string; tasks: TodoTask[]; completed?: CompletedPage }, { listId: string; force?: boolean }, ThunkApi>(
  "tasks/loadTasks",
  async ({ listId }, { getState, rejectWithValue }) => {
    try {
      // A reload also renews the completed tasks once they were shown
      const [tasks, page] = await Promise.all([
        api.getUserTasks(listId),
        getState().tasks.completedLoaded[listId] ? api.getCompletedTasks(listId) : undefined,
      ]);
      return { listId, tasks, completed: page && { tasks: page.value, next: page.nextLink } };
    } catch (err) { return rejectWithValue(errorMessage(err)); }
  },
  { condition: ({ listId, force }, { getState }) => !getState().tasks.loading[listId] && (force || !getState().tasks.loaded[listId]) },
);

export const loadCompletedTasks = createAsyncThunk<{ listId: string } & CompletedPage, { listId: string; more?: boolean }, ThunkApi>(
  "tasks/loadCompleted",
  async ({ listId, more }, { dispatch, getState, rejectWithValue }) => {
    try {
      const page = await api.getCompletedTasks(listId, more ? getState().tasks.completedNext[listId] : undefined);
      return { listId, tasks: page.value, next: page.nextLink };
    } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
  },
  {
    condition: ({ listId, more }, { getState }) => {
      const { completedLoading, completedLoaded, completedNext } = getState().tasks;
      return !completedLoading[listId] && (more ? Boolean(completedNext[listId]) : !completedLoaded[listId]);
    },
  },
);

export const createTask = createAsyncThunk<{ listId: string; task: TodoTask }, { listId: string; task: TodoTask }, ThunkApi>("tasks/create", async ({ listId, task }, { dispatch, rejectWithValue }) => {
  try { return { listId, task: await api.postTask(listId, task) }; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

// Newest update per task field. Responses and rollbacks of older requests leave such a field alone.
const fieldOwner = new Map<string, number>();
let updateSeq = 0;
const SERVER_FIELDS: (keyof TodoTask)[] = ["lastModifiedDateTime", "bodyLastModifiedDateTime"];

export const updateTask = createAsyncThunk<{ listId: string; task: TodoTask }, { listId: string; task: TodoTask }, ThunkApi>("tasks/update", async ({ listId, task }, { dispatch, getState, rejectWithValue }) => {
  const previous = getState().tasks.tasks[listId]?.find(t => t.id === task.id);
  const seq = ++updateSeq;
  const sent = (Object.keys(task) as (keyof TodoTask)[]).filter(key => key !== "id" && key !== "checklistItems");
  const owner = (key: keyof TodoTask) => `${task.id}:${key}`;
  sent.forEach(key => fieldOwner.set(owner(key), seq));
  // Fields this update still owns, released on the way
  const settle = () => sent.filter(key => fieldOwner.get(owner(key)) === seq && fieldOwner.delete(owner(key)));
  dispatch(tasksSlice.actions.taskPatched({ listId, task }));
  try {
    const updated = await api.patchTask(task, listId);
    // Completing a recurring task makes the server create the next occurrence
    if (task.status === "completed" && previous?.status !== "completed" && (updated.recurrence || previous?.recurrence)) {
      dispatch(loadTasks({ listId, force: true }));
    }
    // The response is the whole task as of this request, later edits of other fields are not in it
    const owned = settle();
    const result: TodoTask = { id: task.id };
    for (const key of [...owned, ...SERVER_FIELDS, ...(owned.includes("status") ? ["completedDateTime" as const] : [])]) {
      if (updated[key] !== undefined) (result as Record<string, unknown>)[key] = updated[key];
    }
    // The server took the series off the completed occurrence and carries it on
    // in a new task. Kept here, the next change of the due date would send it back.
    if (owned.includes("status") && updated.status === "completed" && !fieldOwner.has(owner("recurrence"))) {
      result.recurrence = updated.recurrence ?? null;
    }
    return { listId, task: result };
  } catch (err) {
    const owned = settle();
    if (previous && owned.length) {
      // Roll back only the fields this update changed
      const rollback: TodoTask = { id: task.id };
      for (const key of owned) (rollback as Record<string, unknown>)[key] = previous[key] ?? null;
      dispatch(tasksSlice.actions.taskPatched({ listId, task: rollback }));
    }
    dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
    return rejectWithValue(errorMessage(err));
  }
});

export const deleteTask = createAsyncThunk<{ listId: string; taskId: string }, { listId: string; taskId: string }, ThunkApi>("tasks/delete", async ({ listId, taskId }, { dispatch, rejectWithValue }) => {
  try { await api.deleteTask(taskId, listId); return { listId, taskId }; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

const pad = (n: number) => String(n).padStart(2, "0");
export const todayKey = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

const MY_DAY_KEY = "tasks.myDay";
const MY_DAY_LOCAL_KEY = "tasks.myDayLocal";
const ORDER_KEY = "tasks.order";

const readJson = <T>(key: string, fallback: T): T => { try { return JSON.parse(readItem(key) || "") ?? fallback; } catch { return fallback; } };
const loadMyDayCache = (): Record<string, string> => {
  const today = todayKey();
  return Object.fromEntries(Object.entries(readJson<Record<string, string>>(MY_DAY_KEY, {})).filter(([, date]) => date === today));
};
// Set once the server refused the extension, My Day then only lives in this browser
const myDayLocalOnly = () => readItem(MY_DAY_LOCAL_KEY) === "true";

export const loadMyDay = createAsyncThunk<{ listId: string; dates: Record<string, string | null> }, string, ThunkApi>(
  "tasks/loadMyDay",
  async (listId, { rejectWithValue }) => {
    try { return { listId, dates: await api.getMyDayDates(listId) }; } catch (err) { return rejectWithValue(errorMessage(err)); }
  },
  { condition: (listId, { getState }) => !getState().tasks.myDayLoaded[listId] && !myDayLocalOnly() },
);

export const setMyDay = createAsyncThunk<void, { listId: string; taskId: string; on: boolean }, ThunkApi>("tasks/setMyDay", async ({ listId, taskId, on }, { dispatch }) => {
  const date = on ? todayKey() : null;
  dispatch(tasksSlice.actions.myDaySet({ taskId, date }));
  if (myDayLocalOnly()) return;
  try {
    await api.setMyDayDate(listId, taskId, date);
  } catch (err) {
    if (err instanceof ApiError && [400, 403, 405, 501].includes(err.status)) writeItem(MY_DAY_LOCAL_KEY, "true");
  }
});

export const moveTask = createAsyncThunk<{ listId: string; toListId: string; taskId: string; task: TodoTask }, { listId: string; taskId: string; toListId: string }, ThunkApi>("tasks/move", async ({ listId, taskId, toListId }, { dispatch, getState, rejectWithValue }) => {
  const task = getState().tasks.tasks[listId]?.find(t => t.id === taskId);
  if (!task || listId === toListId) return rejectWithValue("Task not found");
  try {
    const moved = await api.moveTask(task, listId, toListId);
    // The copy has a new id, My Day follows it
    if (moved.id && getState().tasks.myDay[taskId] === todayKey()) dispatch(setMyDay({ listId: toListId, taskId: moved.id, on: true }));
    return { listId, toListId, taskId, task: moved };
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

// Hand-sorted tasks in their stored order, the ones not placed yet first and newest on top
export function orderTasks(tasks: TodoTask[], order: string[] = []): TodoTask[] {
  const index = new Map(order.map((id, i) => [id, i]));
  return [...tasks].sort((a, b) => {
    const ia = index.get(a.id!), ib = index.get(b.id!);
    if (ia === undefined || ib === undefined) return ia !== undefined ? 1 : ib !== undefined ? -1 : (b.createdDateTime || "").localeCompare(a.createdDateTime || "");
    return ia - ib;
  });
}

// Most recently completed first
export function sortCompleted(tasks: TodoTask[]): TodoTask[] {
  const done = (task: TodoTask) => task.completedDateTime?.dateTime || task.lastModifiedDateTime || "";
  return [...tasks].sort((a, b) => done(b).localeCompare(done(a)));
}

// ids with one of them moved in front of another, or to the end
export function reorderIds(ids: string[], movedId: string, beforeId?: string): string[] {
  if (movedId === beforeId) return ids;
  const rest = ids.filter(id => id !== movedId);
  const at = beforeId ? rest.indexOf(beforeId) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, movedId);
  return rest;
}

// Where a task dropped on a row goes: before that row, or before the one after it (none: to the end)
export function dropBeforeId(ids: string[], targetId: string, after: boolean): string | undefined {
  return after ? ids[ids.indexOf(targetId) + 1] : targetId;
}

export const addChecklistItem = createAsyncThunk<{ listId: string; taskId: string; item: ChecklistItem }, { listId: string; taskId: string; displayName: string }, ThunkApi>("tasks/addStep", async ({ listId, taskId, displayName }, { dispatch, rejectWithValue }) => {
  try { return { listId, taskId, item: await api.postChecklistItem(listId, taskId, displayName) }; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const updateChecklistItem = createAsyncThunk<{ listId: string; taskId: string; item: ChecklistItem }, { listId: string; taskId: string; item: ChecklistItem }, ThunkApi>("tasks/updateStep", async ({ listId, taskId, item }, { dispatch, getState, rejectWithValue }) => {
  const previous = getState().tasks.tasks[listId]?.find(t => t.id === taskId)?.checklistItems?.find(i => i.id === item.id);
  dispatch(tasksSlice.actions.stepPatched({ listId, taskId, item }));
  try { return { listId, taskId, item: await api.patchChecklistItem(listId, taskId, item) }; } catch (err) {
    if (previous) dispatch(tasksSlice.actions.stepPatched({ listId, taskId, item: previous }));
    dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
    return rejectWithValue(errorMessage(err));
  }
});

export const deleteChecklistItem = createAsyncThunk<{ listId: string; taskId: string; itemId: string }, { listId: string; taskId: string; itemId: string }, ThunkApi>("tasks/deleteStep", async ({ listId, taskId, itemId }, { dispatch, rejectWithValue }) => {
  try { await api.deleteChecklistItem(listId, taskId, itemId); return { listId, taskId, itemId }; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

const SORT_KEY = "tasks.sort";
const COMPLETED_KEY = "tasks.showCompleted";
const COMPLETED_OPEN_KEY = "tasks.completedOpen";
const LISTS_VISIBLE_KEY = "tasks.listsVisible";
const SORTS: TaskSort[] = ["default", "importance", "dueDate", "alphabetical", "created", "manual"];
const storedSort = (): TaskSort => { const sort = readItem(SORT_KEY) as TaskSort; return SORTS.includes(sort) ? sort : "default"; };

const initialState: TasksState = {
  lists: [],
  listsLoaded: false,
  tasks: {},
  loading: {},
  loaded: {},
  completedLoaded: {},
  completedLoading: {},
  completedNext: {},
  sort: storedSort(),
  showCompleted: readItem(COMPLETED_KEY) !== "false",
  completedOpen: readItem(COMPLETED_OPEN_KEY) !== "false",
  listsVisible: readItem(LISTS_VISIBLE_KEY) !== "false",
  myDay: loadMyDayCache(),
  myDayLoaded: {},
  order: readJson<Record<string, string[]>>(ORDER_KEY, {}),
  errors: {},
};

const WELL_KNOWN_ORDER: Record<string, number> = { defaultList: 0, flaggedEmails: 1 };
const sortLists = (lists: TodoTaskList[]) => [...lists].sort((a, b) => {
  const oa = WELL_KNOWN_ORDER[a.wellknownListName || ""] ?? 2;
  const ob = WELL_KNOWN_ORDER[b.wellknownListName || ""] ?? 2;
  return oa !== ob ? oa - ob : (a.displayName || "").localeCompare(b.displayName || "");
});

const setCompletedNext = (state: TasksState, listId: string, next?: string) => {
  if (next) state.completedNext[listId] = next;
  else delete state.completedNext[listId];
};

const tasksSlice = createSlice({
  name: "tasks",
  initialState,
  reducers: {
    setTaskSort(state, action: PayloadAction<TaskSort>) { state.sort = action.payload; writeItem(SORT_KEY, action.payload); },
    setShowCompleted(state, action: PayloadAction<boolean>) { state.showCompleted = action.payload; writeItem(COMPLETED_KEY, String(action.payload)); },
    setCompletedOpen(state, action: PayloadAction<boolean>) { state.completedOpen = action.payload; writeItem(COMPLETED_OPEN_KEY, String(action.payload)); },
    setListsVisible(state, action: PayloadAction<boolean>) { state.listsVisible = action.payload; writeItem(LISTS_VISIBLE_KEY, String(action.payload)); },
    taskPatched(state, action: PayloadAction<{ listId: string; task: TodoTask }>) {
      const { listId, task } = action.payload;
      state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === task.id ? { ...t, ...task } : t);
    },
    myDaySet(state, action: PayloadAction<{ taskId: string; date: string | null }>) {
      const { taskId, date } = action.payload;
      if (date) state.myDay[taskId] = date;
      else delete state.myDay[taskId];
      writeItem(MY_DAY_KEY, JSON.stringify(state.myDay));
    },
    setTaskOrder(state, action: PayloadAction<{ listId: string; ids: string[] }>) {
      state.order[action.payload.listId] = action.payload.ids;
      writeItem(ORDER_KEY, JSON.stringify(state.order));
    },
    taskAttachmentsChanged(state, action: PayloadAction<{ listId: string; taskId: string; hasAttachments: boolean }>) {
      const { listId, taskId, hasAttachments } = action.payload;
      state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === taskId ? { ...t, hasAttachments } : t);
    },
    stepPatched(state, action: PayloadAction<{ listId: string; taskId: string; item: ChecklistItem }>) {
      const { listId, taskId, item } = action.payload;
      state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === taskId ? { ...t, checklistItems: (t.checklistItems || []).map(i => i.id === item.id ? { ...i, ...item } : i) } : t);
    },
  },
  extraReducers: builder => {
    builder
      .addCase(loadTaskLists.pending, state => { state.listsError = undefined; })
      .addCase(loadTaskLists.fulfilled, (state, action) => { state.lists = sortLists(action.payload); state.listsLoaded = true; })
      // A failed background reload keeps what is shown
      .addCase(loadTaskLists.rejected, (state, action) => { if (!state.listsLoaded) state.listsError = action.payload || action.error.message || "Error"; })
      .addCase(createTaskList.fulfilled, (state, action) => { state.lists = sortLists([...state.lists, action.payload]); })
      .addCase(renameTaskList.fulfilled, (state, action) => { state.lists = sortLists(state.lists.map(l => l.id === action.payload.id ? { ...l, ...action.payload } : l)); })
      .addCase(deleteTaskList.fulfilled, (state, action) => {
        state.lists = state.lists.filter(l => l.id !== action.payload);
        delete state.tasks[action.payload];
        delete state.loaded[action.payload];
        delete state.completedLoaded[action.payload];
        delete state.completedNext[action.payload];
        delete state.myDayLoaded[action.payload];
        if (state.order[action.payload]) {
          delete state.order[action.payload];
          writeItem(ORDER_KEY, JSON.stringify(state.order));
        }
      })
      .addCase(loadTasks.pending, (state, action) => { state.loading[action.meta.arg.listId] = true; delete state.errors[action.meta.arg.listId]; })
      .addCase(loadTasks.fulfilled, (state, action) => {
        const { listId, tasks, completed } = action.payload;
        const open = new Set(tasks.map(t => t.id));
        const kept = (state.tasks[listId] || []).filter(t => t.status === "completed");
        const page = new Set(completed?.tasks.map(t => t.id));
        // Only a complete set of completed tasks can replace the ones already here
        const done = !completed ? kept : completed.next ? [...completed.tasks, ...kept.filter(t => !page.has(t.id))] : completed.tasks;
        state.tasks[listId] = [...tasks, ...done.filter(t => !open.has(t.id))];
        state.loaded[listId] = true;
        delete state.loading[listId];
        if (completed) setCompletedNext(state, listId, completed.next);
      })
      .addCase(loadTasks.rejected, (state, action) => {
        const { listId } = action.meta.arg;
        delete state.loading[listId];
        if (!state.loaded[listId]) state.errors[listId] = action.payload || action.error.message || "Error";
      })
      .addCase(loadCompletedTasks.pending, (state, action) => { state.completedLoading[action.meta.arg.listId] = true; })
      .addCase(loadCompletedTasks.fulfilled, (state, action) => {
        const { listId, tasks, next } = action.payload;
        const ids = new Set(tasks.map(t => t.id));
        state.tasks[listId] = [...(state.tasks[listId] || []).filter(t => !ids.has(t.id)), ...tasks];
        state.completedLoaded[listId] = true;
        delete state.completedLoading[listId];
        setCompletedNext(state, listId, next);
      })
      .addCase(loadCompletedTasks.rejected, (state, action) => {
        delete state.completedLoading[action.meta.arg.listId];
        if (!action.meta.arg.more) state.completedLoaded[action.meta.arg.listId] = false;
      })
      .addCase(createTask.fulfilled, (state, action) => {
        state.tasks[action.payload.listId] = [{ ...action.payload.task, checklistItems: [] }, ...(state.tasks[action.payload.listId] || [])];
      })
      .addCase(updateTask.fulfilled, (state, action) => {
        const { listId, task } = action.payload;
        state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === task.id ? { ...t, ...task } : t);
      })
      .addCase(deleteTask.fulfilled, (state, action) => {
        state.tasks[action.payload.listId] = (state.tasks[action.payload.listId] || []).filter(t => t.id !== action.payload.taskId);
        if (state.myDay[action.payload.taskId]) {
          delete state.myDay[action.payload.taskId];
          writeItem(MY_DAY_KEY, JSON.stringify(state.myDay));
        }
      })
      .addCase(moveTask.fulfilled, (state, action) => {
        const { listId, toListId, taskId, task } = action.payload;
        state.tasks[listId] = (state.tasks[listId] || []).filter(t => t.id !== taskId);
        state.tasks[toListId] = [task, ...(state.tasks[toListId] || [])];
        if (state.myDay[taskId]) {
          delete state.myDay[taskId];
          writeItem(MY_DAY_KEY, JSON.stringify(state.myDay));
        }
      })
      .addCase(loadMyDay.pending, (state, action) => { state.myDayLoaded[action.meta.arg] = true; })
      .addCase(loadMyDay.fulfilled, (state, action) => {
        const today = todayKey();
        // The server knows what other devices added or removed
        Object.entries(action.payload.dates).forEach(([taskId, date]) => {
          if (date === today) state.myDay[taskId] = date;
          else delete state.myDay[taskId];
        });
        writeItem(MY_DAY_KEY, JSON.stringify(state.myDay));
      })
      .addCase(addChecklistItem.fulfilled, (state, action) => {
        const { listId, taskId, item } = action.payload;
        state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === taskId ? { ...t, checklistItems: [...(t.checklistItems || []), item] } : t);
      })
      .addCase(updateChecklistItem.fulfilled, (state, action) => {
        const { listId, taskId, item } = action.payload;
        state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === taskId ? { ...t, checklistItems: (t.checklistItems || []).map(i => i.id === item.id ? item : i) } : t);
      })
      .addCase(deleteChecklistItem.fulfilled, (state, action) => {
        const { listId, taskId, itemId } = action.payload;
        state.tasks[listId] = (state.tasks[listId] || []).map(t => t.id === taskId ? { ...t, checklistItems: (t.checklistItems || []).filter(i => i.id !== itemId) } : t);
      });
  },
});

export const { setTaskSort, setShowCompleted, setCompletedOpen, setListsVisible, setTaskOrder, taskAttachmentsChanged } = tasksSlice.actions;
export default tasksSlice.reducer;
