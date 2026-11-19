// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Reminder } from "microsoft-graph";
import { dismissReminder, getReminderView, snoozeReminder } from "../api/reminders";
import { dayjs, graphDateToDate } from "../features/calendar/dates";
import { timePattern } from "../features/calendar/eventUtils";
import { pushAlert } from "../features/alerts/alertsSlice";
import { useTypeDispatch, useTypeSelector } from "../store";
import { dueReminders, isCurrent, nextFireTime, reminderKey } from "../components/layout/reminders";

const POLL_INTERVAL = 2 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err);

// Event reminders, available in every module
export default function useReminders(onOpen: (reminder: Reminder) => void) {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const desktop = useTypeSelector(state => state.mail.prefs.reminderNotifications);
  const eventChanges = useTypeSelector(state => state.calendar.changes);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const announced = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const time = Date.now();
      // Yesterday's are still worth a look, later ones come with the next polls
      setReminders(await getReminderView(new Date(time - DAY), new Date(time + DAY)));
    } catch {
      // Polling, the next round tries again
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_INTERVAL);
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  // A saved or deleted event may have brought or taken a reminder
  useEffect(() => {
    if (eventChanges) load();
  }, [eventChanges, load]);

  // Between two polls the list changes when the next reminder fires
  useEffect(() => {
    const next = nextFireTime(reminders, now);
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 500);
    return () => clearTimeout(timer);
  }, [reminders, now]);

  const due = useMemo(() => dueReminders(reminders, now), [reminders, now]);

  useEffect(() => {
    const fresh = due.filter(reminder => !announced.current.has(reminderKey(reminder)));
    fresh.forEach(reminder => announced.current.add(reminderKey(reminder)));
    for (const reminder of fresh.filter(r => isCurrent(r, now))) {
      const subject = reminder.eventSubject || t("(No subject)");
      const time = dayjs(graphDateToDate(reminder.eventStartTime)).format(timeFormat);
      if (desktop && "Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
        const body = reminder.eventLocation?.displayName ? `${time} · ${reminder.eventLocation.displayName}` : time;
        const notification = new Notification(subject, { body, tag: `grommunio-next-reminder-${reminder.eventId}` });
        notification.onclick = () => {
          window.focus();
          onOpen(reminder);
          notification.close();
        };
      } else {
        // t("Reminder: {{subject}} ({{time}})")
        dispatch(pushAlert({ message: "Reminder: {{subject}} ({{time}})", params: { subject, time }, severity: "info", duration: 10000 }));
      }
    }
  }, [due]);

  const drop = (list: Reminder[]) => {
    const keys = new Set(list.map(reminderKey));
    setReminders(current => current.filter(reminder => !keys.has(reminderKey(reminder))));
  };

  const change = async (list: Reminder[], action: (eventId: string) => Promise<void>) => {
    drop(list);
    const results = await Promise.allSettled(list.filter(reminder => reminder.eventId).map(reminder => action(reminder.eventId!)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed) dispatch(pushAlert({ message: errorMessage(failed.reason), severity: "error" }));
    // Brings back what could not be changed and picks up the snoozed times
    load();
  };

  const dismiss = (list: Reminder[]) => change(list, dismissReminder);
  const snooze = (reminder: Reminder, until: Date) => change([reminder], eventId => snoozeReminder(eventId, until));

  return { due, now, dismiss, snooze };
}
