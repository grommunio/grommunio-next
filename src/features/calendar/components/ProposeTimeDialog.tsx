// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField, Typography } from "@mui/material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Event } from "microsoft-graph";
import { useTypeDispatch } from "../../../store";
import { respondToEvent } from "../calendarSlice";
import { shiftEnd } from "../eventUtils";
import { dateToGraphDate, dayjs, Dayjs, graphEventRange } from "../dates";
import { EventReponseType } from "../../../types/calendar";

type ProposeTimeDialogProps = {
  event: Event;
  onClose: () => void;
  // The server takes declined meetings off the calendar
  onDeclined: () => void;
};

const ProposeTimeDialog = ({ event, onClose, onDeclined }: ProposeTimeDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const titleId = useId();
  const [start, setStart] = useState<Dayjs>(() => dayjs(graphEventRange(event).start));
  const [end, setEnd] = useState<Dayjs>(() => dayjs(graphEventRange(event).end));
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const invalid = !start.isValid() || !end.isValid() || !end.isAfter(start);

  const handleStart = (value: Dayjs | null) => {
    if (!value?.isValid()) return;
    setEnd(shiftEnd(start, end, value, false));
    setStart(value);
  };

  const propose = async (response: EventReponseType) => {
    setBusy(true);
    const result = await dispatch(respondToEvent({
      id: event.id!,
      response,
      comment: comment.trim() || undefined,
      proposedNewTime: { start: dateToGraphDate(start) as { dateTime: string; timeZone: string }, end: dateToGraphDate(end) as { dateTime: string; timeZone: string } },
    }));
    setBusy(false);
    if (!respondToEvent.fulfilled.match(result)) return;
    onClose();
    if (response === EventReponseType.decline) onDeclined();
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t("Propose new time")}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>{t("The organizer receives your response together with the time you propose.")}</DialogContentText>
        <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
          <Box sx={{ display: "grid", gridTemplateColumns: "auto 1fr 1fr", gap: 1.5, alignItems: "center", mb: 2 }}>
            <Typography variant="body2">{t("Start")}</Typography>
            <DatePicker value={start} onChange={handleStart} slotProps={{ textField: { size: "small" } }} />
            <TimePicker value={start} onChange={handleStart} minutesStep={5} slotProps={{ textField: { size: "small" } }} />
            <Typography variant="body2">{t("End")}</Typography>
            <DatePicker value={end} onChange={v => v?.isValid() && setEnd(v)} minDate={start} slotProps={{ textField: { size: "small", error: invalid } }} />
            <TimePicker value={end} onChange={v => v?.isValid() && setEnd(v)} minutesStep={5} slotProps={{ textField: { size: "small", error: invalid } }} />
          </Box>
        </LocalizationProvider>
        <TextField fullWidth size="small" multiline maxRows={4} placeholder={t("Add a message")} value={comment} onChange={e => setComment(e.target.value)} inputProps={{ "aria-label": t("Add a message") }} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap" }}>
        <Button onClick={onClose} color="inherit">{t("Cancel")}</Button>
        <Button onClick={() => propose(EventReponseType.decline)} color="error" disabled={busy || invalid}>{t("Decline and propose")}</Button>
        <Button onClick={() => propose(EventReponseType.tentatively)} variant="contained" disabled={busy || invalid}>{t("Tentative and propose")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default ProposeTimeDialog;
