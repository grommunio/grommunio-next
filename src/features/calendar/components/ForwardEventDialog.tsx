// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Recipient } from "microsoft-graph";
import { useTypeDispatch } from "../../../store";
import { forwardEvent } from "../../../api/calendar";
import RecipientField from "../../mail/components/RecipientField";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";

type ForwardEventDialogProps = {
  eventId: string;
  onClose: () => void;
};

const ForwardEventDialog = ({ eventId, onClose }: ForwardEventDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);

  const forward = async () => {
    setSending(true);
    try {
      await forwardEvent(eventId, recipients.map(r => r.emailAddress?.address || "").filter(Boolean), comment.trim());
      dispatch(pushAlertStack({ message: "Event forwarded", severity: "success" }));
      onClose();
    } catch (err) {
      dispatch(pushAlertStack({ message: err instanceof Error ? err.message : String(err), severity: "error" }));
      setSending(false);
    }
  };
  // t("Event forwarded")

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t("Forward event")}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Box sx={{ mt: 1 }}>
          <RecipientField label={t("To")} value={recipients} onChange={setRecipients} autoFocus />
        </Box>
        <TextField multiline minRows={3} maxRows={8} label={t("Message")} value={comment} onChange={e => setComment(e.target.value)} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">{t("Cancel")}</Button>
        <Button onClick={forward} variant="contained" disabled={sending || recipients.length === 0}>{t("Send")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default ForwardEventDialog;
