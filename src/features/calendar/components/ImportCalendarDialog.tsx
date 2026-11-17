// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from "@mui/material";
import { FileUploadOutlined } from "@mui/icons-material";
import { ChangeEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { importEvents } from "../calendarSlice";
import { isWritableCalendar } from "../eventUtils";
import { IcsImport, parseIcs } from "../ics";

type ImportCalendarDialogProps = {
  onClose: () => void;
};

const MAX_FILE_SIZE = 5 * 1024 * 1024;

const ImportCalendarDialog = ({ onClose }: ImportCalendarDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const titleId = useId();
  const calendars = useTypeSelector(state => state.calendar.calendars).filter(isWritableCalendar);
  const [calendarId, setCalendarId] = useState((calendars.find(c => c.isDefaultCalendar) || calendars[0])?.id || "");
  const [file, setFile] = useState<{ name: string; content: IcsImport } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = "";
    if (!picked) return;
    setFile(null);
    if (picked.size > MAX_FILE_SIZE) {
      setError(t("The file is too large"));
      return;
    }
    const content = parseIcs(await picked.text());
    if (!content.events.length) {
      setError(content.skipped ? t("None of the events in this file can be imported.") : t("This file contains no events."));
      return;
    }
    setError("");
    setFile({ name: picked.name, content });
  };

  const handleImport = async () => {
    if (!file) return;
    setBusy(true);
    const result = await dispatch(importEvents({ calendarId, events: file.content.events }));
    setBusy(false);
    if (importEvents.fulfilled.match(result)) onClose();
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t("Upload from file")}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Typography variant="body2" color="text.secondary">
          {t("Import the events of an .ics file into one of your calendars. Attendees are not imported, so nobody is invited again.")}
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
          <Button variant="outlined" startIcon={<FileUploadOutlined />} onClick={() => input.current?.click()} disabled={busy} sx={{ flexShrink: 0 }}>{t("Browse")}</Button>
          <Typography variant="body2" noWrap>{file?.name}</Typography>
          <input ref={input} type="file" accept=".ics,text/calendar" hidden onChange={handleFile} />
        </Box>
        {error && <Alert severity="error">{error}</Alert>}
        {file && (
          <Alert severity={file.content.skipped ? "warning" : "info"}>
            {t("{{count}} events found", { count: file.content.events.length })}
            {file.content.skipped > 0 && (
              <Box component="span" sx={{ display: "block" }}>
                {t("{{count}} entries cannot be imported: cancelled events, changed occurrences of a series or unsupported repeat rules.", { count: file.content.skipped })}
              </Box>
            )}
          </Alert>
        )}
        <TextField select size="small" label={t("Calendar")} value={calendarId} onChange={e => setCalendarId(e.target.value)} disabled={busy}>
          {calendars.map(c => <MenuItem key={c.id} value={c.id!}>{c.name}</MenuItem>)}
        </TextField>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit" disabled={busy}>{t("Cancel")}</Button>
        <Button variant="contained" onClick={handleImport} disabled={busy || !file || !calendarId}>{t("Import")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default ImportCalendarDialog;
