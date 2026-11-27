// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Chip, Collapse, Divider, Drawer, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Skeleton, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { Add, AllInclusive, AttachFile, CheckCircleOutline, DriveFileMoveOutlined, ErrorOutline, EventBusyOutlined, CalendarTodayOutlined, Check, CheckCircle, ChevronRight, DeleteOutline, DriveFileRenameOutline, ExpandMore, FlagOutlined, FormatListBulleted, HomeOutlined, MenuOpen, MoreHoriz, NotificationsOutlined, RadioButtonUnchecked, Repeat, Star, StarBorder, SwapVert, TaskAltOutlined, TodayOutlined, VisibilityOffOutlined, VisibilityOutlined, WbSunnyOutlined } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { DragEvent, KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import type { TodoTask, TodoTaskList } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { useGlobalSearch } from "../../../components/layout/SearchContext";
import useKeyboardShortcuts, { matchesShortcut, Shortcut } from "../../../hooks/useKeyboardShortcuts";
import EmptyState from "../../../components/common/EmptyState";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import TaskDetail from "./TaskDetail";
import { createTask, createTaskList, deleteTask, dropBeforeId, deleteTaskList, loadCompletedTasks, loadMyDay, loadTaskLists, loadTasks, moveTask, orderTasks, renameTaskList, reorderIds, setCompletedOpen, setListsVisible, setMyDay, setShowCompleted, setTaskOrder, setTaskSort, sortCompleted, TaskSort, todayKey, updateTask } from "../tasksSlice";
import { loadCategories } from "../../mail/mailSlice";
import { dayjs } from "../../calendar/dates";
import { dueDateValue, formatDueDate, groupPlanned, moveRecurrence, PlannedBucket, taskDueDate, taskPlannedDate } from "../taskDates";
import { presetColor } from "../../mail/categories";

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Creation date")
// t("Importance")
// t("Due date")
// t("Alphabetically")
// t("Manual order")
const SORTS: Array<{ value: TaskSort; label: string }> = [
  { value: "default", label: "Creation date" },
  { value: "importance", label: "Importance" },
  { value: "dueDate", label: "Due date" },
  { value: "alphabetical", label: "Alphabetically" },
  { value: "manual", label: "Manual order" },
];

// t("My Day")
// t("Important")
// t("Planned")
// t("All")
// t("Completed")
type SmartList = { id: string; label: string; icon: typeof Star; completed?: boolean; match: (t: TodoTask, inMyDay: boolean) => boolean; defaults: () => Partial<TodoTask> };
const SMART_LISTS: SmartList[] = [
  { id: "myday", label: "My Day", icon: WbSunnyOutlined, match: (_task, inMyDay) => inMyDay, defaults: () => ({}) },
  { id: "important", label: "Important", icon: StarBorder, match: task => task.importance === "high", defaults: () => ({ importance: "high" }) },
  { id: "planned", label: "Planned", icon: CalendarTodayOutlined, match: task => Boolean(taskPlannedDate(task)), defaults: () => ({ dueDateTime: { dateTime: dayjs().format("YYYY-MM-DD") + "T00:00:00", timeZone: "UTC" } }) },
  { id: "all", label: "All", icon: AllInclusive, match: () => true, defaults: () => ({}) },
  { id: "completed", label: "Completed", icon: CheckCircleOutline, completed: true, match: task => task.status === "completed", defaults: () => ({}) },
];

// t("Overdue")
// t("Today")
// t("Tomorrow")
// t("Next 7 days")
// t("Later")
const BUCKET_LABELS: Record<PlannedBucket, string> = { overdue: "Overdue", today: "Today", tomorrow: "Tomorrow", week: "Next 7 days", later: "Later" };

const TASK_DRAG_TYPE = "application/x-grommunio-task";

// Reloads on list switch and on return to the window skip anything fresher
const SWITCH_MAX_AGE = 30 * 1000;
const FOCUS_MAX_AGE = 60 * 1000;

const isUserList = (list: TodoTaskList) => !list.wellknownListName || list.wellknownListName === "none";

function sortTasks(tasks: TodoTask[], sort: TaskSort, order?: string[]): TodoTask[] {
  const copy = [...tasks];
  switch (sort) {
  case "manual": return orderTasks(copy, order);
  case "importance": return copy.sort((a, b) => Number(b.importance === "high") - Number(a.importance === "high"));
  case "dueDate": return copy.sort((a, b) => (taskDueDate(a.dueDateTime) || "9999").localeCompare(taskDueDate(b.dueDateTime) || "9999"));
  case "alphabetical": return copy.sort((a, b) => (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" }));
  default: return copy.sort((a, b) => (b.createdDateTime || "").localeCompare(a.createdDateTime || ""));
  }
}

function moveRowFocus(e: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const options = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-task-id]"));
  if (!options.length) return;
  e.preventDefault();
  const current = options.findIndex(o => o.contains(document.activeElement));
  const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1
    : Math.max(0, Math.min(options.length - 1, current + (e.key === "ArrowDown" ? 1 : -1)));
  options[next]?.focus();
}

function dueLabel(task: TodoTask, t: (k: string, o?: any) => string, locale: string): { text: string; overdue: boolean } | null {
  const date = taskDueDate(task.dueDateTime);
  if (!date) return null;
  const due = dayjs(date).startOf("day");
  const today = dayjs().startOf("day");
  const overdue = due.isBefore(today) && task.status !== "completed";
  if (due.isSame(today)) return { text: t("Today"), overdue: false };
  if (due.isSame(today.add(1, "day"))) return { text: t("Tomorrow"), overdue: false };
  if (due.isSame(today.subtract(1, "day"))) return { text: t("Yesterday"), overdue };
  return { text: formatDueDate(date, locale), overdue };
}

const TasksView = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const params = useParams<{ listId?: string; taskId?: string }>();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const { lists, listsLoaded, listsError, tasks, loading, loaded, completedLoaded, completedLoading, completedNext, errors, sort, showCompleted, completedOpen, listsVisible, myDay, order } = useTypeSelector(state => state.tasks);
  const categories = useTypeSelector(state => state.mail.categories);
  const [search, setSearch] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  const [listMenu, setListMenu] = useState<{ anchor: { top: number; left: number }; list: TodoTaskList; header?: boolean } | null>(null);
  // header: renamed in the title above the tasks instead of the list pane
  const [editingList, setEditingList] = useState<{ id?: string; value: string; header?: boolean } | null>(null);
  const [confirmDeleteList, setConfirmDeleteList] = useState<TodoTaskList | null>(null);
  // Mobile: the list pane opens as a drawer
  const [listDrawer, setListDrawer] = useState(false);
  // Ctrl/Shift+click picks several tasks for the context menu and the shortcuts
  const [selection, setSelection] = useState<string[]>([]);
  const selectionAnchor = useRef<string>();
  const [taskMenu, setTaskMenu] = useState<{ anchor: { top: number; left: number }; ids: string[]; moving?: boolean } | null>(null);
  const [confirmDeleteTasks, setConfirmDeleteTasks] = useState<string[] | null>(null);
  const dragging = useRef<string[]>([]);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Manual order: the dragged task goes below the row under the pointer instead of above it
  const [dropAfter, setDropAfter] = useState(false);

  const listId = params.listId ? decodeURIComponent(params.listId) : undefined;
  const taskId = params.taskId ? decodeURIComponent(params.taskId) : undefined;
  const list = lists.find(l => l.id === listId);
  const smart = SMART_LISTS.find(s => s.id === listId);
  const planned = smart?.id === "planned";
  const defaultListId = (lists.find(l => l.wellknownListName === "defaultList") || lists[0])?.id;

  // Smart lists span all lists, remember where each task lives
  const ownerOf = useMemo(() => {
    const map = new Map<string, string>();
    Object.entries(tasks).forEach(([lid, items]) => items.forEach(task => task.id && map.set(task.id, lid)));
    return map;
  }, [tasks]);
  const today = todayKey();
  const inMyDay = (task: TodoTask) => myDay[task.id!] === today;
  const listTasks = useMemo(() => {
    if (!smart) return (listId && tasks[listId]) || [];
    return lists.flatMap(l => (tasks[l.id!] || []).filter(task => smart.match(task, myDay[task.id!] === today)));
  }, [smart, listId, tasks, lists, myDay, today]);
  const realListId = (task?: TodoTask) => (smart ? (task?.id && ownerOf.get(task.id)) : listId) || undefined;
  const selectedTask = listTasks.find(t => t.id === taskId);
  const allCompleted = Boolean(smart?.completed);
  const listLoading = smart
    ? (lists.some(l => loading[l.id!]) && !lists.every(l => loaded[l.id!])) || (allCompleted && !listTasks.length && lists.some(l => completedLoading[l.id!]))
    : Boolean(listId && loading[listId] && !loaded[listId]);
  const listLoaded = smart ? listsLoaded && lists.every(l => loaded[l.id!] || errors[l.id!]) : Boolean(listId && loaded[listId]);
  const listError = Boolean(listsError || (listId && !smart && errors[listId]));
  // Smart lists only show what is still open
  const wantCompleted = Boolean(listId) && !smart && showCompleted && completedOpen;
  const completedReady = allCompleted ? lists.every(l => completedLoaded[l.id!] !== undefined) : !wantCompleted || completedLoaded[listId!] !== undefined;
  // A task from the URL is only gone once everything it could be in has arrived
  const taskMissing = Boolean(taskId) && !selectedTask && listLoaded && completedReady;
  const taskPending = Boolean(taskId) && !selectedTask && !taskMissing && !listError;

  const fetchedAt = useRef<Record<string, number>>({});
  const listsFetchedAt = useRef(0);
  const listsRef = useRef(lists);
  listsRef.current = lists;
  // Other clients change tasks too, so loaded lists are renewed in the background
  const reload = (ids: string[], maxAge: number) => ids.forEach(id => {
    if (Date.now() - (fetchedAt.current[id] || 0) < maxAge) return;
    fetchedAt.current[id] = Date.now();
    dispatch(loadTasks({ listId: id, force: true }));
  });

  useEffect(() => {
    listsFetchedAt.current = Date.now();
    dispatch(loadTaskLists());
    dispatch(loadCategories());
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - listsFetchedAt.current >= FOCUS_MAX_AGE) {
        listsFetchedAt.current = Date.now();
        dispatch(loadTaskLists());
      }
      reload(listsRef.current.map(l => l.id!), FOCUS_MAX_AGE);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  // No list in the URL, or one that is gone (deleted elsewhere, old bookmark)
  useEffect(() => {
    if (!listsLoaded || (listId && (list || smart))) return;
    if (defaultListId) navigate(`/tasks/${encodeURIComponent(defaultListId)}`, { replace: true });
  }, [listsLoaded, listId, lists]);

  useEffect(() => {
    if (listId && !smart) reload([listId], SWITCH_MAX_AGE);
  }, [listId, smart]);

  // The open tasks of all lists feed the counters and the smart lists
  useEffect(() => {
    reload(lists.map(l => l.id!), SWITCH_MAX_AGE);
    lists.forEach(l => dispatch(loadMyDay(l.id!)));
  }, [lists.length]);

  useEffect(() => {
    if (allCompleted) lists.forEach(l => dispatch(loadCompletedTasks({ listId: l.id! })));
  }, [allCompleted, lists.length]);

  useEffect(() => {
    if (listId && wantCompleted) dispatch(loadCompletedTasks({ listId }));
  }, [listId, wantCompleted]);

  useEffect(() => {
    if (taskMissing && listId) navigate(`/tasks/${encodeURIComponent(listId)}`, { replace: true });
  }, [taskMissing, listId]);

  useEffect(() => { setListDrawer(false); setSelection([]); }, [listId]);

  useGlobalSearch(t("Search tasks"), q => setSearch(q.toLowerCase()), () => setSearch(""));

  const filtered = useMemo(() => {
    const items = search ? listTasks.filter(x => (x.title || "").toLowerCase().includes(search) || (x.body?.content || "").toLowerCase().includes(search)) : listTasks;
    const open = items.filter(x => x.status !== "completed");
    // Planned is always in date order, section by section
    const groups = planned ? groupPlanned(open, today) : [];
    return { open: planned ? groups.flatMap(g => g.tasks) : sortTasks(open, sort, order[listId || ""]), groups, done: sortCompleted(items.filter(x => x.status === "completed")) };
  }, [listTasks, search, sort, order, listId, planned, today]);

  const handleAdd = async () => {
    const title = newTitle.trim();
    const target = smart ? defaultListId : listId;
    if (!title || !target) return;
    setNewTitle("");
    const result = await dispatch(createTask({ listId: target, task: { title, ...(smart?.defaults() || {}) } }));
    // Nothing typed since is overwritten
    if (createTask.rejected.match(result)) setNewTitle(current => current || title);
    if (smart?.id === "myday" && createTask.fulfilled.match(result) && result.payload.task.id) dispatch(setMyDay({ listId: target, taskId: result.payload.task.id, on: true }));
  };

  const toggleComplete = (task: TodoTask) => (e: MouseEvent) => {
    e.stopPropagation();
    const lid = realListId(task);
    if (lid) dispatch(updateTask({ listId: lid, task: { id: task.id, status: task.status === "completed" ? "notStarted" : "completed" } }));
  };

  const toggleImportant = (task: TodoTask) => (e: MouseEvent) => {
    e.stopPropagation();
    const lid = realListId(task);
    if (lid) dispatch(updateTask({ listId: lid, task: { id: task.id, importance: task.importance === "high" ? "normal" : "high" } }));
  };

  const commitList = () => {
    if (!editingList) return;
    const value = editingList.value.trim();
    if (value) {
      if (editingList.id) dispatch(renameTaskList({ id: editingList.id, displayName: value }));
      else dispatch(createTaskList(value)).then(r => { if (createTaskList.fulfilled.match(r) && r.payload.id) navigate(`/tasks/${encodeURIComponent(r.payload.id)}`); });
    }
    setEditingList(null);
  };

  const onListKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commitList();
    if (e.key === "Escape") setEditingList(null);
  };

  const newList = () => {
    setEditingList({ value: "" });
    dispatch(setListsVisible(true));
    if (isMobile) setListDrawer(true);
  };

  const openListMenu = (target: HTMLElement, l: TodoTaskList, header?: boolean) => {
    const rect = target.getBoundingClientRect();
    setListMenu({ anchor: { top: rect.bottom, left: rect.left }, list: l, header });
  };

  const isFlagged = (id?: string) => lists.find(l => l.id === id)?.wellknownListName === "flaggedEmails";
  const tasksOf = (ids: string[]) => listTasks.filter(task => ids.includes(task.id!));
  const menuTasks = taskMenu ? tasksOf(taskMenu.ids) : [];
  // Flagged mails stay where they are and take no other tasks
  const movable = menuTasks.length > 0 && menuTasks.every(task => !isFlagged(realListId(task)));
  const moveTargets = (items: TodoTask[]) => lists.filter(l => l.wellknownListName !== "flaggedEmails" && items.some(task => realListId(task) !== l.id));

  const patchTasks = (items: TodoTask[], props: (task: TodoTask) => Partial<TodoTask>) => items.forEach(task => {
    const lid = realListId(task);
    if (lid) dispatch(updateTask({ listId: lid, task: { id: task.id, ...props(task) } }));
  });
  const setCompleted = (items: TodoTask[]) => {
    const status = items.every(task => task.status === "completed") ? "notStarted" : "completed";
    patchTasks(items.filter(task => task.status !== status), () => ({ status }));
  };
  const setDue = (items: TodoTask[], date: string | null) => patchTasks(items, task => ({
    dueDateTime: dueDateValue(date),
    // The series moves with the due date; a repeat needs a due date
    ...(task.recurrence ? { recurrence: date ? moveRecurrence(task.recurrence, date) : null } : {}),
  }));
  const toggleMyDay = (items: TodoTask[]) => {
    const on = !items.every(inMyDay);
    items.forEach(task => {
      const lid = realListId(task);
      if (lid && inMyDay(task) !== on) dispatch(setMyDay({ listId: lid, taskId: task.id!, on }));
    });
  };
  const moveTasks = async (items: TodoTask[], toListId: string) => {
    setSelection([]);
    for (const task of items) {
      const lid = realListId(task);
      if (!lid || lid === toListId || isFlagged(lid)) continue;
      const result = await dispatch(moveTask({ listId: lid, taskId: task.id!, toListId }));
      // The moved task has a new id
      if (moveTask.fulfilled.match(result) && task.id === taskId && listId) navigate(`/tasks/${encodeURIComponent(listId)}`, { replace: true });
    }
  };
  const deleteTasks = async (ids: string[]) => {
    setSelection([]);
    for (const task of tasksOf(ids)) {
      const lid = realListId(task);
      if (!lid) continue;
      const result = await dispatch(deleteTask({ listId: lid, taskId: task.id! }));
      if (deleteTask.fulfilled.match(result) && task.id === taskId && listId) navigate(`/tasks/${encodeURIComponent(listId)}`, { replace: true });
    }
  };

  // The selection, else the task that has the focus, else the open one
  const targetIds = (): string[] => {
    if (selection.length) return selection;
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
    return focused ? [focused] : taskId ? [taskId] : [];
  };

  const shortcuts: Shortcut[] = [
    { key: "n", handler: () => document.getElementById("new-task-input")?.focus() },
    { key: "Escape", handler: () => { if (selection.length) setSelection([]); else if (taskId && listId) navigate(`/tasks/${encodeURIComponent(listId)}`); } },
    { key: "Delete", handler: () => { const ids = targetIds(); if (ids.length) setConfirmDeleteTasks(ids); } },
    { key: "d", ctrl: true, handler: () => setCompleted(tasksOf(targetIds())) },
  ];
  useKeyboardShortcuts(shortcuts);

  // The global shortcuts leave keys inside a grid to the grid, so the task rows run them here
  const onTasksKey = (e: KeyboardEvent<HTMLElement>) => {
    moveRowFocus(e);
    if (e.defaultPrevented || !(e.target as HTMLElement).closest("[role='grid']")) return;
    const shortcut = shortcuts.find(s => matchesShortcut(e, s));
    if (!shortcut) return;
    e.preventDefault();
    shortcut.handler(e.nativeEvent);
  };

  const listIcon = (l: TodoTaskList) => l.wellknownListName === "defaultList" ? <HomeOutlined fontSize="small" /> : l.wellknownListName === "flaggedEmails" ? <FlagOutlined fontSize="small" /> : <FormatListBulleted fontSize="small" />;
  const listName = (l: TodoTaskList) => l.wellknownListName === "defaultList" ? t("Tasks") : l.wellknownListName === "flaggedEmails" ? t("Flagged email") : l.displayName || "";

  const openTask = (task: TodoTask) => listId && navigate(`/tasks/${encodeURIComponent(listId)}/${encodeURIComponent(task.id!)}`);
  const visibleTasks = [...filtered.open, ...(allCompleted || (showCompleted && completedOpen) ? filtered.done : [])];
  const focusId = visibleTasks.find(x => x.id === taskId)?.id || visibleTasks[0]?.id;

  const clickTask = (task: TodoTask) => (e: MouseEvent) => {
    const id = task.id!;
    if (e.shiftKey && selectionAnchor.current) {
      const ids = visibleTasks.map(x => x.id!);
      const from = ids.indexOf(selectionAnchor.current), to = ids.indexOf(id);
      if (from >= 0 && to >= 0) { setSelection(ids.slice(Math.min(from, to), Math.max(from, to) + 1)); return; }
    }
    selectionAnchor.current = id;
    if (e.ctrlKey || e.metaKey) {
      // The open task joins the first pick
      const current = selection.length || !taskId || taskId === id ? selection : [taskId];
      setSelection(current.includes(id) ? current.filter(x => x !== id) : [...current, id]);
      return;
    }
    setSelection([]);
    openTask(task);
  };

  const openTaskMenu = (task: TodoTask) => (e: MouseEvent) => {
    e.preventDefault();
    const ids = selection.includes(task.id!) ? selection : [task.id!];
    if (ids !== selection) setSelection([]);
    setTaskMenu({ anchor: { top: e.clientY, left: e.clientX }, ids });
  };

  const dragTask = (task: TodoTask) => (e: DragEvent) => {
    dragging.current = selection.includes(task.id!) ? selection : [task.id!];
    e.dataTransfer.setData(TASK_DRAG_TYPE, task.id!);
    e.dataTransfer.effectAllowed = "move";
  };
  const endDrag = () => { dragging.current = []; setDropTarget(null); };
  const isTaskDrag = (e: DragEvent) => dragging.current.length > 0 && e.dataTransfer.types.includes(TASK_DRAG_TYPE);
  const canReorder = sort === "manual" && !search && !planned;
  const inLowerHalf = (e: DragEvent) => { const rect = e.currentTarget.getBoundingClientRect(); return e.clientY > rect.top + rect.height / 2; };
  const overTask = (task: TodoTask) => (e: DragEvent) => {
    if (!canReorder || !isTaskDrag(e) || dragging.current.length !== 1 || task.status === "completed" || dragging.current[0] === task.id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget(task.id!);
    setDropAfter(inLowerHalf(e));
  };
  const dropOnTask = (task: TodoTask) => (e: DragEvent) => {
    e.preventDefault();
    const [moved] = dragging.current;
    const ids = filtered.open.map(x => x.id!);
    const before = dropBeforeId(ids.filter(id => id !== moved), task.id!, inLowerHalf(e));
    endDrag();
    if (moved && listId && ids.includes(moved)) dispatch(setTaskOrder({ listId, ids: reorderIds(ids, moved, before) }));
  };
  const canDropOnList = (l: TodoTaskList) => l.wellknownListName !== "flaggedEmails" && moveTargets(tasksOf(dragging.current).filter(task => !isFlagged(realListId(task)))).includes(l);
  const overList = (l: TodoTaskList) => (e: DragEvent) => {
    if (!isTaskDrag(e) || !canDropOnList(l)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget(l.id!);
  };
  const dropOnList = (l: TodoTaskList) => (e: DragEvent) => {
    e.preventDefault();
    const items = tasksOf(dragging.current);
    endDrag();
    moveTasks(items, l.id!);
  };

  const renderTask = (task: TodoTask) => {
    const completed = task.status === "completed";
    const due = dueLabel(task, t, i18n.language);
    const owner = smart ? lists.find(l => l.id === ownerOf.get(task.id!)) : undefined;
    const steps = task.checklistItems || [];
    const active = task.id === taskId || selection.includes(task.id!);
    return (
      <Box
        key={task.id}
        role="row"
        aria-selected={active}
        data-task-id={task.id}
        tabIndex={task.id === focusId ? 0 : -1}
        draggable
        onDragStart={dragTask(task)}
        onDragEnd={endDrag}
        onDragOver={overTask(task)}
        onDragLeave={() => setDropTarget(current => current === task.id ? null : current)}
        onDrop={dropOnTask(task)}
        onContextMenu={openTaskMenu(task)}
        onClick={clickTask(task)}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter") { e.preventDefault(); openTask(task); }
          if (e.key === " ") { e.preventDefault(); setCompleted([task]); }
        }}
        sx={{ "&:focus-visible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 }, display: "flex", alignItems: "center", gap: 0.5, px: 1, py: 0.5, mb: 0.5, borderRadius: 1.5, cursor: "pointer", bgcolor: active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.08)" : "primary.main" + "14") : "background.paper", border: 1, borderColor: active ? "primary.main" : "divider", boxShadow: dropTarget === task.id ? `0 ${dropAfter ? 2 : -2}px 0 ${theme.palette.primary.main}` : "none", "&:hover": { bgcolor: active ? undefined : "action.hover" } }}
      >
        <Box role="gridcell" sx={{ display: "flex" }}>
          <Checkbox icon={<RadioButtonUnchecked />} checkedIcon={<CheckCircle />} checked={completed} onClick={toggleComplete(task)} inputProps={{ "aria-label": t("Mark \"{{title}}\" as completed", { title: task.title }) }} />
        </Box>
        <Box role="gridcell" sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap sx={{ textDecoration: completed ? "line-through" : "none", color: completed ? "text.secondary" : "text.primary" }}>{task.title}</Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", fontSize: 12, flexWrap: "wrap" }}>
            {owner && <span>{listName(owner)}</span>}
            {steps.length > 0 && <span>{t("{{done}} of {{total}}", { done: steps.filter(s => s.isChecked).length, total: steps.length })}</span>}
            {due && <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, color: due.overdue ? "error.main" : "inherit" }}><CalendarTodayOutlined sx={{ fontSize: 13 }} />{due.text}</Box>}
            {smart?.id !== "myday" && inMyDay(task) && <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}><WbSunnyOutlined sx={{ fontSize: 13 }} />{t("My Day")}</Box>}
            {task.isReminderOn && <NotificationsOutlined sx={{ fontSize: 14 }} />}
            {task.hasAttachments && <AttachFile sx={{ fontSize: 14 }} aria-label={t("Has attachments")} />}
            {task.recurrence && <Repeat sx={{ fontSize: 14 }} />}
            {task.categories?.map(c => <Chip key={c} size="small" label={c} sx={{ height: 18, fontSize: 11 }} icon={<Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: presetColor(categories.find(x => x.displayName === c)?.color), ml: 0.75 }} />} />)}
          </Box>
        </Box>
        <Box role="gridcell" sx={{ display: "flex" }}>
          <IconButton size="small" onClick={toggleImportant(task)} aria-label={t("Mark \"{{title}}\" as important", { title: task.title })} aria-pressed={task.importance === "high"}>
            {task.importance === "high" ? <Star color="primary" fontSize="small" /> : <StarBorder fontSize="small" />}
          </IconButton>
        </Box>
      </Box>
    );
  };
  const renderTasks = (label: string, items: TodoTask[]) => items.length > 0 && (
    <Box role="grid" aria-multiselectable="true" aria-label={label}>{items.map(renderTask)}</Box>
  );

  const moreCompleted = allCompleted ? lists.some(l => completedNext[l.id!]) : wantCompleted && Boolean(completedNext[listId!]);
  const loadMoreCompleted = () => (allCompleted ? lists.map(l => l.id!) : [listId!]).forEach(id => dispatch(loadCompletedTasks({ listId: id, more: true })));
  const loadingMoreCompleted = allCompleted ? lists.some(l => completedLoading[l.id!]) : Boolean(completedLoading[listId!]);
  const goList = (id: string) => { navigate(`/tasks/${encodeURIComponent(id)}`); setListDrawer(false); };
  const listPane = (
    <Box sx={{ width: isMobile ? "100%" : 240, height: isMobile ? "100%" : undefined, flexShrink: 0, borderRight: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.paper", py: 1, display: "flex", flexDirection: "column", overflowY: "auto" }} role="navigation" aria-label={t("Task lists")}>
      {SMART_LISTS.map(sl => {
        const active = sl.id === listId;
        const count = sl.completed ? 0 : lists.reduce((sum, l) => sum + (tasks[l.id!] || []).filter(x => x.status !== "completed" && sl.match(x, inMyDay(x))).length, 0);
        const Icon = sl.icon;
        return (
          <Box key={sl.id} role="link" tabIndex={0} aria-current={active ? "page" : undefined}
            onClick={() => goList(sl.id)}
            onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); goList(sl.id); } }}
            sx={{ display: "flex", alignItems: "center", gap: 1, height: 34, mx: 1, px: 1.5, borderRadius: 1.5, cursor: "pointer", color: active ? "primary.main" : "text.primary", bgcolor: active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.1)" : "primary.main" + "1a") : "transparent", "&:hover": { bgcolor: active ? undefined : "action.hover" } }}>
            <Icon fontSize="small" sx={{ color: active ? "primary.main" : "text.secondary" }} />
            <Typography variant="body2" noWrap sx={{ flex: 1 }}>{t(sl.label)}</Typography>
            {count > 0 && <Typography variant="caption" color="text.secondary">{count}</Typography>}
          </Box>
        );
      })}
      <Divider sx={{ my: 0.5, mx: 2 }} />
      {!listsLoaded && !listsError && Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} variant="rounded" height={26} sx={{ mx: 2, my: 0.5 }} />)}
      {lists.map(l => {
        const active = l.id === listId;
        const isEditing = editingList?.id === l.id && !editingList?.header;
        const count = (tasks[l.id!] || []).filter(x => x.status !== "completed").length;
        return (
          <Box key={l.id} role="link" tabIndex={isEditing ? -1 : 0} aria-current={active ? "page" : undefined}
            onClick={() => goList(l.id!)}
            onKeyDown={e => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goList(l.id!); }
              if (e.key === "F2" && isUserList(l)) { e.preventDefault(); setEditingList({ id: l.id!, value: l.displayName || "" }); }
            }}
            onContextMenu={e => { if (!isUserList(l)) return; e.preventDefault(); setListMenu({ anchor: { top: e.clientY, left: e.clientX }, list: l }); }}
            onDragOver={overList(l)}
            onDragLeave={() => setDropTarget(current => current === l.id ? null : current)}
            onDrop={dropOnList(l)}
            sx={{ display: "flex", alignItems: "center", gap: 1, height: 34, mx: 1, px: 1.5, borderRadius: 1.5, cursor: "pointer", outline: dropTarget === l.id ? 2 : 0, outlineStyle: "solid", outlineColor: "primary.main", outlineOffset: -2, color: active ? "primary.main" : "text.primary", bgcolor: active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.1)" : "primary.main" + "1a") : "transparent", "&:hover": { bgcolor: active ? undefined : "action.hover" }, "&:hover .list-more, &:focus-within .list-more": { opacity: 1 } }}>
            <Box sx={{ color: active ? "primary.main" : "text.secondary", display: "flex" }}>{listIcon(l)}</Box>
            {isEditing ? <InputBase autoFocus value={editingList!.value} onChange={e => setEditingList({ id: l.id!, value: e.target.value })} onKeyDown={onListKey} onBlur={commitList} onClick={e => e.stopPropagation()} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} /> :
              <Typography variant="body2" noWrap sx={{ flex: 1 }}>{listName(l)}</Typography>}
            {!isEditing && loaded[l.id!] && count > 0 && <Typography variant="caption" color="text.secondary">{count}</Typography>}
            {!isEditing && isUserList(l) && (
              <IconButton className="list-more" size="small" onClick={e => { e.stopPropagation(); openListMenu(e.currentTarget, l); }} aria-label={t("More actions")} aria-haspopup="menu" sx={{ p: 0.25, mr: -0.75, opacity: active ? 1 : 0, "@media (hover: none)": { opacity: 1 } }}>
                <MoreHoriz fontSize="small" />
              </IconButton>
            )}
          </Box>
        );
      })}
      {editingList && !editingList.id && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, height: 34, mx: 1, px: 1.5 }}>
          <FormatListBulleted fontSize="small" sx={{ color: "text.secondary" }} />
          <InputBase autoFocus placeholder={t("List name")} value={editingList.value} onChange={e => setEditingList({ value: e.target.value })} onKeyDown={onListKey} onBlur={commitList} sx={{ flex: 1, fontSize: 14, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
        </Box>
      )}
      <Box sx={{ flex: 1 }} />
      <Divider />
      <Button startIcon={<Add />} onClick={newList} sx={{ m: 1, justifyContent: "flex-start", color: "text.secondary" }}>{t("New list")}</Button>
    </Box>
  );

  const showMain = !isMobile || !(selectedTask || taskPending);
  const headerEditing = Boolean(list && editingList?.header && editingList.id === list.id);
  const detailSx = { width: isMobile ? "100%" : 360, flexShrink: 0, borderLeft: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.paper" };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <Box role="toolbar" aria-label={t("Task actions")} sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 48, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper" }}>
        <Tooltip title={t("Toggle lists")}><IconButton size="small" onClick={() => isMobile ? setListDrawer(true) : dispatch(setListsVisible(!listsVisible))} aria-label={t("Toggle lists")}><MenuOpen /></IconButton></Tooltip>
        <Button variant="contained" startIcon={<Add />} onClick={newList} sx={{ mx: 1 }}>{t("New list")}</Button>
        <Box sx={{ flex: 1 }} />
        <Tooltip title={showCompleted ? t("Hide completed tasks") : t("Show completed tasks")}>
          <IconButton size="small" onClick={() => dispatch(setShowCompleted(!showCompleted))} aria-label={showCompleted ? t("Hide completed tasks") : t("Show completed tasks")}>{showCompleted ? <VisibilityOutlined /> : <VisibilityOffOutlined />}</IconButton>
        </Tooltip>
        <Button size="small" color="inherit" startIcon={<SwapVert />} disabled={planned} onClick={e => setSortAnchor(e.currentTarget)}>{t(planned ? "Due date" : SORTS.find(s => s.value === sort)?.label || "Sort")}</Button>
        <Menu anchorEl={sortAnchor} open={Boolean(sortAnchor)} onClose={() => setSortAnchor(null)}>
          {SORTS.map(s => <MenuItem key={s.value} selected={s.value === sort} onClick={() => { dispatch(setTaskSort(s.value)); setSortAnchor(null); }}><ListItemIcon>{s.value === sort && <Check fontSize="small" />}</ListItemIcon><ListItemText>{t(s.label)}</ListItemText></MenuItem>)}
        </Menu>
      </Box>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {listsVisible && !isMobile && listPane}
        {isMobile && <Drawer open={listDrawer} onClose={() => setListDrawer(false)} PaperProps={{ sx: { width: 280 } }}>{listPane}</Drawer>}
        {showMain && (
          <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", bgcolor: "background.default" }}>
            {(list || smart || (!listsLoaded && !listsError)) && (
              <Box sx={{ px: 2, pt: 2 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 36, mb: 1.5 }}>
                  {headerEditing ? (
                    <InputBase autoFocus value={editingList!.value} onChange={e => setEditingList({ id: list!.id!, value: e.target.value, header: true })} onKeyDown={onListKey} onBlur={commitList} inputProps={{ "aria-label": t("List name") }} sx={{ flex: 1, typography: "h5", fontWeight: 600, px: 0.5, border: 1, borderColor: "primary.main", borderRadius: 1 }} />
                  ) : list && isUserList(list) ? (
                    <Tooltip title={t("Rename")}>
                      <Typography variant="h5" noWrap role="button" tabIndex={0}
                        onClick={() => setEditingList({ id: list.id!, value: list.displayName || "", header: true })}
                        onKeyDown={e => { if (e.key === "Enter" || e.key === " " || e.key === "F2") { e.preventDefault(); setEditingList({ id: list.id!, value: list.displayName || "", header: true }); } }}
                        sx={{ fontWeight: 600, cursor: "text", minWidth: 0 }}>
                        {listName(list)}
                      </Typography>
                    </Tooltip>
                  ) : (
                    <Typography variant="h5" noWrap sx={{ fontWeight: 600 }}>{list ? listName(list) : smart ? t(smart.label) : <Skeleton width={180} />}</Typography>
                  )}
                  {list && isUserList(list) && !headerEditing && (
                    <IconButton size="small" onClick={e => openListMenu(e.currentTarget, list, true)} aria-label={t("More actions")} aria-haspopup="menu"><MoreHoriz /></IconButton>
                  )}
                </Box>
                {list?.wellknownListName !== "flaggedEmails" && !allCompleted && (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.5, mb: 2, borderRadius: 1.5, bgcolor: "background.paper", border: 1, borderColor: "divider" }}>
                    <Add color="primary" />
                    <InputBase id="new-task-input" fullWidth disabled={!list && !smart} placeholder={t("Add a task")} value={newTitle} onChange={e => setNewTitle(e.target.value)} onKeyDown={e => { if (e.key === "Enter") handleAdd(); }} inputProps={{ "aria-label": t("Add a task") }} />
                    <Button size="small" onClick={handleAdd} disabled={!newTitle.trim()}>{t("Add")}</Button>
                  </Box>
                )}
              </Box>
            )}
            <Box sx={{ flex: 1, overflowY: "auto", px: 2, pb: 2 }} onKeyDown={onTasksKey}>
              {listLoading && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} variant="rounded" height={52} sx={{ mb: 0.5 }} />)}
              {list && !listsError && errors[listId!] && !loading[listId!] && (
                <EmptyState icon={<ErrorOutline />} title={t("Could not load tasks")} description={t(errors[listId!])} action={<Button variant="outlined" onClick={() => dispatch(loadTasks({ listId: listId!, force: true }))}>{t("Retry")}</Button>} />
              )}
              {listsError && (
                <EmptyState icon={<ErrorOutline />} title={t("Could not load task lists")} description={t(listsError)} action={<Button variant="outlined" onClick={() => dispatch(loadTaskLists())}>{t("Retry")}</Button>} />
              )}
              {(list || smart) && !listsError && listLoaded && !listLoading && (!allCompleted || completedReady) && !(listId && errors[listId]) && filtered.open.length === 0 && filtered.done.length === 0 && (
                <EmptyState icon={<TaskAltOutlined />} title={search ? t("No results") : t("No tasks")} description={search || allCompleted ? undefined : smart?.id === "myday" ? t("Add tasks to My Day to focus on them today.") : t("Add a task above to get started.")} />
              )}
              {planned ? filtered.groups.map(group => (
                <Box key={group.bucket} sx={{ mb: 1.5 }}>
                  <Typography variant="subtitle2" component="h2" sx={{ px: 0.5, mb: 0.5, color: group.bucket === "overdue" ? "error.main" : "text.secondary" }}>{t(BUCKET_LABELS[group.bucket])} ({group.tasks.length})</Typography>
                  {renderTasks(t(BUCKET_LABELS[group.bucket]), group.tasks)}
                </Box>
              )) : renderTasks(t("Tasks"), filtered.open)}
              {allCompleted && renderTasks(t("Completed"), filtered.done)}
              {allCompleted && moreCompleted && <Button size="small" disabled={loadingMoreCompleted} onClick={loadMoreCompleted}>{t("Load more")}</Button>}
              {!allCompleted && showCompleted && filtered.done.length > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Button size="small" color="inherit" onClick={() => dispatch(setCompletedOpen(!completedOpen))} aria-expanded={completedOpen} startIcon={completedOpen ? <ExpandMore /> : <ChevronRight />} sx={{ mb: 0.5 }}>{t("Completed")} ({filtered.done.length}{moreCompleted ? "+" : ""})</Button>
                  <Collapse in={completedOpen}>
                    {renderTasks(t("Completed"), filtered.done)}
                    {moreCompleted && <Button size="small" disabled={loadingMoreCompleted} onClick={loadMoreCompleted}>{t("Load more")}</Button>}
                  </Collapse>
                </Box>
              )}
              {!smart && listsLoaded && lists.length === 0 && <EmptyState icon={<TaskAltOutlined />} title={t("No task lists")} />}
            </Box>
          </Box>
        )}
        {!selectedTask && taskPending && (
          <Box sx={{ ...detailSx, p: 2 }} aria-busy="true">
            <Skeleton variant="rounded" height={36} sx={{ mb: 2 }} />
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} variant="rounded" height={28} sx={{ mb: 1 }} />)}
          </Box>
        )}
        {selectedTask && listId && realListId(selectedTask) && (
          <Box sx={detailSx}>
            <TaskDetail listId={realListId(selectedTask)!} task={selectedTask} onClose={() => navigate(`/tasks/${encodeURIComponent(listId)}`)} onDeleted={() => navigate(`/tasks/${encodeURIComponent(listId)}`)} />
          </Box>
        )}
      </Box>
      {/* Focus goes to the rename field, not back to the row */}
      <Menu open={Boolean(listMenu)} onClose={() => setListMenu(null)} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={listMenu?.anchor} MenuListProps={{ dense: true }}>
        <MenuItem onClick={() => { setEditingList({ id: listMenu!.list.id!, value: listMenu!.list.displayName || "", header: listMenu!.header || (!isMobile && !listsVisible) }); setListMenu(null); }}><ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Rename")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setConfirmDeleteList(listMenu!.list); setListMenu(null); }}><ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete list")}</ListItemText></MenuItem>
      </Menu>
      <Menu open={Boolean(taskMenu) && !taskMenu?.moving} onClose={() => setTaskMenu(null)} anchorReference="anchorPosition" anchorPosition={taskMenu?.anchor} MenuListProps={{ dense: true }}>
        <MenuItem onClick={() => { toggleMyDay(menuTasks); setTaskMenu(null); }}><ListItemIcon><WbSunnyOutlined fontSize="small" /></ListItemIcon><ListItemText>{menuTasks.length > 0 && menuTasks.every(inMyDay) ? t("Remove from My Day") : t("Add to My Day")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { const importance = menuTasks.every(x => x.importance === "high") ? "normal" : "high"; patchTasks(menuTasks, () => ({ importance })); setTaskMenu(null); }}><ListItemIcon><StarBorder fontSize="small" /></ListItemIcon><ListItemText>{menuTasks.length > 0 && menuTasks.every(x => x.importance === "high") ? t("Remove importance") : t("Mark as important")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setCompleted(menuTasks); setTaskMenu(null); }}><ListItemIcon><CheckCircleOutline fontSize="small" /></ListItemIcon><ListItemText>{menuTasks.length > 0 && menuTasks.every(x => x.status === "completed") ? t("Mark as not completed") : t("Mark as completed")}</ListItemText></MenuItem>
        <Divider />
        <MenuItem onClick={() => { setDue(menuTasks, dayjs().format("YYYY-MM-DD")); setTaskMenu(null); }}><ListItemIcon><TodayOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Due today")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setDue(menuTasks, dayjs().add(1, "day").format("YYYY-MM-DD")); setTaskMenu(null); }}><ListItemIcon><CalendarTodayOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Due tomorrow")}</ListItemText></MenuItem>
        {menuTasks.some(x => x.dueDateTime?.dateTime) && <MenuItem onClick={() => { setDue(menuTasks, null); setTaskMenu(null); }}><ListItemIcon><EventBusyOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Remove due date")}</ListItemText></MenuItem>}
        <Divider />
        {movable && moveTargets(menuTasks).length > 0 && <MenuItem aria-haspopup="menu" onClick={() => setTaskMenu(taskMenu && { ...taskMenu, moving: true })}><ListItemIcon><DriveFileMoveOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Move to…")}</ListItemText><ChevronRight fontSize="small" /></MenuItem>}
        <MenuItem onClick={() => { setConfirmDeleteTasks(taskMenu!.ids); setTaskMenu(null); }}><ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete")}</ListItemText></MenuItem>
      </Menu>
      <Menu open={Boolean(taskMenu?.moving)} onClose={() => setTaskMenu(null)} anchorReference="anchorPosition" anchorPosition={taskMenu?.anchor} MenuListProps={{ dense: true, "aria-label": t("Move to…") }}>
        {moveTargets(menuTasks).map(l => (
          <MenuItem key={l.id} onClick={() => { moveTasks(menuTasks, l.id!); setTaskMenu(null); }}><ListItemIcon>{listIcon(l)}</ListItemIcon><ListItemText>{listName(l)}</ListItemText></MenuItem>
        ))}
      </Menu>
      <ConfirmDialog
        open={Boolean(confirmDeleteTasks)}
        title={confirmDeleteTasks?.length === 1 ? t("Delete task?") : t("Delete {{count}} tasks?", { count: confirmDeleteTasks?.length })}
        description={confirmDeleteTasks?.length === 1 ? t("\"{{title}}\" will be permanently deleted.", { title: tasksOf(confirmDeleteTasks)[0]?.title }) : t("This cannot be undone.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => { if (confirmDeleteTasks) deleteTasks(confirmDeleteTasks); }}
        onClose={() => setConfirmDeleteTasks(null)}
      />
      <ConfirmDialog
        open={Boolean(confirmDeleteList)}
        title={t("Delete list")}
        description={t("The list \"{{name}}\" and all its tasks will be deleted.", { name: confirmDeleteList?.displayName })}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={async () => { if (!confirmDeleteList) return; const r = await dispatch(deleteTaskList(confirmDeleteList.id!)); if (deleteTaskList.fulfilled.match(r) && listId === confirmDeleteList.id) navigate("/tasks"); }}
        onClose={() => setConfirmDeleteList(null)}
      />
    </Box>
  );
};

export default TasksView;
