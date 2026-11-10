// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from "@mui/material";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

type CancelMeetingDialogProps = {
  open: boolean;
  series?: boolean;
  onCancelMeeting: (comment: string) => void;
  onClose: () => void;
};

// The note goes out with the cancellation, like Outlook
const CancelMeetingDialog = ({ open, series, onCancelMeeting, onClose }: CancelMeetingDialogProps) => {
  const { t } = useTranslation();
  const titleId = useId();
  const [comment, setComment] = useState("");

  const confirm = () => {
    onCancelMeeting(comment.trim());
    setComment("");
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId}>{t("Cancel meeting")}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          {series ? t("A cancellation for all meetings of this series will be sent to all attendees.") : t("A cancellation will be sent to all attendees.")}
        </DialogContentText>
        <TextField fullWidth size="small" multiline maxRows={4} autoFocus placeholder={t("Add a message")} value={comment} onChange={e => setComment(e.target.value)} inputProps={{ "aria-label": t("Add a message") }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">{t("Back")}</Button>
        <Button onClick={confirm} variant="contained" color="error">{t("Cancel meeting")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default CancelMeetingDialog;
