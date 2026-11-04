// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Divider, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from "@mui/material";
import { CreateNewFolderOutlined, FolderOutlined, Search, VerticalAlignTop } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { selectFlatFolders } from "../selectors";
import { loadAllFolders } from "../mailSlice";
import { folderLabel } from "./FolderPane";
import type { ExtendedMailFolder } from "../../../types/messages";

type MoveToMenuProps = {
  anchorEl: HTMLElement | null;
  anchorPosition?: { top: number; left: number };
  open: boolean;
  onClose: () => void;
  onSelect: (folder: ExtendedMailFolder) => void;
  onNewFolder?: (displayName: string) => void;
  excludeId?: string;
  // Further folders that are no valid target
  isExcluded?: (folder: ExtendedMailFolder) => boolean;
  // Offers the top level as a target, for moving folders
  onSelectRoot?: () => void;
  title?: string;
};

export function focusFirstItem(from: HTMLElement) {
  from.closest<HTMLElement>("[role='menu']")?.querySelector<HTMLElement>("[role^='menuitem']:not([aria-disabled='true'])")?.focus();
}

const MoveToMenu = ({ anchorEl, anchorPosition, open, onClose, onSelect, onNewFolder, excludeId, isExcluded, onSelectRoot, title }: MoveToMenuProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const folders = useTypeSelector(selectFlatFolders);
  const [query, setQuery] = useState("");
  const searching = Boolean(query.trim());

  // Branches never opened in the folder pane are not in the tree yet
  useEffect(() => {
    if (open) dispatch(loadAllFolders());
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return folders.filter(f => f.id !== excludeId && !isExcluded?.(f) && (!q || folderLabel(f, t).toLowerCase().includes(q)));
  }, [folders, query, excludeId, isExcluded, t]);

  const handleClose = () => {
    setQuery("");
    onClose();
  };

  return (
    <Menu
      anchorEl={anchorEl}
      anchorReference={anchorPosition ? "anchorPosition" : "anchorEl"}
      anchorPosition={anchorPosition}
      open={open}
      onClose={handleClose}
      PaperProps={{ sx: { width: 300, maxHeight: 440 } }}
      MenuListProps={{ dense: true }}
    >
      {title && <Typography variant="overline" sx={{ px: 2, color: "text.secondary" }}>{title}</Typography>}
      <Box sx={{ px: 1.5, pb: 1 }} onKeyDown={e => e.stopPropagation()}>
        <InputBase
          autoFocus
          fullWidth
          placeholder={t("Search folders")}
          value={query}
          onChange={e => setQuery(e.target.value)}
          startAdornment={<Search fontSize="small" sx={{ mr: 1, color: "text.secondary" }} />}
          onKeyDown={e => {
            // Without a query Enter must not pick whatever happens to be listed first
            if (e.key === "Enter") {
              if (searching && filtered[0]) { onSelect(filtered[0]); handleClose(); }
              else if (!searching) focusFirstItem(e.currentTarget);
            }
            if (e.key === "Escape") handleClose();
            if (e.key === "ArrowDown") { e.preventDefault(); focusFirstItem(e.currentTarget); }
          }}
          sx={{ px: 1, py: 0.25, borderRadius: 1, border: 1, borderColor: "divider", fontSize: 14 }}
          inputProps={{ "aria-label": t("Search folders") }}
        />
      </Box>
      {/* Items must be direct children of the menu list for arrow-key navigation */}
      {onSelectRoot && !searching && (
        <MenuItem onClick={() => { onSelectRoot(); handleClose(); }}>
          <ListItemIcon><VerticalAlignTop fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Top level")}</ListItemText>
        </MenuItem>
      )}
      {filtered.map(folder => (
        <MenuItem key={folder.id} onClick={() => { onSelect(folder); handleClose(); }} sx={{ pl: searching ? 2 : 2 + folder.depth * 1.5 }}>
          <ListItemIcon><FolderOutlined fontSize="small" /></ListItemIcon>
          {/* Search hits lose the indentation, the path tells where they are */}
          <ListItemText
            primary={folderLabel(folder, t)}
            secondary={searching && folder.ancestors.length ? folder.ancestors.map(a => folderLabel(a, t)).join(" / ") : undefined}
            primaryTypographyProps={{ noWrap: true }}
            secondaryTypographyProps={{ noWrap: true, variant: "caption" }}
          />
        </MenuItem>
      ))}
      {filtered.length === 0 && <Typography variant="body2" sx={{ px: 2, py: 1, color: "text.secondary" }}>{t("No folders found")}</Typography>}
      {onNewFolder && query.trim() && filtered.length === 0 ? [
        <Divider key="divider" />,
        <MenuItem key="create" onClick={() => { onNewFolder(query.trim()); handleClose(); }}>
          <ListItemIcon><CreateNewFolderOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Create folder \"{{name}}\"", { name: query.trim() })}</ListItemText>
        </MenuItem>,
      ] : null}
    </Menu>
  );
};

export default MoveToMenu;
