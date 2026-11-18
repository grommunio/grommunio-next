// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import {
  Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Radio, RadioGroup, TextField, Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Message } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { findFolder, findWellKnownFolder, loadAllFolders, sweepSender } from "../mailSlice";
import { selectFlatFolders } from "../selectors";
import { folderLabel } from "./FolderPane";
import { SWEEP_AGE_DAYS } from "../utils";
import type { SweepMode } from "../types";

type SweepDialogProps = {
  open: boolean;
  onClose: () => void;
  // Its sender and folder are swept
  message?: Message;
};

const SweepDialog = ({ open, onClose, message }: SweepDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const folders = useTypeSelector(state => state.mail.folders);
  const flatFolders = useTypeSelector(selectFlatFolders);
  const [mode, setMode] = useState<SweepMode>("all");
  const [destinationId, setDestinationId] = useState("");
  const [busy, setBusy] = useState(false);

  const sender = message?.from?.emailAddress;
  const folderId = message?.parentFolderId || undefined;
  const folder = findFolder(folders, folderId);
  const folderName = folder ? folderLabel(folder, t) : "";
  // Rules only see mail that arrives in the inbox
  const inInbox = folder?.wellKnownName === "inbox";
  const targets = flatFolders.filter(f => f.id !== folderId);

  useEffect(() => {
    if (!open) return;
    setMode("all");
    setDestinationId(findWellKnownFolder(folders, "deleteditems")?.id || "");
    dispatch(loadAllFolders());
  }, [open]);

  const sweep = async () => {
    if (!sender?.address || !folderId || !destinationId) return;
    setBusy(true);
    await dispatch(sweepSender({
      folderId, address: sender.address, mode, destinationId,
      ruleName: t("Move messages from {{sender}}", { sender: sender.address }),
    }));
    setBusy(false);
    onClose();
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Sweep")}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 1 }}>
          {t("Clean up messages from {{sender}} in {{folder}}.", { sender: sender?.name || sender?.address, folder: folderName })}
        </Typography>
        <RadioGroup value={mode} onChange={e => setMode(e.target.value as SweepMode)} aria-label={t("Sweep")}>
          <FormControlLabel value="all" control={<Radio size="small" />} label={t("Move all messages from this folder")} />
          {inInbox && <FormControlLabel value="allAndFuture" control={<Radio size="small" />} label={t("Move all messages from this folder and any future messages")} />}
          <FormControlLabel value="keepLatest" control={<Radio size="small" />} label={t("Keep the latest message and move the rest")} />
          <FormControlLabel value="olderThan10Days" control={<Radio size="small" />} label={t("Move messages older than {{days}} days", { days: SWEEP_AGE_DAYS })} />
        </RadioGroup>
        <TextField
          select
          size="small"
          fullWidth
          label={t("Move to")}
          value={targets.some(f => f.id === destinationId) ? destinationId : ""}
          onChange={e => setDestinationId(e.target.value)}
          sx={{ mt: 2 }}
        >
          {targets.map(f => <MenuItem key={f.id} value={f.id!} sx={{ pl: 2 + f.depth * 2 }}>{folderLabel(f, t)}</MenuItem>)}
        </TextField>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
        <Button
          variant="contained"
          onClick={sweep}
          disabled={busy || !sender?.address || !targets.some(f => f.id === destinationId)}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
        >
          {t("Sweep")}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default SweepDialog;
