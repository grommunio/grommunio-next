// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, CircularProgress, IconButton, List, ListItem, ListItemButton, ListItemText, Tooltip, Typography } from "@mui/material";
import { Today } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Event } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadSearchEvents, toCalendarEvents } from "../calendarSlice";
import { dayjs, formatEventRange } from "../dates";
import { matchesSearch } from "../eventUtils";
import type { CalendarEvent } from "../types";

const MAX_RESULTS = 200;

type SearchResultsProps = {
  query: string;
  timeFormat: string;
  onSelect: (event: CalendarEvent, anchor: HTMLElement) => void;
  onGoTo: (date: Date) => void;
};

// Searches one year back and ahead, recurring events included
const SearchResults = ({ query, timeFormat, onSelect, onGoTo }: SearchResultsProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const calendars = useTypeSelector(state => state.calendar.calendars);
  const visible = useTypeSelector(state => state.calendar.visibleCalendarIds);
  const changes = useTypeSelector(state => state.calendar.changes);
  const [byCalendar, setByCalendar] = useState<Record<string, Event[]> | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const range = useMemo(() => ({ start: dayjs().subtract(1, "year").startOf("day"), end: dayjs().add(1, "year").endOf("day") }), []);
  const visibleKey = visible.join(",");

  useEffect(() => {
    let stale = false;
    setError(false);
    dispatch(loadSearchEvents({ start: range.start.toISOString(), end: range.end.toISOString() })).unwrap()
      .then(result => { if (!stale) setByCalendar(result); })
      .catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [visibleKey, changes, attempt]);

  const results = useMemo(() => !byCalendar ? [] : toCalendarEvents(calendars, byCalendar, visible, theme.palette.primary.main)
    .filter(event => matchesSearch(event, query))
    .sort((a, b) => a.start_.getTime() - b.start_.getTime()), [byCalendar, calendars, visibleKey, query, theme.palette.primary.main]);

  return (
    <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", bgcolor: "background.paper", border: 1, borderColor: "divider", borderRadius: 2 }}>
      <Box sx={{ px: 2, pt: 1.5 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{t("Results for \"{{query}}\"", { query })}</Typography>
        <Typography variant="caption" color="text.secondary">{t("Events from {{from}} to {{to}}", { from: range.start.format("LL"), to: range.end.format("LL") })}</Typography>
      </Box>
      {error && (
        <Alert severity="error" sx={{ m: 2 }} action={<Button color="inherit" size="small" onClick={() => setAttempt(attempt + 1)}>{t("Retry")}</Button>}>
          {t("The calendar could not be loaded.")}
        </Alert>
      )}
      {!byCalendar && !error && <Box sx={{ display: "flex", justifyContent: "center", p: 4 }}><CircularProgress size={24} /></Box>}
      {byCalendar && results.length === 0 && <Typography color="text.secondary" sx={{ p: 2 }}>{t("No events found")}</Typography>}
      <List dense disablePadding sx={{ py: 1 }}>
        {results.slice(0, MAX_RESULTS).map(event => (
          <ListItem
            key={`${event.calendarId}/${event.id}`}
            disablePadding
            secondaryAction={(
              <Tooltip title={t("Go to date")}>
                <IconButton edge="end" size="small" onClick={() => onGoTo(event.start_)} aria-label={t("Go to date")}><Today fontSize="small" /></IconButton>
              </Tooltip>
            )}
          >
            <ListItemButton onClick={e => onSelect(event, e.currentTarget)} sx={{ gap: 1.5 }}>
              <Box sx={{ width: 4, alignSelf: "stretch", borderRadius: 1, bgcolor: event.color, flexShrink: 0 }} />
              <ListItemText
                primary={event.subject || t("(No title)")}
                secondary={`${formatEventRange(event.start_, event.end_, Boolean(event.isAllDay), timeFormat)}${event.location?.displayName ? ` · ${event.location.displayName}` : ""}`}
                primaryTypographyProps={{ noWrap: true, sx: event.isCancelled ? { textDecoration: "line-through" } : undefined }}
                secondaryTypographyProps={{ noWrap: true }}
              />
            </ListItemButton>
          </ListItem>
        ))}
      </List>
      {results.length > MAX_RESULTS && <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 2, pb: 1.5 }}>{t("Showing the first {{count}} results", { count: MAX_RESULTS })}</Typography>}
    </Box>
  );
};

export default SearchResults;
