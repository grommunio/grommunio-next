// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Menu, MenuItem, Paper, Typography } from "@mui/material";
import { NotificationsOutlined } from "@mui/icons-material";
import { MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { SNOOZE_OPTIONS } from "../../../components/layout/reminders";
import { dayjs } from "../../calendar/dates";
import { timePattern } from "../../calendar/eventUtils";
import { loadTaskLists, loadTasks, updateTask } from "../tasksSlice";
import { dueTaskReminders, REMINDER_MAX_AGE, reminderValue, TaskReminder } from "../taskReminders";

const TICK = 30 * 1000;
const RELOAD = 10 * 60 * 1000;

// Only one instance may remind, should it ever be mounted twice
let owner: symbol | null = null;
const waiting = new Set<() => void>();

function useOwner(): boolean {
  const [owned, setOwned] = useState(false);
  useEffect(() => {
    const id = Symbol("reminders");
    const claim = () => {
      if (owner) return;
      owner = id;
      setOwned(true);
    };
    claim();
    waiting.add(claim);
    return () => {
      waiting.delete(claim);
      if (owner !== id) return;
      owner = null;
      waiting.forEach(retry => retry());
    };
  }, []);
  return owned;
}

const ActiveReminders = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const lists = useTypeSelector(state => state.tasks.lists);
  const tasks = useTypeSelector(state => state.tasks.tasks);
  const desktop = useTypeSelector(state => state.mail.prefs.reminderNotifications);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const [now, setNow] = useState(Date.now());
  const [snoozing, setSnoozing] = useState<{ anchor: HTMLElement; reminder: TaskReminder } | null>(null);
  const since = useRef(Date.now() - REMINDER_MAX_AGE);
  const notified = useRef(new Set<string>());
  const listsRef = useRef(lists);
  listsRef.current = lists;

  useEffect(() => {
    dispatch(loadTaskLists());
    const tick = setInterval(() => setNow(Date.now()), TICK);
    const reload = setInterval(() => listsRef.current.forEach(l => dispatch(loadTasks({ listId: l.id!, force: true }))), RELOAD);
    return () => {
      clearInterval(tick);
      clearInterval(reload);
    };
  }, []);

  useEffect(() => {
    lists.forEach(l => dispatch(loadTasks({ listId: l.id! })));
  }, [lists.length]);

  const due = useMemo(() => dueTaskReminders(tasks, now, since.current), [tasks, now]);

  const open = ({ listId, task }: TaskReminder) => navigate(`/tasks/${encodeURIComponent(listId)}/${encodeURIComponent(task.id!)}`);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    due.forEach(reminder => {
      const key = `${reminder.task.id}|${reminder.time}`;
      if (notified.current.has(key)) return;
      notified.current.add(key);
      if (!desktop || !("Notification" in window) || Notification.permission !== "granted" || document.visibilityState === "visible") return;
      const notification = new Notification(t("Task reminder"), { body: reminder.task.title || "", tag: `grommunio-next-task-${reminder.task.id}` });
      notification.onclick = () => {
        window.focus();
        openRef.current(reminder);
        notification.close();
      };
    });
  }, [due]);

  const dismiss = ({ listId, task }: TaskReminder) => dispatch(updateTask({ listId, task: { id: task.id, isReminderOn: false } }));
  const snooze = ({ listId, task }: TaskReminder, until: Date) => dispatch(updateTask({ listId, task: { id: task.id, reminderDateTime: reminderValue(until), isReminderOn: true } }));

  if (!due.length) return null;
  return (
    <Paper elevation={8} role="region" aria-label={t("Task reminders")} sx={{ position: "fixed", right: 16, bottom: 16, zIndex: "snackbar", width: 340, maxWidth: "calc(100vw - 32px)", maxHeight: "50vh", overflowY: "auto" }}>
      {due.map(reminder => {
        const time = dayjs(reminder.time);
        return (
          <Box key={reminder.task.id} role="alert" sx={{ px: 1.5, pt: 1, pb: 0.5, borderBottom: 1, borderColor: "divider", "&:last-of-type": { borderBottom: 0 } }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <NotificationsOutlined fontSize="small" color="primary" />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>{reminder.task.title}</Typography>
                <Typography variant="caption" color="text.secondary">{time.isSame(now, "day") ? time.format(timeFormat) : `${time.format("ddd, LL")} ${time.format(timeFormat)}`}</Typography>
              </Box>
            </Box>
            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.5 }}>
              <Button size="small" color="inherit" onClick={() => open(reminder)}>{t("Open")}</Button>
              <Button size="small" color="inherit" aria-haspopup="menu" onClick={(e: MouseEvent<HTMLElement>) => setSnoozing({ anchor: e.currentTarget, reminder })}>{t("Snooze")}</Button>
              <Button size="small" onClick={() => dismiss(reminder)}>{t("Dismiss")}</Button>
            </Box>
          </Box>
        );
      })}
      <Menu open={Boolean(snoozing)} anchorEl={snoozing?.anchor} onClose={() => setSnoozing(null)}>
        {SNOOZE_OPTIONS.map(option => (
          <MenuItem key={option.label} onClick={() => { if (snoozing) snooze(snoozing.reminder, option.until(Date.now())); setSnoozing(null); }}>
            {t(option.label)}
          </MenuItem>
        ))}
      </Menu>
    </Paper>
  );
};

// Pops up the reminders of open tasks, wherever in the app the user is
const TaskReminders = () => useOwner() ? <ActiveReminders /> : null;

export default TaskReminders;
