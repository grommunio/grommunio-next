// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Radio, RadioGroup, TextField, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DayOfWeek, PatternedRecurrence, WeekIndex } from "microsoft-graph";
import { useTypeSelector } from "../../../store";
import { dayjs, Dayjs } from "../dates";
import { WEEKDAYS, weekdayOf, weekdaysFrom, weekIndexOf, weekStartDay } from "../eventUtils";

// Dynamic translation keys (relativeDayName), picked up by scripts/extractTranslations.py:
// t("day")
// t("weekday")
// t("weekend day")

// Dynamic translation keys (WEEK_INDEX), picked up by scripts/extractTranslations.py:
// t("first")
// t("second")
// t("third")
// t("fourth")
// t("last")

type Frequency = "daily" | "weekly" | "monthly" | "yearly";

type RecurrenceEditorProps = {
  open: boolean;
  start: Dayjs;
  value: PatternedRecurrence | null | undefined;
  onChange: (recurrence: PatternedRecurrence | null) => void;
  onClose: () => void;
};

const clampNumber = (value: string, max: number) => Math.max(1, Math.min(max, parseInt(value) || 1));

// Outlook's day sets for relative patterns: "last weekday", "first day", ...
function relativeDayName(days: DayOfWeek[] | null | undefined, t: (k: string) => string): string {
  const set = days || [];
  if (set.length === 7) return t("day");
  if (set.length === 5 && !set.includes("saturday") && !set.includes("sunday")) return t("weekday");
  if (set.length === 2 && set.includes("saturday") && set.includes("sunday")) return t("weekend day");
  return dayjs().day(WEEKDAYS.indexOf(set[0] || "monday") + 1).format("dddd");
}

function describePattern(pattern: NonNullable<PatternedRecurrence["pattern"]>, t: (k: string, o?: any) => string): string {
  const interval = pattern.interval || 1;
  switch (pattern.type) {
  case "daily": return interval === 1 ? t("Every day") : t("Every {{n}} days", { n: interval });
  case "weekly": {
    const days = (pattern.daysOfWeek || []).map(d => dayjs().day(WEEKDAYS.indexOf(d) + 1).format("ddd")).join(", ");
    return interval === 1 ? t("Every week on {{days}}", { days }) : t("Every {{n}} weeks on {{days}}", { n: interval, days });
  }
  case "absoluteMonthly": return interval === 1 ? t("Every month on day {{day}}", { day: pattern.dayOfMonth }) : t("Every {{n}} months on day {{day}}", { n: interval, day: pattern.dayOfMonth });
  case "relativeMonthly": {
    const options = { n: interval, index: t(pattern.index || "first"), day: relativeDayName(pattern.daysOfWeek, t) };
    return interval === 1 ? t("Every month on the {{index}} {{day}}", options) : t("Every {{n}} months on the {{index}} {{day}}", options);
  }
  case "absoluteYearly": {
    const options = { n: interval, date: dayjs().month((pattern.month || 1) - 1).date(pattern.dayOfMonth || 1).format("D MMMM") };
    return interval === 1 ? t("Every year on {{date}}", options) : t("Every {{n}} years on {{date}}", options);
  }
  case "relativeYearly": {
    const options = { n: interval, index: t(pattern.index || "first"), day: relativeDayName(pattern.daysOfWeek, t), month: dayjs().month((pattern.month || 1) - 1).format("MMMM") };
    return interval === 1 ? t("Every year on the {{index}} {{day}} of {{month}}", options) : t("Every {{n}} years on the {{index}} {{day}} of {{month}}", options);
  }
  default: return t("Repeats");
  }
}

export function describeRecurrence(recurrence: PatternedRecurrence | null | undefined, t: (k: string, o?: any) => string): string {
  const pattern = recurrence?.pattern;
  if (!pattern) return t("Does not repeat");
  const text = describePattern(pattern, t);
  const range = recurrence?.range;
  // Graph fills the end date of open series with year 1
  if (range?.type === "endDate" && range.endDate && range.endDate > "1900") return `${text}, ${t("until {{date}}", { date: dayjs(range.endDate).format("LL") })}`;
  if (range?.type === "numbered" && range.numberOfOccurrences) return `${text}, ${range.numberOfOccurrences === 1 ? t("once") : t("{{n}} times", { n: range.numberOfOccurrences })}`;
  return text;
}

const RecurrenceEditor = ({ open, start, value, onChange, onClose }: RecurrenceEditorProps) => {
  const { t } = useTranslation();
  const weekStart = weekStartDay(useTypeSelector(state => state.calendar.prefs.weekStartsOn));
  const [frequency, setFrequency] = useState<Frequency>("weekly");
  const [interval, setInterval] = useState("1");
  const [days, setDays] = useState<DayOfWeek[]>([]);
  const [monthlyMode, setMonthlyMode] = useState<"absolute" | "relative">("absolute");
  const [endMode, setEndMode] = useState<"noEnd" | "endDate" | "numbered">("noEnd");
  const [endDate, setEndDate] = useState<Dayjs>(start.add(6, "month"));
  const [occurrences, setOccurrences] = useState("10");
  // The end date is still being typed
  const [endIncomplete, setEndIncomplete] = useState(false);

  const startWeekday = weekdayOf(start);
  const stored = value?.pattern?.type === "relativeMonthly" || value?.pattern?.type === "relativeYearly" ? value.pattern : undefined;
  // A day set such as "last weekday" cannot be derived from the start, it is kept as stored
  const daySet = stored && (stored.daysOfWeek?.length || 0) > 1 ? stored : undefined;
  const weekIndex: WeekIndex = daySet?.index || weekIndexOf(start, stored?.index === "last");
  const relativeDays: DayOfWeek[] = daySet?.daysOfWeek || [startWeekday];

  useEffect(() => {
    if (!open) return;
    const pattern = value?.pattern;
    const range = value?.range;
    // Defaults for the kinds of end the series does not have, from its current start
    setEndDate(start.add(6, "month"));
    setOccurrences("10");
    setEndIncomplete(false);
    if (!pattern) {
      setFrequency("weekly");
      setInterval("1");
      setDays([startWeekday]);
      setMonthlyMode("absolute");
      setEndMode("noEnd");
      return;
    }
    setInterval(String(pattern.interval || 1));
    setDays(pattern.daysOfWeek?.length ? pattern.daysOfWeek : [startWeekday]);
    if (pattern.type === "daily") setFrequency("daily");
    else if (pattern.type === "weekly") setFrequency("weekly");
    else if (pattern.type === "absoluteMonthly" || pattern.type === "relativeMonthly") { setFrequency("monthly"); setMonthlyMode(pattern.type === "absoluteMonthly" ? "absolute" : "relative"); }
    else { setFrequency("yearly"); setMonthlyMode(pattern.type === "absoluteYearly" ? "absolute" : "relative"); }
    if (range?.type === "endDate" && range.endDate) { setEndMode("endDate"); setEndDate(dayjs(range.endDate)); }
    else if (range?.type === "numbered") { setEndMode("numbered"); setOccurrences(String(range.numberOfOccurrences || 10)); }
    else setEndMode("noEnd");
  }, [open]);

  // An invalid date is what the picker reports while the field is partly typed
  const handleEndDate = (v: Dayjs | null) => {
    const valid = Boolean(v?.isValid());
    setEndIncomplete(!valid);
    if (v && valid) setEndDate(v);
  };

  const build = (): PatternedRecurrence => {
    // Decides which weeks "every 2 weeks" counts, so an existing series keeps its own
    const base = { interval: clampNumber(interval, 99), firstDayOfWeek: value?.pattern?.firstDayOfWeek || weekStart };
    let pattern: PatternedRecurrence["pattern"];
    switch (frequency) {
    case "daily": pattern = { ...base, type: "daily" }; break;
    case "weekly": pattern = { ...base, type: "weekly", daysOfWeek: days.length ? days : [startWeekday] }; break;
    case "monthly": pattern = monthlyMode === "absolute" ?
      { ...base, type: "absoluteMonthly", dayOfMonth: start.date() } :
      { ...base, type: "relativeMonthly", daysOfWeek: relativeDays, index: weekIndex }; break;
    default: pattern = monthlyMode === "absolute" ?
      { ...base, type: "absoluteYearly", dayOfMonth: start.date(), month: start.month() + 1 } :
      { ...base, type: "relativeYearly", daysOfWeek: relativeDays, index: weekIndex, month: start.month() + 1 };
    }
    const range: PatternedRecurrence["range"] = endMode === "endDate" ?
      { type: "endDate", startDate: start.format("YYYY-MM-DD"), endDate: endDate.format("YYYY-MM-DD") } :
      endMode === "numbered" ?
        { type: "numbered", startDate: start.format("YYYY-MM-DD"), numberOfOccurrences: clampNumber(occurrences, 999) } :
        { type: "noEnd", startDate: start.format("YYYY-MM-DD") };
    return { pattern, range };
  };

  const endInvalid = endMode === "endDate" && (endIncomplete || !endDate.isValid() || endDate.isBefore(start, "day"));

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Repeat")}</DialogTitle>
      <DialogContent>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 2 }}>
          <Typography variant="body2">{t("Every")}</Typography>
          <TextField type="number" size="small" value={interval} onChange={e => setInterval(e.target.value)} onBlur={() => setInterval(String(clampNumber(interval, 99)))} inputProps={{ min: 1, max: 99, "aria-label": t("Interval") }} sx={{ width: 72 }} />
          <TextField select size="small" value={frequency} onChange={e => setFrequency(e.target.value as Frequency)} sx={{ flex: 1 }} inputProps={{ "aria-label": t("Frequency") }}>
            <MenuItem value="daily">{t("day(s)")}</MenuItem>
            <MenuItem value="weekly">{t("week(s)")}</MenuItem>
            <MenuItem value="monthly">{t("month(s)")}</MenuItem>
            <MenuItem value="yearly">{t("year(s)")}</MenuItem>
          </TextField>
        </Box>
        {frequency === "weekly" && (
          <ToggleButtonGroup value={days} onChange={(_e, v: DayOfWeek[]) => v.length && setDays(v)} size="small" sx={{ mb: 2, flexWrap: "wrap" }} aria-label={t("Days of week")}>
            {weekdaysFrom(weekStart).map(d => <ToggleButton key={d} value={d} sx={{ width: 40 }}>{dayjs().day(WEEKDAYS.indexOf(d) + 1).format("dd")}</ToggleButton>)}
          </ToggleButtonGroup>
        )}
        {(frequency === "monthly" || frequency === "yearly") && (
          <RadioGroup value={monthlyMode} onChange={e => setMonthlyMode(e.target.value as "absolute" | "relative")} sx={{ mb: 2 }}>
            <FormControlLabel value="absolute" control={<Radio size="small" />} label={frequency === "monthly" ? t("On day {{day}}", { day: start.date() }) : t("On {{date}}", { date: start.format("D MMMM") })} />
            <FormControlLabel value="relative" control={<Radio size="small" />} label={t("On the {{index}} {{day}}", { index: t(weekIndex), day: relativeDayName(relativeDays, t) }) + (frequency === "yearly" ? ` ${t("of")} ${start.format("MMMM")}` : "")} />
          </RadioGroup>
        )}
        <Typography variant="subtitle2" gutterBottom>{t("Ends")}</Typography>
        <RadioGroup value={endMode} onChange={e => setEndMode(e.target.value as typeof endMode)}>
          <FormControlLabel value="noEnd" control={<Radio size="small" />} label={t("Never")} />
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <FormControlLabel value="endDate" control={<Radio size="small" />} label={t("On")} />
            <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
              <DatePicker value={endDate} onChange={handleEndDate} minDate={start} disabled={endMode !== "endDate"} slotProps={{ textField: { size: "small", sx: { flex: 1 } } }} />
            </LocalizationProvider>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <FormControlLabel value="numbered" control={<Radio size="small" />} label={t("After")} />
            <TextField type="number" size="small" value={occurrences} onChange={e => setOccurrences(e.target.value)} onBlur={() => setOccurrences(String(clampNumber(occurrences, 999)))} disabled={endMode !== "numbered"} inputProps={{ min: 1, max: 999, "aria-label": t("Number of occurrences") }} sx={{ width: 80 }} />
            <Typography variant="body2">{t("occurrences")}</Typography>
          </Box>
        </RadioGroup>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 2 }}>
          {describeRecurrence(build(), t)}
        </Typography>
      </DialogContent>
      <DialogActions>
        {value && <Button color="error" onClick={() => { onChange(null); onClose(); }} sx={{ mr: "auto" }}>{t("Remove recurrence")}</Button>}
        <Button onClick={onClose}>{t("Cancel")}</Button>
        <Button variant="contained" disabled={endInvalid} onClick={() => { onChange(build()); onClose(); }}>{t("Save")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default RecurrenceEditor;
