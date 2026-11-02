// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { AppBar, Box, IconButton, Toolbar, Tooltip } from "@mui/material";
import { DarkModeOutlined, HelpOutlineOutlined, LightModeOutlined, SettingsOutlined, TodayOutlined } from "@mui/icons-material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import GrommunioLogo from "../logos/GrommunioLogo";
import GlobalSearch from "./GlobalSearch";
import UserMenu from "./UserMenu";
import Reminders from "./Reminders";
import MyDay from "./MyDay";
import { lastLocation } from "./lastLocation";
import SettingsDialog, { SettingsPage } from "../../features/settings/components/SettingsDialog";
import useKeyboardShortcuts from "../../hooks/useKeyboardShortcuts";
import { RAIL_ITEMS } from "./AppRail";
import { useThemeSettings } from "../ThemeContext";

export const TOPBAR_HEIGHT = 48;

const TopBar = () => {
  const { t } = useTranslation();

  const { mode, setPreference } = useThemeSettings();
  const navigate = useNavigate();
  const [settings, setSettings] = useState<{ open: boolean; page?: SettingsPage }>({ open: false });
  const [myDay, setMyDay] = useState(false);

  useKeyboardShortcuts([
    ...RAIL_ITEMS.map((item, i) => ({ key: String(i + 1), code: `Digit${i + 1}`, ctrl: true, shift: true, allowInInput: true, handler: () => navigate(lastLocation(item.route)) })),
    { key: "?", anyShift: true, handler: () => setSettings({ open: true, page: "shortcuts" }) },
  ]);

  return (
    <AppBar position="static" sx={{ height: TOPBAR_HEIGHT, justifyContent: "center", zIndex: theme => theme.zIndex.drawer + 1 }}>
      <Toolbar variant="dense" disableGutters sx={{ minHeight: TOPBAR_HEIGHT, px: { xs: 0.5, sm: 1.5 } }}>
        <Box
          component={RouterLink}
          to="/"
          sx={{ display: "flex", alignItems: "center", color: "inherit", mr: { xs: 0, md: 2 }, minWidth: { xs: 36, md: 160 }, borderRadius: 1, "&:focus-visible": { outline: "2px solid", outlineOffset: 2 } }}
          aria-label={t("Go to mail")}
        >
          <Box sx={{ display: { xs: "none", md: "block" } }}><GrommunioLogo height={26} /></Box>
          <Box sx={{ display: { xs: "block", md: "none" } }}><GrommunioLogo height={26} iconOnly /></Box>
        </Box>
        <Box sx={{ flex: 1, minWidth: 0, display: "flex", justifyContent: "center" }}>
          <GlobalSearch />
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: { xs: 0, sm: 0.5 } }}>
          <Reminders />
          <Tooltip title={t("My Day")}>
            <IconButton onClick={() => setMyDay(true)} aria-label={t("My Day")}>
              <TodayOutlined />
            </IconButton>
          </Tooltip>
          {/* Both are in the settings as well, phones have no room for them */}
          <Tooltip title={mode === "dark" ? t("Light mode") : t("Dark mode")}>
            <IconButton onClick={() => setPreference(mode === "dark" ? "light" : "dark")} aria-label={t("Toggle dark mode")} sx={{ display: { xs: "none", sm: "inline-flex" } }}>
              {mode === "dark" ? <LightModeOutlined /> : <DarkModeOutlined />}
            </IconButton>
          </Tooltip>
          <Tooltip title={t("Help")}>
            <IconButton onClick={() => setSettings({ open: true, page: "shortcuts" })} aria-label={t("Help")} sx={{ display: { xs: "none", sm: "inline-flex" } }}>
              <HelpOutlineOutlined />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("Settings")}>
            <IconButton onClick={() => setSettings({ open: true })} aria-label={t("Settings")}>
              <SettingsOutlined />
            </IconButton>
          </Tooltip>
          <UserMenu onSettings={() => setSettings({ open: true, page: "account" })} />
        </Box>
      </Toolbar>
      <MyDay open={myDay} onClose={() => setMyDay(false)} />
      <SettingsDialog open={settings.open} initialPage={settings.page} onClose={() => setSettings(s => ({ ...s, open: false }))} />
    </AppBar>
  );
};

export default TopBar;
