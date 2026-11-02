// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Box, ButtonBase, Tooltip, Typography } from "@mui/material";
import {
  CalendarMonth, CalendarMonthOutlined, MailOutlined, Mail, PeopleAltOutlined, PeopleAlt,
  TaskAltOutlined, TaskAlt, StickyNote2Outlined, StickyNote2,
} from "@mui/icons-material";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useLocation } from "react-router-dom";
import { useTheme } from "@mui/material/styles";
import type { SvgIconComponent } from "@mui/icons-material";
import { lastLocation, rememberLocation } from "./lastLocation";

export const RAIL_WIDTH = 64;
// On phones the rail is a bar along the bottom
export const BOTTOM_NAV_HEIGHT = 56;

type RailItem = {
  key: string;
  label: string;
  route: string;
  match: string[];
  icon: SvgIconComponent;
  activeIcon: SvgIconComponent;
};

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Mail")
// t("Calendar")
// t("People")
// t("Tasks")
// t("Notes")
// The order is also the one of the Ctrl+Shift+number shortcuts
export const RAIL_ITEMS: RailItem[] = [
  { key: "mail", label: "Mail", route: "/mail", match: ["/mail", "/"], icon: MailOutlined, activeIcon: Mail },
  { key: "calendar", label: "Calendar", route: "/calendar", match: ["/calendar"], icon: CalendarMonthOutlined, activeIcon: CalendarMonth },
  { key: "contacts", label: "People", route: "/contacts", match: ["/contacts"], icon: PeopleAltOutlined, activeIcon: PeopleAlt },
  { key: "tasks", label: "Tasks", route: "/tasks", match: ["/tasks"], icon: TaskAltOutlined, activeIcon: TaskAlt },
  { key: "notes", label: "Notes", route: "/notes", match: ["/notes"], icon: StickyNote2Outlined, activeIcon: StickyNote2 },
];

function isActive(item: RailItem, pathname: string) {
  return item.match.some(m => m === "/" ? pathname === "/" : pathname === m || pathname.startsWith(m + "/"));
}

const AppRail = () => {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  // primary.main is too dark on the dark rail
  const dark = useTheme().palette.mode === "dark";
  const accent = dark ? "primary.light" : "primary.main";

  useEffect(() => rememberLocation(pathname), [pathname]);

  return (
    <Box
      component="nav"
      aria-label={t("Apps")}
      sx={{
        width: { xs: "100%", sm: RAIL_WIDTH },
        minHeight: { xs: BOTTOM_NAV_HEIGHT, sm: 0 },
        flexShrink: 0,
        display: "flex",
        flexDirection: { xs: "row", sm: "column" },
        justifyContent: { xs: "space-around", sm: "flex-start" },
        alignItems: "stretch",
        pt: { xs: 0, sm: 1 },
        pb: { xs: "env(safe-area-inset-bottom)", sm: 1 },
        gap: 0.5,
        // Short windows scroll instead of cutting off the lower modules
        overflowX: "hidden",
        overflowY: { xs: "hidden", sm: "auto" },
        borderRight: { xs: 0, sm: 1 },
        borderTop: { xs: 1, sm: 0 },
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      {RAIL_ITEMS.map(item => {
        const active = isActive(item, pathname);
        const Icon = active ? item.activeIcon : item.icon;
        return (
          <Tooltip key={item.key} title={t(item.label)} placement="right">
            <ButtonBase
              component={RouterLink}
              to={lastLocation(item.route)}
              aria-current={active ? "page" : undefined}
              sx={{
                mx: { xs: 0, sm: 1 },
                py: { xs: 0.5, sm: 1 },
                px: 0.5,
                flex: { xs: "1 1 0", sm: "0 0 auto" },
                minWidth: 0,
                maxWidth: { xs: 96, sm: "none" },
                borderRadius: 2,
                display: "flex",
                flexDirection: "column",
                gap: 0.25,
                color: active ? accent : "text.secondary",
                position: "relative",
                "&:hover": { bgcolor: "action.hover" },
                "&::before": active ? {
                  content: '""',
                  position: "absolute",
                  left: { xs: "25%", sm: -8 },
                  right: { xs: "25%", sm: "auto" },
                  top: { xs: 0, sm: 10 },
                  bottom: { xs: "auto", sm: 10 },
                  width: { xs: "auto", sm: 3 },
                  height: { xs: 3, sm: "auto" },
                  borderRadius: 2,
                  bgcolor: accent,
                } : undefined,
              }}
            >
              <Icon fontSize="medium" />
              <Typography variant="caption" noWrap sx={{ maxWidth: "100%", fontSize: 10, lineHeight: 1.2, fontWeight: active ? 600 : 400, color: active && dark ? "text.primary" : undefined }}>
                {t(item.label)}
              </Typography>
            </ButtonBase>
          </Tooltip>
        );
      })}
    </Box>
  );
};

export default AppRail;
