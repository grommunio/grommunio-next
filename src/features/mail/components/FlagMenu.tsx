// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Divider, ListItemIcon, ListItemText, Menu, MenuItem } from "@mui/material";
import { Check, Flag, FlagOutlined } from "@mui/icons-material";
import { useTranslation } from "react-i18next";
import type { FlagPreset } from "../types";

type FlagMenuProps = {
  anchorEl: HTMLElement | null;
  anchorPosition?: { top: number; left: number };
  open: boolean;
  onClose: () => void;
  // Any of the targets is flagged or completed
  active: boolean;
  onSelect: (preset: FlagPreset) => void;
};

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Today")
// t("Tomorrow")
// t("This week")
// t("Next week")
// t("No date")
const DUE_PRESETS: Array<{ value: FlagPreset; label: string }> = [
  { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" },
  { value: "thisWeek", label: "This week" },
  { value: "nextWeek", label: "Next week" },
  { value: "noDate", label: "No date" },
];

const FlagMenu = ({ anchorEl, anchorPosition, open, onClose, active, onSelect }: FlagMenuProps) => {
  const { t } = useTranslation();
  const pick = (preset: FlagPreset) => () => { onSelect(preset); onClose(); };

  return (
    <Menu
      anchorEl={anchorEl}
      anchorReference={anchorPosition ? "anchorPosition" : "anchorEl"}
      anchorPosition={anchorPosition}
      open={open}
      onClose={onClose}
      MenuListProps={{ dense: true, "aria-label": t("Flag") }}
    >
      {DUE_PRESETS.map(preset => (
        <MenuItem key={preset.value} onClick={pick(preset.value)}>
          <ListItemIcon><Flag fontSize="small" color="error" /></ListItemIcon>
          <ListItemText>{t(preset.label)}</ListItemText>
        </MenuItem>
      ))}
      <Divider />
      <MenuItem onClick={pick("complete")}>
        <ListItemIcon><Check fontSize="small" color="success" /></ListItemIcon>
        <ListItemText>{t("Mark complete")}</ListItemText>
      </MenuItem>
      <MenuItem disabled={!active} onClick={pick("clear")}>
        <ListItemIcon><FlagOutlined fontSize="small" /></ListItemIcon>
        <ListItemText>{t("Clear flag")}</ListItemText>
      </MenuItem>
    </Menu>
  );
};

export default FlagMenu;
