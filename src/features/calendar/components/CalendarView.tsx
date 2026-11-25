// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, ButtonGroup, CircularProgress, Drawer, IconButton, Menu, MenuItem, ToggleButton, ToggleButtonGroup, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { Add, ChevronLeft, ChevronRight, KeyboardArrowDown, MenuOpen, Print, Today, ViewColumnOutlined } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { Calendar as BigCalendar, EventProps, ResourceHeaderProps, SlotInfo, View, Views } from "react-big-calendar";
import withDragAndDrop, { EventInteractionArgs } from "react-big-calendar/lib/addons/dragAndDrop";
import "react-big-calendar/lib/css/react-big-calendar.css";
import "react-big-calendar/lib/addons/dragAndDrop/styles.css";
import "./calendar.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { useGlobalSearch, useSearchContext, withQuery } from "../../../components/layout/SearchContext";
import useKeyboardShortcuts from "../../../hooks/useKeyboardShortcuts";
import CalendarSidebar from "./CalendarSidebar";
import EventPopover from "./EventPopover";
import EventActionsMenu from "./EventActionsMenu";
import SearchResults from "./SearchResults";
import PrintCalendarDialog from "./PrintCalendarDialog";
import EventEditor, { EventEditorTarget } from "./EventEditor";
import { makeDaysView, makeWorkWeekView } from "./WorkWeekView";
import { calendarColor, eventMoved, loadCalendarGroups, loadCalendars, loadEvents, makeSelectCalendarEvents, selectCalendarLoadFailed, selectCalendarLoading, setView, updateCalendarPrefs, updateEvent } from "../calendarSlice";
import { AGENDA_DAYS, applyWeekStart, browserTimeZone, dateToGraphDate, dayjs, formatDayRange, ianaTimeZone, roundToStep, setDayjsLocale, toZoneWallTime, viewRange, weekNumber, workWeekRange } from "../dates";
import { isSharedCalendarId } from "../prefs";
import { createLocalizer } from "../localizer";
import { isAllDaySelection, isWorkingTime, timePattern, workingTime } from "../eventUtils";
import { loadCategories } from "../../mail/mailSlice";
import type { CalendarEvent, CalendarViewName, NewEventState } from "../types";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";

// Split view: one column per visible calendar
type CalendarResource = { id: string; title: string; color: string };

const DnDCalendar = withDragAndDrop<CalendarEvent, CalendarResource>(BigCalendar as any);

const VIEWS: Array<{ value: CalendarViewName; label: string; rbc: View }> = [
  { value: "day", label: "Day", rbc: Views.DAY },
  { value: "work_week", label: "Work week", rbc: Views.WORK_WEEK },
  { value: "week", label: "Week", rbc: Views.WEEK },
  { value: "month", label: "Month", rbc: Views.MONTH },
  { value: "agenda", label: "Agenda", rbc: Views.AGENDA },
];

// Hour height per time step, so the smallest slot never gets thinner than a line of text
const HOUR_HEIGHT: Record<number, number> = { 15: 96, 30: 56, 60: 40 };
// How long a click on an event waits for a second one
const DOUBLE_CLICK_MS = 250;
// Below this an event only has room for its subject
const SHORT_EVENT_MINUTES = 45;

// The id lets the context menu find the event of a clicked element
const EventLabel = ({ event, title }: EventProps<CalendarEvent>) => <span data-event-id={event.id}>{title}</span>;

const AgendaEvent = ({ event, title }: EventProps<CalendarEvent>) => (
  <span className="gn-agenda-event" data-event-id={event.id}>
    <span className="gn-agenda-dot" style={{ backgroundColor: event.color }} />
    <span>{title}</span>
    {event.location?.displayName && <span className="gn-agenda-location">{event.location.displayName}</span>}
  </span>
);

const ResourceLabel = ({ label, resource }: ResourceHeaderProps<CalendarResource>) => (
  <span className="gn-resource">
    <span className="gn-agenda-dot" style={{ backgroundColor: resource.color }} />
    <span>{label}</span>
  </span>
);

function titleFor(view: CalendarViewName, date: Date, weekStartsOn: number, workDays: number[], dayCount: number, language: string): string {
  if (view === "month") return dayjs(date).format("MMMM YYYY");
  const { start, end } = viewRange(view, date, weekStartsOn, dayCount);
  const shown = view === "work_week" ? workWeekRange(date, weekStartsOn, workDays) : [start, dayjs(end).subtract(1, "minute").toDate()];
  const s = dayjs(shown[0]);
  const e = dayjs(shown[shown.length - 1]);
  return s.isSame(e, "day") ? s.format("dddd, LL") : formatDayRange(s, e, language);
}

const CalendarView = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ view?: string; date?: string }>();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"), { noSsr: true });
  const { setQuery } = useSearchContext();

  const { view: storedView, prefs, calendarsLoaded, visibleCalendarIds, calendars } = useTypeSelector(state => state.calendar);
  const mailboxWorkingHours = useTypeSelector(state => state.settings.mailboxSettings.workingHours);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const loading = useTypeSelector(selectCalendarLoading);
  const loadFailed = useTypeSelector(selectCalendarLoadFailed);
  const selectEvents = useMemo(() => makeSelectCalendarEvents(theme.palette.primary.main), [theme.palette.primary.main]);
  const events = useTypeSelector(selectEvents);
  // null until the dayjs locale is loaded, so the grid never renders with English formats first
  const [localeReady, setLocaleReady] = useState<string | null>(null);
  // inGrid: the event was on screen when it was opened, so it closes once it disappears
  const [popover, setPopover] = useState<{ event: CalendarEvent; position: { top: number; left: number }; inGrid: boolean } | null>(null);
  const [editor, setEditor] = useState<EventEditorTarget | null>(null);
  const [contextMenu, setContextMenu] = useState<{ event: CalendarEvent; position: { top: number; left: number } } | null>(null);
  const [viewMenu, setViewMenu] = useState<HTMLElement | null>(null);
  const [daysMenu, setDaysMenu] = useState<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const gridScroll = useRef<number | null>(null);
  const pendingPopover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [printing, setPrinting] = useState(false);

  // Seven columns don't fit a phone
  const preferredView: CalendarViewName = isMobile && (storedView === "week" || storedView === "work_week") ? "day" : storedView;
  const view: CalendarViewName = (VIEWS.find(v => v.value === params.view)?.value) || preferredView;
  const date = useMemo(() => {
    const parsed = params.date ? dayjs(params.date) : null;
    return parsed && parsed.isValid() ? parsed.toDate() : new Date();
  }, [params.date]);
  const maxDayCount = isMobile ? 3 : 7;
  const dayCount = Math.min(Math.max(prefs.dayCount || 1, 1), maxDayCount);
  const timeGrid = view === "day" || view === "week" || view === "work_week";
  const canSplit = timeGrid && !isMobile && visibleCalendarIds.length > 1;
  const split = canSplit && prefs.splitView;

  // Rebuild when App changes the dayjs locale
  useEffect(() => {
    setDayjsLocale(i18n.language).then(setLocaleReady);
  }, [i18n.language]);

  const localizer = useMemo(() => {
    if (localeReady) dayjs.locale(localeReady);
    // Week start comes from the preference, not the locale
    applyWeekStart(prefs.weekStartsOn);
    return createLocalizer(prefs.weekStartsOn);
  }, [localeReady, prefs.weekStartsOn]);

  const working = useMemo(() => workingTime(mailboxWorkingHours, prefs, date), [mailboxWorkingHours, prefs.workDays.join(","), prefs.workDayStart, prefs.workDayEnd, date]);
  const workDays = working.days;
  const workDaysKey = workDays.join(",");
  const views = useMemo(() => ({
    day: dayCount > 1 ? makeDaysView(dayCount) : true, work_week: makeWorkWeekView(workDays, prefs.weekStartsOn), week: true, month: true, agenda: true,
  }), [workDaysKey, prefs.weekStartsOn, dayCount]);

  const resources = useMemo<CalendarResource[] | undefined>(() => split
    ? calendars.filter(c => visibleCalendarIds.includes(c.id!)).map(c => ({ id: c.id!, title: c.name || "", color: calendarColor(c, theme.palette.primary.main, calendars) }))
    : undefined, [split, calendars, visibleCalendarIds.join(","), theme.palette.primary.main]);

  useEffect(() => {
    dispatch(loadCalendars());
    dispatch(loadCalendarGroups());
    dispatch(loadCategories());
  }, []);

  // "Schedule meeting" from contacts, a message dropped on the calendar
  useEffect(() => {
    const newEvent = (location.state as { newEvent?: NewEventState } | null)?.newEvent;
    if (!newEvent) return;
    const start = roundToStep(dayjs());
    setEditor({ mode: "create", start: start.toDate(), end: start.add(prefs.defaultDuration, "minute").toDate(), attendees: newEvent.attendees || [], subject: newEvent.subject, body: newEvent.body });
    navigate({ pathname: `/calendar/${view}/${dayjs(date).format("YYYY-MM-DD")}`, search: location.search }, { replace: true, state: null });
  }, [location.state, navigate, view, date, prefs.defaultDuration]);

  useEffect(() => {
    if (!params.view || !params.date) {
      navigate({ pathname: `/calendar/${view}/${dayjs(date).format("YYYY-MM-DD")}`, search: location.search }, { replace: true });
    } else if (view !== storedView && view !== preferredView) {
      // The phone fallback must not replace the stored view
      dispatch(setView(view));
    }
  }, [params.view, params.date, view]);

  const range = useMemo(() => viewRange(view, date, prefs.weekStartsOn, dayCount), [view, date, prefs.weekStartsOn, dayCount]);

  useEffect(() => {
    if (!calendarsLoaded || visibleCalendarIds.length === 0) return;
    const load = dispatch(loadEvents({ start: range.start.toISOString(), end: range.end.toISOString() }));
    // The range or the shown calendars changed before the answer came
    return () => load.abort();
  }, [calendarsLoaded, visibleCalendarIds.join(","), range.start.getTime(), range.end.getTime()]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && visibleCalendarIds.length) {
        dispatch(loadEvents({ start: range.start.toISOString(), end: range.end.toISOString(), background: true }));
      }
    }, 120000);
    return () => clearInterval(timer);
  }, [range.start.getTime(), range.end.getTime(), visibleCalendarIds.join(",")]);

  // First and last day on screen, for the mini calendar
  const shown = useMemo(() => {
    if (view === "month") return { start: dayjs(date).startOf("month").toDate(), end: dayjs(date).endOf("month").toDate() };
    if (view === "work_week") {
      const days = workWeekRange(date, prefs.weekStartsOn, workDays);
      return { start: days[0], end: days[days.length - 1] };
    }
    return { start: range.start, end: dayjs(range.end).subtract(1, "minute").toDate() };
  }, [view, date, range, prefs.weekStartsOn, workDaysKey]);

  useGlobalSearch(t("Search events"), q => setSearch(q.trim()), () => setSearch(""));

  // The search in ?q= stays while moving through the calendar
  const go = (newView: CalendarViewName, newDate: Date) => navigate({ pathname: `/calendar/${newView}/${dayjs(newDate).format("YYYY-MM-DD")}`, search: location.search });

  const reload = () => {
    if (!calendarsLoaded) dispatch(loadCalendars());
    else dispatch(loadEvents({ start: range.start.toISOString(), end: range.end.toISOString() }));
  };

  // Steps by what is on screen, so nothing is skipped or shown twice
  const navigateBy = (delta: number) => {
    if (view === "month") return go(view, dayjs(date).add(delta, "month").toDate());
    const days = view === "day" ? dayCount : view === "agenda" ? AGENDA_DAYS : 7;
    go(view, dayjs(date).add(delta * days, "day").toDate());
  };

  // Without ?q=, or the search would be applied again from the new location
  const leaveSearch = (target: Date) => {
    setSearch("");
    setQuery("");
    navigate({ pathname: `/calendar/${view}/${dayjs(target).format("YYYY-MM-DD")}`, search: withQuery(location.search, "") });
  };

  const handleSelectSlot = (slot: SlotInfo) => {
    setPopover(null);
    // In the split view the column decides the calendar
    const column = calendars.find(c => c.id === slot.resourceId);
    const calendarId = column && !isSharedCalendarId(column.id) && column.canEdit !== false ? column.id : undefined;
    // All-day row or multi-day month selection, end is exclusive
    if (isAllDaySelection(view, slot)) {
      setEditor({ mode: "create", start: slot.start, end: slot.end, allDay: true, calendarId });
      return;
    }
    if (view === "month") {
      // Single day: next full hour
      const start = dayjs(slot.start).hour(Math.min(dayjs().hour() + 1, 23)).minute(0).second(0).millisecond(0);
      setEditor({ mode: "create", start: start.toDate(), end: start.add(prefs.defaultDuration, "minute").toDate() });
      return;
    }
    // A click covers a single slot, only a dragged range sets the length
    const end = slot.action === "select" ? slot.end : dayjs(slot.start).add(prefs.defaultDuration, "minute").toDate();
    setEditor({ mode: "create", start: slot.start, end, calendarId });
  };

  const popoverAt = (event: CalendarEvent, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    return { event, position: { top: rect.bottom + 4, left: Math.max(Math.min(rect.left, window.innerWidth - 380), 0) }, inGrid: events.some(x => x.id === event.id) };
  };

  const openPopover = (event: CalendarEvent, anchor: HTMLElement) => setPopover(popoverAt(event, anchor));

  // The store has later changes than the copy from the click
  const popoverEvent = popover ? events.find(x => x.id === popover.event.id && x.calendarId === popover.event.calendarId) : undefined;

  useEffect(() => {
    if (popover?.inGrid && !popoverEvent) setPopover(null);
  }, [popover, popoverEvent]);

  // Each time grid view is its own component and would start at the working hours again
  const rememberScroll = (e: React.UIEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (target.classList?.contains("rbc-time-content")) gridScroll.current = target.scrollTop;
  };

  useLayoutEffect(() => {
    const content = gridRef.current?.querySelector(".rbc-time-content");
    if (content && gridScroll.current !== null) content.scrollTop = gridScroll.current;
  }, [view, dayCount, split, localeReady, search]);

  const cancelPendingPopover = () => {
    if (pendingPopover.current) clearTimeout(pendingPopover.current);
    pendingPopover.current = null;
  };

  useEffect(() => cancelPendingPopover, []);

  // The popover covers the grid, so it waits until the click cannot become a double click
  const handleSelectEvent = (event: CalendarEvent, e: React.SyntheticEvent) => {
    cancelPendingPopover();
    const next = popoverAt(event, e.currentTarget as HTMLElement);
    if (event.readOnly || event.isCancelled) return setPopover(next);
    pendingPopover.current = setTimeout(() => {
      pendingPopover.current = null;
      setPopover(next);
    }, DOUBLE_CLICK_MS);
  };

  const handleDoubleClickEvent = (event: CalendarEvent) => {
    if (event.readOnly || event.isCancelled) return;
    cancelPendingPopover();
    setPopover(null);
    setEditor({ mode: "edit", event, scope: "occurrence" });
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    const host = (e.target as HTMLElement).closest(".rbc-event, .rbc-agenda-event-cell");
    const id = host?.querySelector("[data-event-id]")?.getAttribute("data-event-id");
    const event = id ? events.find(x => x.id === id) : undefined;
    if (!event) return;
    e.preventDefault();
    cancelPendingPopover();
    setPopover(null);
    setContextMenu({ event, position: { top: e.clientY, left: e.clientX } });
  };

  const moveOrResize = useCallback(async ({ event, start, end, isAllDay, resourceId }: EventInteractionArgs<CalendarEvent>) => {
    if (event.isOrganizer === false) {
      dispatch(pushAlertStack({ message: t("Only the organizer can move this event"), severity: "warning" }));
      return;
    }
    // Graph cannot move an event between calendars
    if (split && resourceId && resourceId !== event.calendarId) {
      dispatch(pushAlertStack({ message: t("Events cannot be moved to another calendar"), severity: "warning" }));
      return;
    }
    // isAllDay is only set for the all-day row, undefined means a timed drop
    const allDay = isAllDay ?? (view === "month" ? Boolean(event.isAllDay) : false);
    const s = dayjs(start);
    let e = dayjs(end);
    if (allDay && e.isSame(s, "day")) e = s.add(1, "day").startOf("day");
    if (!allDay && event.isAllDay) e = s.add(prefs.defaultDuration, "minute");
    // Timed events stay in the zone they were created in
    const zone = (!allDay && ianaTimeZone(event.originalStartTimeZone)) || browserTimeZone();
    const startGraph = dateToGraphDate(allDay ? s : toZoneWallTime(s, zone), allDay, zone);
    const endGraph = dateToGraphDate(allDay ? e : toZoneWallTime(e, zone), allDay, zone);
    dispatch(eventMoved({ id: event.id!, start: startGraph, end: endGraph, isAllDay: allDay }));
    const result = await dispatch(updateEvent({ event: { id: event.id!, start: startGraph, end: endGraph, isAllDay: allDay }, silent: true }));
    if (updateEvent.rejected.match(result)) {
      dispatch(loadEvents({ start: range.start.toISOString(), end: range.end.toISOString() }));
    }
  }, [range, dispatch, view, prefs.defaultDuration, t, split]);

  const eventPropGetter = useCallback((event: CalendarEvent) => {
    const classes: string[] = [];
    if (event.sensitivity === "private") classes.push("gn-event-private");
    if (event.showAs === "tentative" || event.responseStatus?.response === "tentativelyAccepted") classes.push("gn-event-tentative");
    if (event.responseStatus?.response === "declined") classes.push("gn-event-declined");
    if (event.isCancelled) classes.push("gn-event-cancelled");
    if (!event.isAllDay && dayjs(event.end_).diff(event.start_, "minute") < SHORT_EVENT_MINUTES) classes.push("gn-event-short");
    // The agenda puts these on the whole table row, which keeps the plain background
    if (view === "agenda") return { className: classes.join(" ") };
    return {
      className: classes.join(" "),
      style: { backgroundColor: event.color, color: theme.palette.getContrastText(event.color), borderLeftColor: "rgba(0,0,0,0.25)" },
    };
  }, [theme, view]);

  const slotPropGetter = useCallback((slotDate: Date) => ({ className: isWorkingTime(working, slotDate) ? undefined : "gn-nonworking" }), [working]);
  const scrollToTime = useMemo(() => dayjs().startOf("day").add(Math.max(working.start - 60, 0), "minute").toDate(), [working.start]);

  useKeyboardShortcuts([
    { key: "n", handler: () => setEditor({ mode: "create", start: roundToStep(dayjs()).toDate(), end: roundToStep(dayjs()).add(prefs.defaultDuration, "minute").toDate() }) },
    { key: "t", handler: () => go(view, new Date()) },
    { key: "ArrowLeft", handler: () => navigateBy(-1) },
    { key: "ArrowRight", handler: () => navigateBy(1) },
    { key: "1", handler: () => go("day", date) },
    { key: "2", handler: () => go("work_week", date) },
    { key: "3", handler: () => go("week", date) },
    { key: "4", handler: () => go("month", date) },
    { key: "5", handler: () => go("agenda", date) },
  ], !editor && !printing);

  const dark = theme.palette.mode === "dark";
  const cssVars = {
    "--gn-divider": theme.palette.divider,
    "--gn-text": theme.palette.text.primary,
    "--gn-text-secondary": theme.palette.text.secondary,
    "--gn-primary": theme.palette.primary.main,
    "--gn-paper": theme.palette.background.paper,
    "--gn-background": theme.palette.background.default,
    "--gn-hour-height": `${HOUR_HEIGHT[prefs.timeStep] || 40}px`,
    "--gn-today": dark ? "rgba(79,120,199,0.14)" : "rgba(29,75,153,0.07)",
    "--gn-offrange": dark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.025)",
    "--gn-nonworking": dark ? "rgba(255,255,255,0.025)" : "rgba(0,0,0,0.02)",
    "--gn-selection": dark ? "rgba(79,120,199,0.4)" : "rgba(29,75,153,0.2)",
  } as React.CSSProperties;

  const components = useMemo(() => ({
    event: EventLabel,
    agenda: { event: AgendaEvent },
    resourceHeader: ResourceLabel,
    // Week number in the first cell of each month row
    ...(prefs.showWeekNumbers ? {
      month: {
        dateHeader: ({ date: d, label, drilldownView, onDrillDown }: { date: Date; label: string; drilldownView?: string | null; onDrillDown: (e: React.MouseEvent) => void }) => (
          <Box component="span" sx={{ display: "flex", justifyContent: "space-between", gap: 0.5 }}>
            {dayjs(d).day() === prefs.weekStartsOn
              ? <Box component="span" sx={{ color: "text.secondary", fontSize: 10 }} aria-label={t("Week {{n}}", { n: weekNumber(d, prefs.weekStartsOn) })}>{weekNumber(d, prefs.weekStartsOn)}</Box>
              : <span />}
            {drilldownView
              ? <button type="button" className="rbc-button-link" onClick={onDrillDown}>{label}</button>
              : <span>{label}</span>}
          </Box>
        ),
      },
    } : {}),
  }), [prefs.showWeekNumbers, prefs.weekStartsOn, t]);

  const formats = useMemo(() => ({
    timeGutterFormat: (d: Date) => dayjs(d).format(timeFormat),
    eventTimeRangeFormat: ({ start, end }: { start: Date; end: Date }) => `${dayjs(start).format(timeFormat)} – ${dayjs(end).format(timeFormat)}`,
    eventTimeRangeStartFormat: ({ start }: { start: Date }) => `${dayjs(start).format(timeFormat)} –`,
    eventTimeRangeEndFormat: ({ end }: { end: Date }) => `– ${dayjs(end).format(timeFormat)}`,
    selectRangeFormat: ({ start, end }: { start: Date; end: Date }) => `${dayjs(start).format(timeFormat)} – ${dayjs(end).format(timeFormat)}`,
    // A single day has the room for the full weekday
    dayFormat: (d: Date) => dayjs(d).format(view === "day" && dayCount === 1 ? "dddd D" : "ddd D"),
    dayHeaderFormat: (d: Date) => dayjs(d).format("dddd, LL"),
    agendaDateFormat: (d: Date) => dayjs(d).format("ddd, LL"),
    agendaTimeFormat: (d: Date) => dayjs(d).format(timeFormat),
    agendaTimeRangeFormat: ({ start, end }: { start: Date; end: Date }) => `${dayjs(start).format(timeFormat)} – ${dayjs(end).format(timeFormat)}`,
    dayRangeHeaderFormat: ({ start, end }: { start: Date; end: Date }) => `${dayjs(start).format("LL")} – ${dayjs(end).format("LL")}`,
  }), [timeFormat, view, dayCount]);

  const sidebar = (
    <CalendarSidebar date={date} onDateChange={d => { go(view, d); setDrawerOpen(false); }} shown={shown} />
  );

  const currentView = VIEWS.find(v => v.value === view)!;
  const title = localeReady ? titleFor(view, date, prefs.weekStartsOn, workDays, dayCount, i18n.language) : "";
  const dayCountLabel = (count: number) => count === 1 ? t("1 day") : t("{{count}} days", { count });
  const messages = useMemo(() => ({
    today: t("Today"), previous: t("Back"), next: t("Next"), month: t("Month"), week: t("Week"), work_week: t("Work week"), day: t("Day"), agenda: t("Agenda"),
    date: t("Date"), time: t("Time"), event: t("Event"), allDay: t("All day"), noEventsInRange: t("There are no events in this range."),
    showMore: (count: number) => t("+{{count}} more", { count }),
  }), [t]);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <Box className="gn-no-print" role="toolbar" aria-label={t("Calendar actions")} sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.5, minHeight: 48, borderBottom: 1, borderColor: "divider", bgcolor: "background.paper", flexWrap: "wrap" }}>
        <Tooltip title={t("Toggle sidebar")}>
          <IconButton size="small" onClick={() => isMobile ? setDrawerOpen(true) : dispatch(updateCalendarPrefs({ sidebarVisible: !prefs.sidebarVisible }))} aria-label={t("Toggle sidebar")}><MenuOpen /></IconButton>
        </Tooltip>
        <Button variant="contained" startIcon={<Add />} onClick={() => setEditor({ mode: "create", start: roundToStep(dayjs()).toDate(), end: roundToStep(dayjs()).add(prefs.defaultDuration, "minute").toDate() })} sx={{ whiteSpace: "nowrap" }}>
          {t("New event")}
        </Button>
        <Button size="small" color="inherit" startIcon={<Today />} onClick={() => go(view, new Date())}>{t("Today")}</Button>
        <ButtonGroup size="small" variant="text" color="inherit">
          <IconButton size="small" onClick={() => navigateBy(-1)} aria-label={t("Back")}><ChevronLeft /></IconButton>
          <IconButton size="small" onClick={() => navigateBy(1)} aria-label={t("Next")}><ChevronRight /></IconButton>
        </ButtonGroup>
        <Typography variant="h6" sx={{ fontWeight: 600, fontSize: 16, mx: 1, whiteSpace: "nowrap" }}>{title}</Typography>
        {prefs.showWeekNumbers && view !== "month" && view !== "agenda" && (
          <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
            {t("Week {{n}}", { n: weekNumber(date, prefs.weekStartsOn) })}
          </Typography>
        )}
        {loading && <CircularProgress size={16} />}
        <Box sx={{ flex: 1 }} />
        <Tooltip title={t("Print")}>
          <IconButton size="small" onClick={() => setPrinting(true)} aria-label={t("Print")} aria-haspopup="dialog"><Print fontSize="small" /></IconButton>
        </Tooltip>
        {canSplit && (
          <Tooltip title={t("Split view")}>
            <IconButton size="small" color={split ? "primary" : "default"} onClick={() => dispatch(updateCalendarPrefs({ splitView: !prefs.splitView }))} aria-label={t("Split view")} aria-pressed={split}><ViewColumnOutlined fontSize="small" /></IconButton>
          </Tooltip>
        )}
        {view === "day" && (
          <>
            <Button size="small" color="inherit" endIcon={<KeyboardArrowDown />} onClick={e => setDaysMenu(e.currentTarget)} aria-label={t("Number of days")} aria-haspopup="menu" sx={{ whiteSpace: "nowrap" }}>{dayCountLabel(dayCount)}</Button>
            <Menu anchorEl={daysMenu} open={Boolean(daysMenu)} onClose={() => setDaysMenu(null)}>
              {Array.from({ length: maxDayCount }, (_, i) => i + 1).map(count => (
                <MenuItem key={count} selected={count === dayCount} onClick={() => { dispatch(updateCalendarPrefs({ dayCount: count })); setDaysMenu(null); }}>{dayCountLabel(count)}</MenuItem>
              ))}
            </Menu>
          </>
        )}
        {isMobile ? (
          <>
            <Button size="small" color="inherit" endIcon={<KeyboardArrowDown />} onClick={e => setViewMenu(e.currentTarget)}>{t(currentView.label)}</Button>
            <Menu anchorEl={viewMenu} open={Boolean(viewMenu)} onClose={() => setViewMenu(null)}>
              {VIEWS.map(v => <MenuItem key={v.value} selected={v.value === view} onClick={() => { go(v.value, date); setViewMenu(null); }}>{t(v.label)}</MenuItem>)}
            </Menu>
          </>
        ) : (
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(_e, v: CalendarViewName | null) => v && go(v, date)} aria-label={t("View")}>
            {VIEWS.map(v => <ToggleButton key={v.value} value={v.value} sx={{ px: 1.5, textTransform: "none" }}>{t(v.label)}</ToggleButton>)}
          </ToggleButtonGroup>
        )}
      </Box>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {prefs.sidebarVisible && !isMobile && (
          <Box className="gn-no-print" sx={{ width: 264, flexShrink: 0, borderRight: 1, borderColor: "divider", bgcolor: "background.paper" }}>
            {sidebar}
          </Box>
        )}
        <Drawer className="gn-no-print" open={isMobile && drawerOpen} onClose={() => setDrawerOpen(false)} PaperProps={{ sx: { width: 280, maxWidth: "90vw" } }}>
          {sidebar}
        </Drawer>
        <Box ref={gridRef} className="gn-calendar" sx={{ flex: 1, minWidth: 0, p: 1.5, bgcolor: "background.default" }} style={cssVars} onContextMenu={handleContextMenu} onScrollCapture={rememberScroll}>
          <Typography className="gn-print-only" variant="h6" sx={{ mb: 1 }}>{title}</Typography>
          {loadFailed && (
            <Alert className="gn-no-print" severity="error" sx={{ mb: 1 }} action={<Button color="inherit" size="small" onClick={reload}>{t("Retry")}</Button>}>
              {t("The calendar could not be loaded.")}
            </Alert>
          )}
          {localeReady && search && (
            <SearchResults query={search} timeFormat={timeFormat} onSelect={openPopover} onGoTo={leaveSearch} />
          )}
          {localeReady && !search && <DnDCalendar
            localizer={localizer}
            culture={localeReady}
            events={events}
            date={date}
            view={currentView.rbc}
            views={views}
            onNavigate={d => go(view, d)}
            onDrillDown={d => go("day", d)}
            onView={v => { const found = VIEWS.find(x => x.rbc === v); if (found) go(found.value, date); }}
            startAccessor="start_"
            endAccessor="end_"
            titleAccessor={e => e.subject || t("(No title)")}
            allDayAccessor={e => Boolean(e.isAllDay)}
            tooltipAccessor={e => `${e.subject || ""}${e.location?.displayName ? ` · ${e.location.displayName}` : ""}`}
            selectable
            resizable
            popup
            step={prefs.timeStep}
            timeslots={60 / prefs.timeStep}
            scrollToTime={scrollToTime}
            showMultiDayTimes
            length={AGENDA_DAYS - 1}
            resources={resources}
            resourceIdAccessor="id"
            resourceTitleAccessor="title"
            resourceAccessor="calendarId"
            onSelectSlot={handleSelectSlot}
            onSelectEvent={handleSelectEvent}
            onDoubleClickEvent={handleDoubleClickEvent}
            onEventDrop={moveOrResize}
            onEventResize={moveOrResize}
            draggableAccessor={e => e.isOrganizer !== false && !e.readOnly && !e.isCancelled}
            resizableAccessor={e => e.isOrganizer !== false && !e.readOnly && !e.isCancelled}
            eventPropGetter={eventPropGetter}
            slotPropGetter={slotPropGetter}
            messages={messages}
            components={components}
            formats={formats}
          />}
        </Box>
      </Box>
      {popover && (
        <EventPopover
          event={popoverEvent || popover.event}
          anchorPosition={popover.position}
          onClose={() => setPopover(null)}
          onEdit={scope => { setEditor({ mode: "edit", event: popoverEvent || popover.event, scope }); setPopover(null); }}
        />
      )}
      {contextMenu && (
        <EventActionsMenu
          event={contextMenu.event}
          anchorPosition={contextMenu.position}
          onClose={() => setContextMenu(null)}
          onOpen={() => setEditor({ mode: "edit", event: contextMenu.event, scope: "occurrence" })}
        />
      )}
      {editor && <EventEditor target={editor} onClose={() => setEditor(null)} />}
      {printing && <PrintCalendarDialog shown={shown} timeFormat={timeFormat} onClose={() => setPrinting(false)} />}
      {calendarsLoaded && calendars.length === 0 && (
        <Typography sx={{ p: 2 }} color="text.secondary">{t("No calendars found")}</Typography>
      )}
    </Box>
  );
};

export default CalendarView;
