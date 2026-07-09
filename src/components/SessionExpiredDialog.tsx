// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../azure/AppContext";
import { useTypeDispatch, useTypeSelector } from "../store";
import { pushAlert } from "../features/alerts/alertsSlice";
import { isSignInCancelled } from "../auth/types";

// Shown instead of redirecting from a background request, which would throw
// away whatever is being written. Not dismissable: every request is waiting.
const SessionExpiredDialog = () => {
  const { t } = useTranslation();
  const app = useAppContext();
  const dispatch = useTypeDispatch();
  const expired = useTypeSelector(state => state.session.expired);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleSignIn = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await app.signInAgain();
    } catch (err) {
      // Closing the sign-in window leaves the dialog as it was
      if (!isSignInCancelled(err)) {
        console.error(err);
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = () => app.signOut().catch(err => {
    console.error(err);
    dispatch(pushAlert({ message: "Signing out did not work. Please try again.", severity: "error" }));
  });

  return (
    <Dialog open={expired} maxWidth="xs" fullWidth aria-labelledby="session-expired-title">
      <DialogTitle id="session-expired-title">{t("Your session has expired")}</DialogTitle>
      <DialogContent>
        <DialogContentText>{t("Sign in again to continue where you left off.")}</DialogContentText>
        {failed && <Alert severity="error" sx={{ mt: 2 }}>{t("Signing in did not work. Please try again.")}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" disabled={busy} onClick={handleSignOut}>{t("Sign out")}</Button>
        <Button variant="contained" disabled={busy} onClick={handleSignIn} autoFocus>{t("Sign in again")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default SessionExpiredDialog;
