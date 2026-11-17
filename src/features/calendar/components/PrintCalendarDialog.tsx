// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, TextField, Typography } from "@mui/material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { useTheme } from "@mui/material/styles";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { calendarColor, loadSearchEvents, toCalendarEvents } from "../calendarSlice";
import { dayjs, Dayjs, formatDayRange } from "../dates";
import { buildCalendarPrintDocument, printDays } from "../print";
import { printHtml } from "../../mail/utils";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";

type PrintLayout = "view" | "agenda" | "detailed";

type PrintCalendarDialogProps = {
  // First and last day on screen
  shown: { start: Date; end: Date };
  timeFormat: string;
  onClose: () => void;
};

const LAYOUTS: Array<{ value: PrintLayout; label: string }> = [
  { value: "view", label: "Current view" },
  { value: "agenda", label: "Agenda" },
  { value: "detailed", label: "Detailed agenda" },
];
// t("Current view")
// t("Detailed agenda")

const MAX_DAYS = 366;

const PrintCalendarDialog = ({ shown, timeFormat, onClose }: PrintCalendarDialogProps) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const titleId = useId();
  const allCalendars = useTypeSelector(state => state.calendar.calendars);
  const visible = useTypeSelector(state => state.calendar.visibleCalendarIds);
  const calendars = allCalendars.filter(c => visible.includes(c.id!));
  const [layout, setLayout] = useState<PrintLayout>("view");
  const [from, setFrom] = useState<Dayjs>(dayjs(shown.start).startOf("day"));
  const [to, setTo] = useState<Dayjs>(dayjs(shown.end).startOf("day"));
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const asShown = layout === "view";
  const selected = calendars.filter(c => !excluded.includes(c.id!)).map(c => c.id!);
  const rangeInvalid = !from.isValid() || !to.isValid() || to.isBefore(from, "day") || to.diff(from, "day") >= MAX_DAYS;

  const print = async () => {
    if (asShown) {
      onClose();
      // The dialog has to be gone from the page first
      setTimeout(() => window.print(), 0);
      return;
    }
    setBusy(true);
    const result = await dispatch(loadSearchEvents({ start: from.toISOString(), end: to.add(1, "day").toISOString() }));
    setBusy(false);
    if (!loadSearchEvents.fulfilled.match(result)) {
      dispatch(pushAlertStack({ message: "The calendar could not be loaded.", severity: "error" }));
      return;
    }
    const events = toCalendarEvents(allCalendars, result.payload, selected, theme.palette.primary.main);
    printHtml(buildCalendarPrintDocument({
      title: from.isSame(to, "day") ? from.format("dddd, LL") : formatDayRange(from, to, i18n.language),
      days: printDays(events, from.toDate(), to.toDate()),
      detailed: layout === "detailed",
      timeFormat,
      calendarNames: Object.fromEntries(calendars.map(c => [c.id!, c.name || ""])),
      labels: { allDay: t("All day"), noEvents: t("There are no events in this range."), cancelled: t("Cancelled") },
    }));
    onClose();
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t("Print")}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <TextField select size="small" label={t("Layout")} value={layout} onChange={e => setLayout(e.target.value as PrintLayout)} sx={{ mt: 1 }}>
          {LAYOUTS.map(l => <MenuItem key={l.value} value={l.value}>{t(l.label)}</MenuItem>)}
        </TextField>
        {!asShown && (
          <>
            <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
              <Box sx={{ display: "flex", gap: 1.5 }}>
                <DatePicker label={t("Start date")} value={from} onChange={v => v && setFrom(v.startOf("day"))} slotProps={{ textField: { size: "small", sx: { flex: 1 } } }} />
                <DatePicker label={t("End date")} value={to} onChange={v => v && setTo(v.startOf("day"))} minDate={from} maxDate={from.add(MAX_DAYS - 1, "day")} slotProps={{ textField: { size: "small", sx: { flex: 1 }, error: rangeInvalid } }} />
              </Box>
            </LocalizationProvider>
            <Box>
              <Typography variant="subtitle2">{t("Calendars")}</Typography>
              {calendars.map(c => {
                const color = calendarColor(c, theme.palette.primary.main, allCalendars);
                return (
                  <FormControlLabel
                    key={c.id}
                    sx={{ display: "flex", mx: 0 }}
                    control={<Checkbox size="small" checked={!excluded.includes(c.id!)} onChange={(_e, checked) => setExcluded(checked ? excluded.filter(id => id !== c.id) : [...excluded, c.id!])} sx={{ p: 0.5, color, "&.Mui-checked": { color } }} />}
                    label={<Typography variant="body2" noWrap>{c.name}</Typography>}
                  />
                );
              })}
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit" disabled={busy}>{t("Cancel")}</Button>
        <Button variant="contained" onClick={print} disabled={busy || (!asShown && (rangeInvalid || selected.length === 0))}>{t("Print")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default PrintCalendarDialog;
