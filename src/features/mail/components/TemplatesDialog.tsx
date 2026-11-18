// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List, ListItem, ListItemButton, ListItemText, TextField, Tooltip,
  Typography,
} from "@mui/material";
import { DeleteOutline } from "@mui/icons-material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { updatePrefs } from "../mailSlice";
import { MAX_TEMPLATES, MAX_TEMPLATE_SIZE } from "../prefs";
import { htmlToPlainText, templateHtml } from "../utils-compose";

type TemplatesDialogProps = {
  open: boolean;
  onClose: () => void;
  // Name suggested for a new template
  subject: string;
  // The text being written, read when it is saved
  getHtml: () => string;
  onInsert: (html: string) => void;
};

const TemplatesDialog = ({ open, onClose, subject, getHtml, onInsert }: TemplatesDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const templates = useTypeSelector(state => state.mail.prefs.templates);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setTitle(subject);
    setError("");
  }, [open]);

  const save = () => {
    const html = templateHtml(getHtml());
    if (!htmlToPlainText(html)) return setError(t("The message has no text yet"));
    if (html.length > MAX_TEMPLATE_SIZE) return setError(t("The text is too long for a template"));
    const name = title.trim();
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // Saving under a known name replaces that template
    dispatch(updatePrefs({ templates: [...templates.filter(template => template.title !== name), { id, title: name, html }] }));
    setTitle("");
    setError("");
  };

  const full = templates.length >= MAX_TEMPLATES && !templates.some(template => template.title === title.trim());

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("My templates")}</DialogTitle>
      <DialogContent>
        {templates.length === 0 ? (
          <Typography variant="body2" color="text.secondary">{t("Save text you write often and insert it into any message.")}</Typography>
        ) : (
          <List dense disablePadding>
            {templates.map(template => (
              <ListItem
                key={template.id}
                disablePadding
                secondaryAction={
                  <Tooltip title={t("Delete")}>
                    <IconButton
                      edge="end"
                      size="small"
                      aria-label={t("Delete {{name}}", { name: template.title })}
                      onClick={() => dispatch(updatePrefs({ templates: templates.filter(other => other.id !== template.id) }))}
                    >
                      <DeleteOutline fontSize="small" />
                    </IconButton>
                  </Tooltip>
                }
              >
                <ListItemButton onClick={() => { onInsert(template.html); onClose(); }}>
                  <ListItemText
                    primary={template.title}
                    secondary={htmlToPlainText(template.html).slice(0, 120)}
                    primaryTypographyProps={{ noWrap: true }}
                    secondaryTypographyProps={{ noWrap: true }}
                  />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        )}
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1, mt: 2 }}>
          <TextField
            size="small"
            fullWidth
            label={t("Template name")}
            value={title}
            onChange={e => setTitle(e.target.value)}
            error={Boolean(error)}
            helperText={error || (full ? t("Delete a template to save another one") : undefined)}
            inputProps={{ maxLength: 80 }}
          />
          <Button variant="outlined" onClick={save} disabled={!title.trim() || full} sx={{ flexShrink: 0, mt: 0.25 }}>{t("Save message")}</Button>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">{t("Close")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default TemplatesDialog;
