// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Message } from "microsoft-graph";
import { useTypeDispatch } from "../../../store";
import { postEvent } from "../../../api/calendar";
import { getMessage } from "../../../api/messages";
import { pushAlertStack } from "../../alerts/alertsSlice";
import { eventFromMessage, nextHalfHour, toDateTimeLocal } from "../utils-compose";

type CreateEventDialogProps = {
  open: boolean;
  onClose: () => void;
  message?: Message;
};

// An appointment in the default calendar that carries the text of the message
const CreateEventDialog = ({ open, onClose, message }: CreateEventDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [subject, setSubject] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const begin = nextHalfHour();
    setSubject(message?.subject || "");
    setStart(toDateTimeLocal(begin));
    setEnd(toDateTimeLocal(new Date(begin.getTime() + 30 * 60000)));
  }, [open]);

  const startDate = new Date(start);
  const endDate = new Date(end);
  const valid = !isNaN(startDate.getTime()) && !isNaN(endDate.getTime()) && endDate.getTime() > startDate.getTime();

  // The end follows so the length stays the same
  const changeStart = (value: string) => {
    const next = new Date(value);
    if (valid && !isNaN(next.getTime())) setEnd(toDateTimeLocal(new Date(next.getTime() + endDate.getTime() - startDate.getTime())));
    setStart(value);
  };

  const create = async () => {
    if (!message?.id) return;
    setSaving(true);
    try {
      // From the list only the preview is known
      const full = message.body?.content ? message : await getMessage(message.id);
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await postEvent(eventFromMessage(full, subject.trim(), start, end, timeZone), undefined, timeZone);
      dispatch(pushAlertStack({ message: t("Event created"), severity: "success" }));
      onClose();
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Create event")}</DialogTitle>
      <DialogContent>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2, pt: 1 }}>
          <TextField fullWidth autoFocus label={t("Subject")} value={subject} onChange={e => setSubject(e.target.value)} />
          <TextField fullWidth type="datetime-local" label={t("Start")} value={start} onChange={e => changeStart(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField
            fullWidth
            type="datetime-local"
            label={t("End")}
            value={end}
            onChange={e => setEnd(e.target.value)}
            error={!valid}
            helperText={valid ? t("The text of the message is added to the event.") : t("The end must be after the start")}
            InputLabelProps={{ shrink: true }}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit" disabled={saving}>{t("Cancel")}</Button>
        <Button variant="contained" onClick={create} disabled={!valid || saving}>{t("Create")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default CreateEventDialog;
