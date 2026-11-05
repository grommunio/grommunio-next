// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Chip, Collapse, Divider, Drawer, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Skeleton, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { Add, ErrorOutline, CalendarTodayOutlined, Check, CheckCircle, ChevronRight, DeleteOutline, DriveFileRenameOutline, ExpandMore, FlagOutlined, FormatListBulleted, HomeOutlined, MenuOpen, MoreHoriz, NotificationsOutlined, RadioButtonUnchecked, Repeat, Star, StarBorder, SwapVert, TaskAltOutlined, VisibilityOffOutlined, VisibilityOutlined } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import type { TodoTask, TodoTaskList } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { useGlobalSearch } from "../../../components/layout/SearchContext";
import useKeyboardShortcuts from "../../../hooks/useKeyboardShortcuts";
import EmptyState from "../../../components/common/EmptyState";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import TaskDetail from "./TaskDetail";
import { createTask, createTaskList, deleteTaskList, loadCompletedTasks, loadTaskLists, loadTasks, renameTaskList, setShowCompleted, setTaskSort, TaskSort, updateTask } from "../tasksSlice";
import { loadCategories } from "../../mail/mailSlice";
import { dayjs } from "../../calendar/dates";
import { taskDueDate } from "../taskDates";
import { presetColor } from "../../mail/categories";

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Creation date")
// t("Importance")
// t("Due date")
// t("Alphabetically")
const SORTS: Array<{ value: TaskSort; label: string }> = [
  { value: "default", label: "Creation date" },
  { value: "importance", label: "Importance" },
  { value: "dueDate", label: "Due date" },
  { value: "alphabetical", label: "Alphabetically" },
];

// t("Important")
// t("Planned")
const SMART_LISTS: Array<{ id: string; label: string; icon: typeof Star; match: (t: TodoTask) => boolean; defaults: () => Partial<TodoTask> }> = [
  { id: "important", label: "Important", icon: StarBorder, match: task => task.importance === "high", defaults: () => ({ importance: "high" }) },
  { id: "planned", label: "Planned", icon: CalendarTodayOutlined, match: task => Boolean(task.dueDateTime?.dateTime), defaults: () => ({ dueDateTime: { dateTime: dayjs().format("YYYY-MM-DD") + "T00:00:00", timeZone: "UTC" } }) },
];

// Reloads on list switch and on return to the window skip anything fresher
const SWITCH_MAX_AGE = 30 * 1000;
const FOCUS_MAX_AGE = 60 * 1000;

const isUserList = (list: TodoTaskList) => !list.wellknownListName || list.wellknownListName === "none";

function sortTasks(tasks: TodoTask[], sort: TaskSort): TodoTask[] {
  const copy = [...tasks];
  switch (sort) {
  case "importance": return copy.sort((a, b) => Number(b.importance === "high") - Number(a.importance === "high"));
  case "dueDate": return copy.sort((a, b) => (taskDueDate(a.dueDateTime) || "9999").localeCompare(taskDueDate(b.dueDateTime) || "9999"));
  case "alphabetical": return copy.sort((a, b) => (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" }));
  default: return copy.sort((a, b) => (b.createdDateTime || "").localeCompare(a.createdDateTime || ""));
  }
}

function moveOptionFocus(e: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const options = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
  if (!options.length) return;
  e.preventDefault();
  const current = options.findIndex(o => o.contains(document.activeElement));
  const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1
    : Math.max(0, Math.min(options.length - 1, current + (e.key === "ArrowDown" ? 1 : -1)));
  options[next]?.focus();
}

function dueLabel(task: TodoTask, t: (k: string, o?: any) => string): { text: string; overdue: boolean } | null {
  const date = taskDueDate(task.dueDateTime);
  if (!date) return null;
  const due = dayjs(date).startOf("day");
  const today = dayjs().startOf("day");
  const overdue = due.isBefore(today) && task.status !== "completed";
  if (due.isSame(today)) return { text: t("Today"), overdue: false };
  if (due.isSame(today.add(1, "day"))) return { text: t("Tomorrow"), overdue: false };
  if (due.isSame(today.subtract(1, "day"))) return { text: t("Yesterday"), overdue };
  return { text: due.format(due.isSame(today, "year") ? "ddd, D MMM" : "LL"), overdue };
}

const TasksView = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const params = useParams<{ listId?: string; taskId?: string }>();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const { lists, listsLoaded, listsError, tasks, loading, loaded, completedLoaded, completedLoading, completedNext, errors, sort, showCompleted } = useTypeSelector(state => state.tasks);
  const categories = useTypeSelector(state => state.mail.categories);
  const [search, setSearch] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  const [listMenu, setListMenu] = useState<{ anchor: { top: number; left: number }; list: TodoTaskList; header?: boolean } | null>(null);
  // header: renamed in the title above the tasks instead of the list pane
  const [editingList, setEditingList] = useState<{ id?: string; value: string; header?: boolean } | null>(null);
  const [confirmDeleteList, setConfirmDeleteList] = useState<TodoTaskList | null>(null);
  const [completedOpen, setCompletedOpen] = useState(true);
  const [listsVisible, setListsVisible] = useState(true);
  // Mobile: the list pane opens as a drawer
  const [listDrawer, setListDrawer] = useState(false);

  const listId = params.listId ? decodeURIComponent(params.listId) : undefined;
  const taskId = params.taskId ? decodeURIComponent(params.taskId) : undefined;
  const list = lists.find(l => l.id === listId);
  const smart = SMART_LISTS.find(s => s.id === listId);
  const defaultListId = (lists.find(l => l.wellknownListName === "defaultList") || lists[0])?.id;

  // Smart lists span all lists, remember where each task lives
  const ownerOf = useMemo(() => {
    const map = new Map<string, string>();
    Object.entries(tasks).forEach(([lid, items]) => items.forEach(task => task.id && map.set(task.id, lid)));
    return map;
  }, [tasks]);
  const listTasks = useMemo(() => {
    if (!smart) return (listId && tasks[listId]) || [];
    return lists.flatMap(l => (tasks[l.id!] || []).filter(smart.match));
  }, [smart, listId, tasks, lists]);
  const realListId = (task?: TodoTask) => (smart ? (task?.id && ownerOf.get(task.id)) : listId) || undefined;
  const selectedTask = listTasks.find(t => t.id === taskId);
  const listLoading = smart ? lists.some(l => loading[l.id!]) && !lists.every(l => loaded[l.id!]) : Boolean(listId && loading[listId] && !loaded[listId]);
  const listLoaded = smart ? listsLoaded && lists.every(l => loaded[l.id!] || errors[l.id!]) : Boolean(listId && loaded[listId]);
  const listError = Boolean(listsError || (listId && !smart && errors[listId]));
  // Smart lists only show what is still open
  const wantCompleted = Boolean(listId) && !smart && showCompleted && completedOpen;
  // A task from the URL is only gone once everything it could be in has arrived
  const taskMissing = Boolean(taskId) && !selectedTask && listLoaded && (!wantCompleted || completedLoaded[listId!] !== undefined);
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

  useEffect(() => {
    if (listsLoaded && !listId) {
      const def = lists.find(l => l.wellknownListName === "defaultList") || lists[0];
      if (def?.id) navigate(`/tasks/${encodeURIComponent(def.id)}`, { replace: true });
    }
  }, [listsLoaded, listId, lists.length]);

  useEffect(() => {
    if (listId && !smart) reload([listId], SWITCH_MAX_AGE);
  }, [listId, smart]);

  // The open tasks of all lists feed the counters and the smart lists
  useEffect(() => {
    reload(lists.map(l => l.id!), SWITCH_MAX_AGE);
  }, [lists.length]);

  useEffect(() => {
    if (listId && wantCompleted) dispatch(loadCompletedTasks({ listId }));
  }, [listId, wantCompleted]);

  useEffect(() => {
    if (taskMissing && listId) navigate(`/tasks/${encodeURIComponent(listId)}`, { replace: true });
  }, [taskMissing, listId]);

  useEffect(() => { setListDrawer(false); }, [listId]);

  useGlobalSearch(t("Search tasks"), q => setSearch(q.toLowerCase()), () => setSearch(""));

  const filtered = useMemo(() => {
    const items = search ? listTasks.filter(x => (x.title || "").toLowerCase().includes(search) || (x.body?.content || "").toLowerCase().includes(search)) : listTasks;
    return { open: sortTasks(items.filter(x => x.status !== "completed"), sort), done: sortTasks(items.filter(x => x.status === "completed"), "default") };
  }, [listTasks, search, sort]);

  const handleAdd = async () => {
    const title = newTitle.trim();
    const target = smart ? defaultListId : listId;
    if (!title || !target) return;
    setNewTitle("");
    await dispatch(createTask({ listId: target, task: { title, ...(smart?.defaults() || {}) } }));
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
    setListsVisible(true);
    if (isMobile) setListDrawer(true);
  };

  const openListMenu = (target: HTMLElement, l: TodoTaskList, header?: boolean) => {
    const rect = target.getBoundingClientRect();
    setListMenu({ anchor: { top: rect.bottom, left: rect.left }, list: l, header });
  };

  useKeyboardShortcuts([
    { key: "n", handler: () => document.getElementById("new-task-input")?.focus() },
    { key: "Escape", handler: () => { if (taskId && listId) navigate(`/tasks/${encodeURIComponent(listId)}`); } },
  ]);

  const listIcon = (l: TodoTaskList) => l.wellknownListName === "defaultList" ? <HomeOutlined fontSize="small" /> : l.wellknownListName === "flaggedEmails" ? <FlagOutlined fontSize="small" /> : <FormatListBulleted fontSize="small" />;
  const listName = (l: TodoTaskList) => l.wellknownListName === "defaultList" ? t("Tasks") : l.wellknownListName === "flaggedEmails" ? t("Flagged email") : l.displayName || "";

  const openTask = (task: TodoTask) => listId && navigate(`/tasks/${encodeURIComponent(listId)}/${encodeURIComponent(task.id!)}`);
  const visibleTasks = [...filtered.open, ...(showCompleted && completedOpen ? filtered.done : [])];
  const focusId = visibleTasks.find(x => x.id === taskId)?.id || visibleTasks[0]?.id;

  const renderTask = (task: TodoTask) => {
    const completed = task.status === "completed";
    const due = dueLabel(task, t);
    const steps = task.checklistItems || [];
    const active = task.id === taskId;
    return (
      <Box
        key={task.id}
        role="option"
        aria-selected={active}
        tabIndex={task.id === focusId ? 0 : -1}
        onClick={() => openTask(task)}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openTask(task); } }}
        sx={{ "&:focus-visible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 }, display: "flex", alignItems: "center", gap: 0.5, px: 1, py: 0.5, mb: 0.5, borderRadius: 1.5, cursor: "pointer", bgcolor: active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.08)" : "primary.main" + "14") : "background.paper", border: 1, borderColor: active ? "primary.main" : "divider", "&:hover": { bgcolor: active ? undefined : "action.hover" } }}
      >
        <Checkbox icon={<RadioButtonUnchecked />} checkedIcon={<CheckCircle />} checked={completed} onClick={toggleComplete(task)} inputProps={{ "aria-label": t("Mark as completed") }} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap sx={{ textDecoration: completed ? "line-through" : "none", color: completed ? "text.secondary" : "text.primary" }}>{task.title}</Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", fontSize: 12, flexWrap: "wrap" }}>
            {steps.length > 0 && <span>{t("{{done}} of {{total}}", { done: steps.filter(s => s.isChecked).length, total: steps.length })}</span>}
            {due && <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, color: due.overdue ? "error.main" : "inherit" }}><CalendarTodayOutlined sx={{ fontSize: 13 }} />{due.text}</Box>}
            {task.isReminderOn && <NotificationsOutlined sx={{ fontSize: 14 }} />}
            {task.recurrence && <Repeat sx={{ fontSize: 14 }} />}
            {task.categories?.map(c => <Chip key={c} size="small" label={c} sx={{ height: 18, fontSize: 11 }} icon={<Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: presetColor(categories.find(x => x.displayName === c)?.color), ml: 0.75 }} />} />)}
          </Box>
        </Box>
        <IconButton size="small" onClick={toggleImportant(task)} aria-label={t("Important")} aria-pressed={task.importance === "high"}>
          {task.importance === "high" ? <Star color="primary" fontSize="small" /> : <StarBorder fontSize="small" />}
        </IconButton>
      </Box>
    );
  };

  const moreCompleted = wantCompleted && Boolean(completedNext[listId!]);
  const goList = (id: string) => { navigate(`/tasks/${encodeURIComponent(id)}`); setListDrawer(false); };
  const listPane = (
    <Box sx={{ width: isMobile ? "100%" : 240, height: isMobile ? "100%" : undefined, flexShrink: 0, borderRight: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.paper", py: 1, display: "flex", flexDirection: "column", overflowY: "auto" }} role="navigation" aria-label={t("Task lists")}>
      {SMART_LISTS.map(sl => {
        const active = sl.id === listId;
        const count = lists.reduce((sum, l) => sum + (tasks[l.id!] || []).filter(x => x.status !== "completed" && sl.match(x)).length, 0);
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
            sx={{ display: "flex", alignItems: "center", gap: 1, height: 34, mx: 1, px: 1.5, borderRadius: 1.5, cursor: "pointer", color: active ? "primary.main" : "text.primary", bgcolor: active ? (theme.palette.mode === "dark" ? "rgba(255,255,255,0.1)" : "primary.main" + "1a") : "transparent", "&:hover": { bgcolor: active ? undefined : "action.hover" }, "&:hover .list-more, &:focus-within .list-more": { opacity: 1 } }}>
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
        <Tooltip title={t("Toggle lists")}><IconButton size="small" onClick={() => isMobile ? setListDrawer(true) : setListsVisible(!listsVisible)} aria-label={t("Toggle lists")}><MenuOpen /></IconButton></Tooltip>
        <Button variant="contained" startIcon={<Add />} onClick={newList} sx={{ mx: 1 }}>{t("New list")}</Button>
        <Box sx={{ flex: 1 }} />
        <Tooltip title={showCompleted ? t("Hide completed tasks") : t("Show completed tasks")}>
          <IconButton size="small" onClick={() => dispatch(setShowCompleted(!showCompleted))} aria-label={showCompleted ? t("Hide completed tasks") : t("Show completed tasks")}>{showCompleted ? <VisibilityOutlined /> : <VisibilityOffOutlined />}</IconButton>
        </Tooltip>
        <Button size="small" color="inherit" startIcon={<SwapVert />} onClick={e => setSortAnchor(e.currentTarget)}>{t(SORTS.find(s => s.value === sort)?.label || "Sort")}</Button>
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
                {list?.wellknownListName !== "flaggedEmails" && (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, py: 0.5, mb: 2, borderRadius: 1.5, bgcolor: "background.paper", border: 1, borderColor: "divider" }}>
                    <Add color="primary" />
                    <InputBase id="new-task-input" fullWidth disabled={!list && !smart} placeholder={t("Add a task")} value={newTitle} onChange={e => setNewTitle(e.target.value)} onKeyDown={e => { if (e.key === "Enter") handleAdd(); }} inputProps={{ "aria-label": t("Add a task") }} />
                    <Button size="small" onClick={handleAdd} disabled={!newTitle.trim()}>{t("Add")}</Button>
                  </Box>
                )}
              </Box>
            )}
            <Box sx={{ flex: 1, overflowY: "auto", px: 2, pb: 2 }} role="listbox" aria-label={t("Tasks")} onKeyDown={moveOptionFocus}>
              {listLoading && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} variant="rounded" height={52} sx={{ mb: 0.5 }} />)}
              {listId && !smart && errors[listId] && !loading[listId] && (
                <EmptyState icon={<ErrorOutline />} title={t("Could not load tasks")} description={errors[listId]} action={<Button variant="outlined" onClick={() => dispatch(loadTasks({ listId, force: true }))}>{t("Retry")}</Button>} />
              )}
              {!listId && listsError && (
                <EmptyState icon={<ErrorOutline />} title={t("Could not load task lists")} description={listsError} action={<Button variant="outlined" onClick={() => dispatch(loadTaskLists())}>{t("Retry")}</Button>} />
              )}
              {listLoaded && !(listId && errors[listId]) && filtered.open.length === 0 && filtered.done.length === 0 && (
                <EmptyState icon={<TaskAltOutlined />} title={search ? t("No results") : t("No tasks")} description={search ? undefined : t("Add a task above to get started.")} />
              )}
              {filtered.open.map(renderTask)}
              {showCompleted && filtered.done.length > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Button size="small" color="inherit" onClick={() => setCompletedOpen(!completedOpen)} startIcon={completedOpen ? <ExpandMore /> : <ChevronRight />} sx={{ mb: 0.5 }}>{t("Completed")} ({filtered.done.length}{moreCompleted ? "+" : ""})</Button>
                  <Collapse in={completedOpen}>
                    {filtered.done.map(renderTask)}
                    {moreCompleted && <Button size="small" disabled={Boolean(completedLoading[listId!])} onClick={() => dispatch(loadCompletedTasks({ listId: listId!, more: true }))}>{t("Load more")}</Button>}
                  </Collapse>
                </Box>
              )}
              {!listId && listsLoaded && lists.length === 0 && <EmptyState icon={<TaskAltOutlined />} title={t("No task lists")} />}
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
      <Menu open={Boolean(listMenu)} onClose={() => setListMenu(null)} anchorReference="anchorPosition" anchorPosition={listMenu?.anchor} MenuListProps={{ dense: true }}>
        <MenuItem onClick={() => { setEditingList({ id: listMenu!.list.id!, value: listMenu!.list.displayName || "", header: listMenu!.header || (!isMobile && !listsVisible) }); setListMenu(null); }}><ListItemIcon><DriveFileRenameOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Rename")}</ListItemText></MenuItem>
        <MenuItem onClick={() => { setConfirmDeleteList(listMenu!.list); setListMenu(null); }}><ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon><ListItemText>{t("Delete list")}</ListItemText></MenuItem>
      </Menu>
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
