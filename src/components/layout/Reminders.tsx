// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Badge, Box, Button, IconButton, List, ListItem, ListItemButton, Menu, MenuItem, Popover, Tooltip, Typography } from "@mui/material";
import { NotificationsNoneOutlined, NotificationsOutlined } from "@mui/icons-material";
import { MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { Reminder } from "microsoft-graph";
import useReminders from "../../hooks/useReminders";
import { dayjs, graphDateToDate } from "../../features/calendar/dates";
import { timePattern } from "../../features/calendar/eventUtils";
import { useTypeSelector } from "../../store";
import { SNOOZE_OPTIONS, STARTS_IN_LABELS, reminderKey, startsIn } from "./reminders";

const Reminders = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [snoozing, setSnoozing] = useState<{ anchor: HTMLElement; reminder: Reminder } | null>(null);

  const open = (reminder: Reminder) => {
    setAnchor(null);
    navigate(`/calendar/day/${dayjs(graphDateToDate(reminder.eventStartTime)).format("YYYY-MM-DD")}`);
  };

  const { due, now, dismiss, snooze } = useReminders(open);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));

  return <>
    <Tooltip title={t("Reminders")}>
      <IconButton onClick={(e: MouseEvent<HTMLElement>) => setAnchor(e.currentTarget)} aria-label={due.length ? t("Reminders ({{count}})", { count: due.length }) : t("Reminders")}>
        <Badge badgeContent={due.length} color="error" max={9}>
          <NotificationsOutlined />
        </Badge>
      </IconButton>
    </Tooltip>
    <Popover
      open={Boolean(anchor)}
      anchorEl={anchor}
      onClose={() => setAnchor(null)}
      anchorOrigin={{ horizontal: "right", vertical: "bottom" }}
      transformOrigin={{ horizontal: "right", vertical: "top" }}
      slotProps={{ paper: { sx: { width: 360, maxWidth: "calc(100vw - 32px)", maxHeight: "70vh", display: "flex", flexDirection: "column" } } }}
    >
      <Box sx={{ display: "flex", alignItems: "center", pl: 2, pr: 1, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Typography variant="subtitle1" sx={{ flex: 1, fontWeight: 600 }}>{t("Reminders")}</Typography>
        {due.length > 1 && <Button size="small" onClick={() => dismiss(due)}>{t("Dismiss all")}</Button>}
      </Box>
      {due.length === 0 ? (
        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1, px: 3, py: 4, color: "text.secondary" }}>
          <NotificationsNoneOutlined sx={{ fontSize: 40, opacity: 0.5 }} />
          <Typography variant="body2">{t("No reminders")}</Typography>
        </Box>
      ) : (
        <List disablePadding sx={{ overflowY: "auto" }}>
          {due.map(reminder => {
            const start = dayjs(graphDateToDate(reminder.eventStartTime));
            const state = startsIn(reminder, now);
            return (
              <ListItem key={reminderKey(reminder)} disablePadding divider sx={{ flexDirection: "column", alignItems: "stretch" }}>
                <ListItemButton onClick={() => open(reminder)} sx={{ flexDirection: "column", alignItems: "stretch", pb: 0.5 }}>
                  <Box sx={{ display: "flex", alignItems: "baseline", gap: 1 }}>
                    <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{reminder.eventSubject || t("(No subject)")}</Typography>
                    <Typography variant="caption" color={state.key === "overdue" ? "error" : "text.secondary"} sx={{ flexShrink: 0 }}>
                      {t(STARTS_IN_LABELS[state.key], { count: state.count })}
                    </Typography>
                  </Box>
                  <Typography variant="caption" color="text.secondary" noWrap>
                    {start.isSame(now, "day") ? start.format(timeFormat) : `${start.format("ddd, LL")} ${start.format(timeFormat)}`}
                    {reminder.eventLocation?.displayName ? ` · ${reminder.eventLocation.displayName}` : ""}
                  </Typography>
                </ListItemButton>
                <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.5, px: 1, pb: 0.5 }}>
                  <Button size="small" color="inherit" aria-haspopup="menu" onClick={(e: MouseEvent<HTMLElement>) => setSnoozing({ anchor: e.currentTarget, reminder })}>{t("Snooze")}</Button>
                  <Button size="small" onClick={() => dismiss([reminder])}>{t("Dismiss")}</Button>
                </Box>
              </ListItem>
            );
          })}
        </List>
      )}
    </Popover>
    <Menu open={Boolean(snoozing)} anchorEl={snoozing?.anchor} onClose={() => setSnoozing(null)}>
      {SNOOZE_OPTIONS.map(option => (
        <MenuItem
          key={option.label}
          onClick={() => {
            if (snoozing) snooze(snoozing.reminder, option.until(Date.now()));
            setSnoozing(null);
          }}
        >
          {t(option.label)}
        </MenuItem>
      ))}
    </Menu>
  </>;
};

export default Reminders;
