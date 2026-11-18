// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Badge, Box, Button, Checkbox, FormControlLabel, Popover, TextField, ToggleButton, ToggleButtonGroup } from "@mui/material";
import { Tune } from "@mui/icons-material";
import { FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { countSearchFilters, EMPTY_SEARCH_FILTERS, SearchFilters, SearchScope } from "../search";

type SearchOptionsProps = {
  scope: SearchScope;
  // Shown on the button that keeps the search in the open folder
  folderName?: string;
  filters: SearchFilters;
  onScope: (scope: SearchScope) => void;
  onFilters: (filters: SearchFilters) => void;
};

const SearchOptions = ({ scope, folderName, filters, onScope, onFilters }: SearchOptionsProps) => {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState(filters);
  const active = countSearchFilters(filters);

  const open = (el: HTMLElement) => {
    setDraft(filters);
    setAnchor(el);
  };

  const apply = (e: FormEvent) => {
    e.preventDefault();
    onFilters(draft);
    setAnchor(null);
  };

  const reset = () => {
    onFilters(EMPTY_SEARCH_FILTERS);
    setAnchor(null);
  };

  const text = (field: "from" | "to" | "subject", label: string) => (
    <TextField size="small" label={label} value={draft[field]} onChange={e => setDraft({ ...draft, [field]: e.target.value })} fullWidth />
  );
  const flag = (field: "hasAttachments" | "unread" | "flagged", label: string) => (
    <FormControlLabel
      control={<Checkbox size="small" checked={draft[field]} onChange={e => setDraft({ ...draft, [field]: e.target.checked })} />}
      label={label}
      slotProps={{ typography: { variant: "body2" } }}
    />
  );
  const date = (field: "after" | "before", label: string) => (
    <TextField
      size="small"
      type="date"
      label={label}
      value={draft[field]}
      onChange={e => setDraft({ ...draft, [field]: e.target.value })}
      InputLabelProps={{ shrink: true }}
      sx={{ flex: 1 }}
    />
  );

  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, py: 0.5, borderBottom: 1, borderColor: "divider", flexShrink: 0 }}>
      <ToggleButtonGroup
        exclusive
        size="small"
        value={scope}
        onChange={(_e, value: SearchScope | null) => value && onScope(value)}
        aria-label={t("Search in")}
        sx={{ minWidth: 0, "& .MuiToggleButton-root": { py: 0.25, px: 1, textTransform: "none" } }}
      >
        <ToggleButton value="all">{t("All folders")}</ToggleButton>
        <ToggleButton value="folder" sx={{ minWidth: 0 }}>
          <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{folderName || t("Current folder")}</Box>
        </ToggleButton>
      </ToggleButtonGroup>
      <Box sx={{ flex: 1 }} />
      <Badge badgeContent={active} color="primary" overlap="circular">
        <Button size="small" color={active ? "primary" : "inherit"} startIcon={<Tune />} onClick={e => open(e.currentTarget)} sx={{ textTransform: "none", flexShrink: 0 }}>
          {t("Filters")}
        </Button>
      </Badge>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Box component="form" onSubmit={apply} aria-label={t("Search filters")} sx={{ display: "flex", flexDirection: "column", gap: 1.5, p: 2, width: 320, maxWidth: "calc(100vw - 32px)" }}>
          {text("from", t("From"))}
          {text("to", t("To"))}
          {text("subject", t("Subject"))}
          <Box sx={{ display: "flex", gap: 1 }}>
            {date("after", t("Received from"))}
            {date("before", t("Received until"))}
          </Box>
          <Box sx={{ display: "flex", flexDirection: "column" }}>
            {flag("hasAttachments", t("Has attachments"))}
            {flag("unread", t("Unread"))}
            {flag("flagged", t("Flagged"))}
          </Box>
          <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
            <Button onClick={reset} disabled={!active && countSearchFilters(draft) === 0}>{t("Clear filters")}</Button>
            <Button type="submit" variant="contained">{t("Search")}</Button>
          </Box>
        </Box>
      </Popover>
    </Box>
  );
};

export default SearchOptions;
