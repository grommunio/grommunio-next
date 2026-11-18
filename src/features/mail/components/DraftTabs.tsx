// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Chip } from "@mui/material";
import { EditOutlined } from "@mui/icons-material";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { openDraftClosed, startCompose } from "../mailSlice";

type DraftTabsProps = {
  // Brings back the message that was set aside
  onContinue: () => void;
};

// The message set aside for reading and the drafts that were open before it
const DraftTabs = ({ onContinue }: DraftTabsProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const compose = useTypeSelector(state => state.mail.compose);
  const openDrafts = useTypeSelector(state => state.mail.openDrafts);
  const minimized = compose?.minimized ? compose : undefined;

  if (!minimized && openDrafts.length === 0) return null;

  const tab = { maxWidth: 240, flexShrink: 0 };

  return (
    <Box
      role="toolbar"
      aria-label={t("Open drafts")}
      sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.5, borderTop: 1, borderColor: "divider", bgcolor: "background.paper", flexShrink: 0, overflowX: "auto" }}
    >
      {minimized && (
        <Chip
          size="small"
          color="primary"
          icon={<EditOutlined />}
          label={minimized.initial.subject || t("(No subject)")}
          title={t("Continue writing")}
          onClick={onContinue}
          sx={tab}
        />
      )}
      {openDrafts.map(draft => (
        <Chip
          key={draft.draftId}
          size="small"
          variant="outlined"
          icon={<EditOutlined />}
          label={draft.subject || t("(No subject)")}
          title={t("Continue writing")}
          onClick={() => dispatch(startCompose({ mode: "draft", originalId: draft.draftId }))}
          onDelete={() => dispatch(openDraftClosed(draft.draftId))}
          sx={tab}
        />
      ))}
    </Box>
  );
};

export default DraftTabs;
