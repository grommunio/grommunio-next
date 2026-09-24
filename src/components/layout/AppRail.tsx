// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Box, ButtonBase, Tooltip, Typography } from "@mui/material";
import {
  CalendarMonth, CalendarMonthOutlined, MailOutlined, Mail, PeopleAltOutlined, PeopleAlt,
  TaskAltOutlined, TaskAlt, StickyNote2Outlined, StickyNote2,
} from "@mui/icons-material";
import { DragEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import { useTheme } from "@mui/material/styles";
import type { SvgIconComponent } from "@mui/icons-material";
import type { Message } from "microsoft-graph";
import { lastLocation, rememberLocation } from "./lastLocation";
import store, { useTypeDispatch } from "../../store";
import { createTaskFromMessage } from "../../api/messages";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import { MESSAGE_DRAG, messageLink } from "../../features/mail/utils";
import { eventTextFromMessage } from "../../features/mail/utils-compose";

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

// Messages dragged here become an event or tasks
const DROP_TARGETS = ["calendar", "tasks"];

function draggedMessages(e: DragEvent): Message[] {
  try {
    const ids: unknown = JSON.parse(e.dataTransfer.getData(MESSAGE_DRAG));
    const known = store.getState().mail.messages;
    return Array.isArray(ids) ? ids.map(id => known[id]).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function isActive(item: RailItem, pathname: string) {
  return item.match.some(m => m === "/" ? pathname === "/" : pathname === m || pathname.startsWith(m + "/"));
}

const AppRail = () => {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dispatch = useTypeDispatch();
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dark = useTheme().palette.mode === "dark";

  useEffect(() => rememberLocation(pathname), [pathname]);

  const acceptsDrop = (item: RailItem, e: DragEvent) => DROP_TARGETS.includes(item.key) && Array.from(e.dataTransfer.types).includes(MESSAGE_DRAG);

  const handleDragOver = (item: RailItem) => (e: DragEvent) => {
    if (!acceptsDrop(item, e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget(item.key);
  };

  const handleDrop = (item: RailItem) => async (e: DragEvent) => {
    if (!acceptsDrop(item, e)) return;
    e.preventDefault();
    setDropTarget(null);
    const messages = draggedMessages(e);
    if (!messages.length) return;
    if (item.key === "calendar") {
      navigate("/calendar", { state: { newEvent: eventTextFromMessage(messages[0]) } });
      return;
    }
    try {
      for (const message of messages) await createTaskFromMessage(message, messageLink(message));
      // t("Task created")
      // t("{{count}} tasks created")
      dispatch(pushAlertStack(messages.length === 1 ? { message: "Task created", severity: "success" } :
        { message: "{{count}} tasks created", params: { count: messages.length }, severity: "success" }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  };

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
              onDragOver={handleDragOver(item)}
              onDragLeave={() => setDropTarget(null)}
              onDrop={handleDrop(item)}
              sx={{
                mx: { xs: 0, sm: 0.5 },
                py: { xs: 0.5, sm: 1 },
                px: 0.25,
                flex: { xs: "1 1 0", sm: "0 0 auto" },
                minWidth: 0,
                maxWidth: { xs: 96, sm: "none" },
                borderRadius: 2,
                display: "flex",
                flexDirection: "column",
                gap: 0.25,
                color: active ? "primary.main" : "text.secondary",
                position: "relative",
                bgcolor: dropTarget === item.key ? "action.selected" : undefined,
                "&:hover": { bgcolor: "action.hover" },
                "&::before": active ? {
                  content: '""',
                  position: "absolute",
                  left: { xs: "25%", sm: -4 },
                  right: { xs: "25%", sm: "auto" },
                  top: { xs: 0, sm: 10 },
                  bottom: { xs: "auto", sm: 10 },
                  width: { xs: "auto", sm: 3 },
                  height: { xs: 3, sm: "auto" },
                  borderRadius: 2,
                  bgcolor: "primary.main",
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
