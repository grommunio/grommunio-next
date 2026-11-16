// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, FormControlLabel, MenuItem, Switch, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DayOfWeek } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { updateCalendarPrefs } from "../../calendar/calendarSlice";
import { saveWorkingHours } from "../settingsSlice";
import { REMINDER_OPTIONS } from "../../../constants";
import { dayjs } from "../../calendar/dates";
import { MailboxSettingsStatus, Section, useMailboxSettingsReady } from "./GeneralSettings";
import { buildWorkingHours, parseTimeOfDay, timeChoices } from "../workingHours";
import { useUnsavedChanges } from "./UnsavedChanges";

const DAYS: DayOfWeek[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_INDEX: Record<DayOfWeek, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
// 23:59
const DAY_END = 24 * 60 - 1;

const timeLabel = (minutes: number) => dayjs().startOf("day").add(minutes, "minute").format("LT");

export const CalendarSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const prefs = useTypeSelector(state => state.calendar.prefs);
  const workingHours = useTypeSelector(state => state.settings.mailboxSettings.workingHours);
  const mailboxTimeZone = useTypeSelector(state => state.settings.mailboxSettings.timeZone);
  const ready = useMailboxSettingsReady();
  const [days, setDays] = useState<DayOfWeek[]>(() => workingHours?.daysOfWeek?.length ? workingHours.daysOfWeek : prefs.workDays.map(d => DAYS[(d + 6) % 7]));
  // Minutes after midnight. The local preferences only know whole hours, so prefer the mailbox value
  const [start, setStart] = useState(() => parseTimeOfDay(workingHours?.startTime) ?? prefs.workDayStart * 60);
  const [end, setEnd] = useState(() => parseTimeOfDay(workingHours?.endTime) ?? Math.min(prefs.workDayEnd * 60, DAY_END));
  const [edited, setEdited] = useState(false);

  // Mailbox working hours win over the local defaults
  useEffect(() => {
    if (!workingHours) return;
    if (workingHours.daysOfWeek?.length) setDays(workingHours.daysOfWeek);
    const s = parseTimeOfDay(workingHours.startTime);
    const e = parseTimeOfDay(workingHours.endTime);
    if (s !== null) setStart(s);
    if (e !== null) setEnd(e);
    setEdited(false);
  }, [workingHours]);

  const validHours = end > start;

  const changeStart = (value: number) => {
    setEdited(true);
    setStart(value);
    // The end must stay after the start
    if (end <= value) setEnd(Math.min(value + 60, DAY_END));
  };

  const saveHours = async () => {
    if (!ready || !validHours) return false;
    const result = await dispatch(saveWorkingHours(buildWorkingHours(workingHours, days, start, end, mailboxTimeZone)));
    if (!saveWorkingHours.fulfilled.match(result)) return false;
    setEdited(false);
    return true;
  };
  useUnsavedChanges(edited, saveHours);

  return <>
    <Section title={t("Calendar appearance")}>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 2, maxWidth: 480 }}>
        <TextField select label={t("First day of the week")} value={prefs.weekStartsOn} onChange={e => dispatch(updateCalendarPrefs({ weekStartsOn: Number(e.target.value) as 0 | 1 | 6 }))}>
          <MenuItem value={1}>{dayjs().day(1).format("dddd")}</MenuItem>
          <MenuItem value={0}>{dayjs().day(0).format("dddd")}</MenuItem>
          <MenuItem value={6}>{dayjs().day(6).format("dddd")}</MenuItem>
        </TextField>
        <TextField select label={t("Time scale")} value={prefs.timeStep} onChange={e => dispatch(updateCalendarPrefs({ timeStep: Number(e.target.value) as 15 | 30 | 60 }))}>
          <MenuItem value={15}>15 {t("minutes")}</MenuItem><MenuItem value={30}>30 {t("minutes")}</MenuItem><MenuItem value={60}>60 {t("minutes")}</MenuItem>
        </TextField>
        <FormControlLabel control={<Switch checked={prefs.showWeekNumbers} onChange={e => dispatch(updateCalendarPrefs({ showWeekNumbers: e.target.checked }))} />} label={t("Show week numbers")} />
      </Box>
    </Section>
    <Section title={t("Working hours")} description={t("Hours outside your working time are shaded in the calendar. The setting is also stored in your mailbox so others see when you are available.")}>
      <MailboxSettingsStatus />
      <ToggleButtonGroup value={days} onChange={(_e, v: DayOfWeek[]) => { if (v.length) { setDays(v); setEdited(true); } }} size="small" sx={{ mb: 2, flexWrap: "wrap" }} aria-label={t("Work days")}>
        {DAYS.map(d => <ToggleButton key={d} value={d} sx={{ width: 48 }}>{dayjs().day(DAY_INDEX[d]).format("dd")}</ToggleButton>)}
      </ToggleButtonGroup>
      <Box sx={{ display: "flex", gap: 2, alignItems: "center", mb: 2 }}>
        <TextField select label={t("Start time")} value={start} onChange={e => changeStart(Number(e.target.value))} sx={{ width: 140 }}>
          {timeChoices(0, DAY_END - 29, [start]).map(m => <MenuItem key={m} value={m}>{timeLabel(m)}</MenuItem>)}
        </TextField>
        <Typography color="text.secondary">–</Typography>
        <TextField select label={t("End time")} value={end} onChange={e => { setEnd(Number(e.target.value)); setEdited(true); }} sx={{ width: 140 }}>
          {timeChoices(start + 30, DAY_END, [end, DAY_END]).map(m => <MenuItem key={m} value={m}>{timeLabel(m)}</MenuItem>)}
        </TextField>
      </Box>
      <Button variant="contained" onClick={saveHours} disabled={!ready || !validHours || !edited}>{t("Save")}</Button>
    </Section>
    <Section title={t("Events")}>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 2, maxWidth: 480 }}>
        <TextField select label={t("Default reminder")} value={prefs.defaultReminder} onChange={e => dispatch(updateCalendarPrefs({ defaultReminder: Number(e.target.value) }))}>
          {REMINDER_OPTIONS.map(o => <MenuItem key={o.value} value={o.value}>{t(o.label)}</MenuItem>)}
        </TextField>
        <TextField select label={t("Default duration")} value={prefs.defaultDuration} onChange={e => dispatch(updateCalendarPrefs({ defaultDuration: Number(e.target.value) }))}>
          {[15, 30, 45, 60, 90, 120].map(m => <MenuItem key={m} value={m}>{m} {t("minutes")}</MenuItem>)}
        </TextField>
      </Box>
    </Section>
  </>;
};
