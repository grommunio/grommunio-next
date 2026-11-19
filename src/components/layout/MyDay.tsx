// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, CircularProgress, Drawer, IconButton, InputBase, List, ListItem, ListItemButton, Tooltip, Typography } from "@mui/material";
import { Add, CheckCircle, Close, RadioButtonUnchecked } from "@mui/icons-material";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { Event, TodoTask } from "microsoft-graph";
import { getCalendarView } from "../../api/calendar";
import { browserTimeZone, dayjs, graphEventRange } from "../../features/calendar/dates";
import { timePattern } from "../../features/calendar/eventUtils";
import { taskDueDate } from "../../features/tasks/taskDates";
import { createTask, loadTaskLists, loadTasks, updateTask } from "../../features/tasks/tasksSlice";
import { useTypeDispatch, useTypeSelector } from "../../store";

const MAX_TASKS = 20;

// Open tasks, the ones with the earliest due date first
export function myDayTasks(tasks: TodoTask[], limit = MAX_TASKS): TodoTask[] {
  const due = (task: TodoTask) => taskDueDate(task.dueDateTime) || "9999";
  return tasks.filter(task => task.status !== "completed").sort((a, b) => due(a).localeCompare(due(b))).slice(0, limit);
}

const Heading = ({ children }: { children: string }) => (
  <Typography variant="overline" color="text.secondary" sx={{ display: "block", px: 2, pt: 2, lineHeight: 2 }}>{children}</Typography>
);

const Hint = ({ children }: { children: string }) => (
  <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>{children}</Typography>
);

const MyDay = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const [events, setEvents] = useState<Event[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState("");
  const lists = useTypeSelector(state => state.tasks.lists);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const listId = (lists.find(list => list.wellknownListName === "defaultList") || lists[0])?.id;
  const tasks = useTypeSelector(state => listId ? state.tasks.tasks[listId] : undefined);
  const tasksLoaded = useTypeSelector(state => listId ? Boolean(state.tasks.loaded[listId]) : state.tasks.listsLoaded);
  const tasksFailed = useTypeSelector(state => Boolean(state.tasks.listsError || (listId && state.tasks.errors[listId])));
  const today = dayjs().startOf("day");
  const day = today.format("YYYY-MM-DD");

  const loadEvents = useCallback(() => {
    const start = dayjs(day);
    setFailed(false);
    return getCalendarView(undefined, start.toISOString(), start.add(1, "day").toISOString(), browserTimeZone());
  }, [day]);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    loadEvents().then(list => { if (!stale) setEvents(list); }).catch(() => { if (!stale) setFailed(true); });
    dispatch(loadTaskLists());
    return () => { stale = true; };
  }, [open, loadEvents]);

  useEffect(() => {
    if (open && listId) dispatch(loadTasks({ listId }));
  }, [open, listId]);

  const openTasks = useMemo(() => myDayTasks(tasks || []), [tasks]);

  const go = (path: string) => {
    onClose();
    navigate(path);
  };

  const addTask = (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text || !listId) return;
    dispatch(createTask({ listId, task: { title: text } }));
    setTitle("");
  };

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{ "aria-label": t("My Day"), sx: { width: { xs: "100%", sm: 360 } } }}
    >
      <Box sx={{ display: "flex", alignItems: "center", pl: 2, pr: 1, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 600, lineHeight: 1.3 }}>{t("My Day")}</Typography>
          <Typography variant="caption" color="text.secondary">{today.format("dddd, LL")}</Typography>
        </Box>
        <Tooltip title={t("Close")}>
          <IconButton onClick={onClose} aria-label={t("Close")}><Close /></IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ flex: 1, overflowY: "auto", pb: 2 }}>
        <Heading>{t("Calendar")}</Heading>
        {failed ? (
          <Box sx={{ display: "flex", alignItems: "center", pr: 1 }}>
            <Box sx={{ flex: 1 }}><Hint>{t("The events could not be loaded.")}</Hint></Box>
            <Button size="small" onClick={() => loadEvents().then(setEvents).catch(() => setFailed(true))}>{t("Try again")}</Button>
          </Box>
        ) : events === null ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}><CircularProgress size={24} /></Box>
        ) : events.length === 0 ? (
          <Hint>{t("Nothing planned for today")}</Hint>
        ) : (
          <List disablePadding>
            {events.map(event => {
              const { start, end } = graphEventRange(event);
              return (
                <ListItem key={event.id} disablePadding>
                  <ListItemButton onClick={() => go(`/calendar/day/${day}`)} sx={{ gap: 1.5, alignItems: "flex-start", opacity: event.isCancelled ? 0.6 : 1 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ width: 72, flexShrink: 0, pt: 0.25 }}>
                      {event.isAllDay ? t("All day") : <>{dayjs(start).format(timeFormat)}<br />{dayjs(end).format(timeFormat)}</>}
                    </Typography>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" noWrap sx={{ fontWeight: 500, textDecoration: event.isCancelled ? "line-through" : undefined }}>{event.subject || t("(No subject)")}</Typography>
                      {event.location?.displayName && <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{event.location.displayName}</Typography>}
                    </Box>
                  </ListItemButton>
                </ListItem>
              );
            })}
          </List>
        )}
        <Heading>{t("Tasks")}</Heading>
        {listId && (
          <Box component="form" onSubmit={addTask} sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.5 }}>
            <Add fontSize="small" color="action" />
            <InputBase value={title} onChange={e => setTitle(e.target.value)} placeholder={t("Add a task")} inputProps={{ "aria-label": t("Add a task"), maxLength: 255 }} sx={{ flex: 1, fontSize: 14 }} />
          </Box>
        )}
        {tasksFailed && !tasks ? (
          <Hint>{t("The tasks could not be loaded.")}</Hint>
        ) : !tasksLoaded ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}><CircularProgress size={24} /></Box>
        ) : openTasks.length === 0 ? (
          <Hint>{t("No open tasks")}</Hint>
        ) : (
          <List disablePadding>
            {openTasks.map(task => {
              const due = taskDueDate(task.dueDateTime);
              const overdue = Boolean(due && due < day);
              return (
                <ListItem key={task.id} disablePadding>
                  <Checkbox
                    icon={<RadioButtonUnchecked />}
                    checkedIcon={<CheckCircle />}
                    checked={false}
                    onChange={() => dispatch(updateTask({ listId: listId!, task: { id: task.id, status: "completed" } }))}
                    inputProps={{ "aria-label": t("Mark as completed") }}
                    sx={{ ml: 0.5 }}
                  />
                  <ListItemButton onClick={() => go(`/tasks/${encodeURIComponent(listId!)}/${encodeURIComponent(task.id!)}`)} sx={{ pl: 0.5, flexDirection: "column", alignItems: "stretch" }}>
                    <Typography variant="body2" noWrap>{task.title}</Typography>
                    {due && (
                      <Typography variant="caption" color={overdue ? "error" : "text.secondary"}>
                        {due === day ? t("Today") : dayjs(due).format("ddd, LL")}
                      </Typography>
                    )}
                  </ListItemButton>
                </ListItem>
              );
            })}
          </List>
        )}
      </Box>
    </Drawer>
  );
};

export default MyDay;
