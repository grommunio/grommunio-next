// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from "@mui/material";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

// Resolves to false when saving did not work, the page then stays open
export type SaveHandler = () => Promise<boolean> | boolean;

export const UnsavedChangesContext = createContext<(save: SaveHandler | null) => void>(() => undefined);

// Pages with a Save button announce their pending edits to the settings dialog
export function useUnsavedChanges(dirty: boolean, save: SaveHandler) {
  const register = useContext(UnsavedChangesContext);
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    register(dirty ? () => saveRef.current() : null);
    return () => register(null);
  }, [dirty, register]);
}

type UnsavedChangesDialogProps = {
  open: boolean;
  onSave: () => Promise<boolean> | boolean;
  onDiscard: () => void;
  onClose: () => void;
};

export const UnsavedChangesDialog = ({ open, onSave, onDiscard, onClose }: UnsavedChangesDialogProps) => {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const saved = await onSave();
    setBusy(false);
    if (saved) onDiscard();
    else onClose();
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Unsaved changes")}</DialogTitle>
      <DialogContent><DialogContentText>{t("Do you want to save your changes before leaving this page?")}</DialogContentText></DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit" disabled={busy}>{t("Keep editing")}</Button>
        <Button onClick={onDiscard} color="inherit" disabled={busy}>{t("Discard")}</Button>
        <Button onClick={save} variant="contained" disabled={busy} autoFocus>{t("Save")}</Button>
      </DialogActions>
    </Dialog>
  );
};
