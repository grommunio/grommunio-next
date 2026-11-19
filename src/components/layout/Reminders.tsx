// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Badge, Box, Button, IconButton, List, ListItem, ListItemButton, ListSubheader, Menu, MenuItem, Popover, Tooltip, Typography } from "@mui/material";
import { NotificationsNoneOutlined, NotificationsOutlined } from "@mui/icons-material";
import { MouseEvent, useState } from "react";
import { shallowEqual } from "react-redux";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { Message, Reminder } from "microsoft-graph";
import useReminders from "../../hooks/useReminders";
import { dayjs, graphDateToDate } from "../../features/calendar/dates";
import { timePattern } from "../../features/calendar/eventUtils";
import store, { useTypeDispatch, useTypeSelector } from "../../store";
import { clearRecentArrivals, findFolder } from "../../features/mail/mailSlice";
import { selectRecentArrivals } from "../../features/mail/selectors";
import { folderSlug, senderName } from "../../features/mail/utils";
import { SNOOZE_OPTIONS, STARTS_IN_LABELS, reminderKey, startsIn } from "./reminders";

// Due reminders and the mail that came in, behind the bell
const Reminders = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useTypeDispatch();
  const arrivals = useTypeSelector(selectRecentArrivals, shallowEqual);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [snoozing, setSnoozing] = useState<{ anchor: HTMLElement; reminder: Reminder } | null>(null);

  const open = (reminder: Reminder) => {
    setAnchor(null);
    navigate(`/calendar/day/${dayjs(graphDateToDate(reminder.eventStartTime)).format("YYYY-MM-DD")}`);
  };

  const openMessage = (message: Message) => {
    setAnchor(null);
    const folder = findFolder(store.getState().mail.folders, message.parentFolderId || undefined);
    if (folder) navigate(`/mail/${folderSlug(folder)}/${encodeURIComponent(message.id!)}`);
  };

  const { due, now, dismiss, snooze } = useReminders(open);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const count = due.length + arrivals.length;
  const subheader = { display: "flex", alignItems: "center", pr: 1, lineHeight: "32px", bgcolor: "background.paper" };
  const dismissAll = <Button size="small" onClick={() => dismiss(due)}>{t("Dismiss all")}</Button>;

  return <>
    <Tooltip title={t("Notifications")}>
      <IconButton onClick={(e: MouseEvent<HTMLElement>) => setAnchor(e.currentTarget)} aria-label={count ? t("Notifications ({{count}})", { count }) : t("Notifications")}>
        <Badge badgeContent={count} color="error" max={9}>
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
        <Typography variant="subtitle1" sx={{ flex: 1, fontWeight: 600 }}>{t("Notifications")}</Typography>
        {due.length > 1 && arrivals.length === 0 && dismissAll}
      </Box>
      {count === 0 ? (
        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 1, px: 3, py: 4, color: "text.secondary" }}>
          <NotificationsNoneOutlined sx={{ fontSize: 40, opacity: 0.5 }} />
          <Typography variant="body2">{t("No notifications")}</Typography>
        </Box>
      ) : (
        <List disablePadding sx={{ overflowY: "auto" }}>
          {due.length > 0 && arrivals.length > 0 && (
            <ListSubheader sx={subheader}>
              <Box sx={{ flex: 1 }}>{t("Reminders")}</Box>
              {due.length > 1 && dismissAll}
            </ListSubheader>
          )}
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
          {arrivals.length > 0 && (
            <ListSubheader sx={subheader}>
              <Box sx={{ flex: 1 }}>{t("New mail")}</Box>
              <Button size="small" onClick={() => dispatch(clearRecentArrivals())}>{t("Dismiss all")}</Button>
            </ListSubheader>
          )}
          {arrivals.map(message => {
            const received = dayjs(message.receivedDateTime);
            return (
              <ListItem key={message.id} disablePadding divider>
                <ListItemButton onClick={() => openMessage(message)} sx={{ flexDirection: "column", alignItems: "stretch" }}>
                  <Box sx={{ display: "flex", alignItems: "baseline", gap: 1 }}>
                    <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{senderName(message)}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                      {received.isSame(now, "day") ? received.format(timeFormat) : received.format("ddd, LL")}
                    </Typography>
                  </Box>
                  <Typography variant="caption" color="text.secondary" noWrap>{message.subject || t("(No subject)")}</Typography>
                </ListItemButton>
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
