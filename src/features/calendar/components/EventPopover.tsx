// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Chip, Divider, IconButton, Link, Menu, MenuItem, Popover, Tooltip, Typography } from "@mui/material";
import { Close, DeleteOutline, Edit, EventAvailable, EventBusy, HelpOutline, LocationOnOutlined, LockOutlined, MoreHoriz, PendingOutlined, PeopleAltOutlined, Public, Repeat, Schedule, Videocam } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { deleteEvent, deleteFollowing, DeleteMode, loadEventDetails } from "../calendarSlice";
import { deleteModeFor, safeHttpUrl, timePattern } from "../eventUtils";
import { isSharedCalendarId } from "../prefs";
import { formatEventRange, graphEventRange, originalZoneRange } from "../dates";
import type { CalendarEvent } from "../types";
import { presetColor } from "../../mail/categories";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import DeclineDeleteDialog from "./DeclineDeleteDialog";
import CancelMeetingDialog from "./CancelMeetingDialog";
import EventActionsMenu from "./EventActionsMenu";
import RsvpBar from "./RsvpBar";
import type { EditScope } from "./EventEditor";
import { describeRecurrence } from "./RecurrenceEditor";
import AddToContactsButton from "../../contacts/components/AddToContacts";

const SHOWN_ATTENDEES = 6;

function responseIcon(response: string | null | undefined, t: (key: string) => string) {
  switch (response) {
  case "accepted": return <Tooltip title={t("Accepted")}><EventAvailable sx={{ fontSize: 16 }} color="success" aria-label={t("Accepted")} /></Tooltip>;
  case "tentativelyAccepted": return <Tooltip title={t("Tentative")}><HelpOutline sx={{ fontSize: 16 }} color="warning" aria-label={t("Tentative")} /></Tooltip>;
  case "declined": return <Tooltip title={t("Declined")}><EventBusy sx={{ fontSize: 16 }} color="error" aria-label={t("Declined")} /></Tooltip>;
  default: return <Tooltip title={t("No response")}><PendingOutlined sx={{ fontSize: 16 }} color="disabled" aria-label={t("No response")} /></Tooltip>;
  }
}

type EventPopoverProps = {
  event: CalendarEvent;
  anchorPosition: { top: number; left: number };
  onClose: () => void;
  onEdit: (scope: EditScope) => void;
};

const EventPopover = ({ event: snapshot, anchorPosition, onClose, onEdit }: EventPopoverProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  // The prop is a snapshot from the click; the store has later changes
  const stored = useTypeSelector(state => state.calendar.events[snapshot.calendarId]?.find(e => e.id === snapshot.id));
  const event = useMemo<CalendarEvent>(() => {
    if (!stored) return snapshot;
    const { start, end } = graphEventRange(stored);
    return { ...snapshot, ...stored, start_: start, end_: end };
  }, [snapshot, stored]);
  const calendar = useTypeSelector(state => state.calendar.calendars.find(c => c.id === event.calendarId));
  const categories = useTypeSelector(state => state.mail.categories);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  // Occurrences don't carry the pattern, the series master does
  const masterId = event.type === "seriesMaster" ? event.id : event.seriesMasterId;
  const recurrence = useTypeSelector(state => event.recurrence || (masterId ? state.calendar.details[masterId]?.recurrence : undefined));
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [scopeMenu, setScopeMenu] = useState<{ anchor: HTMLElement; action: "edit" | "delete" } | null>(null);
  const [confirm, setConfirm] = useState<EditScope | null>(null);

  const recurring = event.type === "occurrence" || event.type === "exception" || event.type === "seriesMaster";
  const readOnly = Boolean(event.readOnly);
  const cancelled = Boolean(event.isCancelled);
  const isOrganizer = event.isOrganizer !== false && !readOnly;
  const canRespond = !isOrganizer && !readOnly && !cancelled;
  // Only the organizer can end a series early
  const canSplit = isOrganizer && Boolean(event.seriesMasterId);
  const attendees = event.attendees || [];
  const hasAttendees = attendees.length > 0;
  const deleteMode = deleteModeFor(event);
  const originalZone = originalZoneRange(event, timeFormat);
  const joinUrl = safeHttpUrl(event.onlineMeeting?.joinUrl || event.onlineMeetingUrl);

  useEffect(() => {
    if (masterId && !recurrence && !isSharedCalendarId(event.calendarId)) dispatch(loadEventDetails(masterId));
  }, [masterId]);

  const withScope = (action: "edit" | "delete") => (e: React.MouseEvent<HTMLElement>) => {
    if (recurring) setScopeMenu({ anchor: e.currentTarget, action });
    else if (action === "edit") onEdit("occurrence");
    else setConfirm("occurrence");
  };

  const chooseScope = (scope: EditScope) => {
    const action = scopeMenu?.action;
    setScopeMenu(null);
    if (action === "edit") onEdit(scope);
    else setConfirm(scope);
  };

  // Ending a series early updates the meeting instead of cancelling it
  const cancels = hasAttendees && isOrganizer && confirm !== "following";

  const handleDelete = async (mode: DeleteMode, message?: string) => {
    if (confirm === "following" && event.seriesMasterId) {
      const result = await dispatch(deleteFollowing({ occurrenceId: event.id!, masterId: event.seriesMasterId }));
      if (deleteFollowing.fulfilled.match(result)) onClose();
      return;
    }
    const id = confirm === "series" && event.seriesMasterId ? event.seriesMasterId : event.id!;
    const result = await dispatch(deleteEvent({ id, mode, comment: message || undefined }));
    if (deleteEvent.fulfilled.match(result)) onClose();
  };

  // A cancelled series goes as a whole, a single cancelled occurrence is an exception
  const removeCancelled = async () => {
    const id = event.type === "occurrence" && event.seriesMasterId ? event.seriesMasterId : event.id!;
    const result = await dispatch(deleteEvent({ id, mode: "delete" }));
    if (deleteEvent.fulfilled.match(result)) onClose();
  };

  return (
    <Popover open anchorReference="anchorPosition" anchorPosition={anchorPosition} onClose={onClose} PaperProps={{ sx: { width: 360, maxWidth: "95vw" } }}>
      <Box sx={{ height: 6, bgcolor: event.color }} />
      <Box sx={{ p: 2 }}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
          <Typography variant="h6" sx={{ flex: 1, lineHeight: 1.3, wordBreak: "break-word" }}>
            {event.sensitivity === "private" && <LockOutlined fontSize="small" sx={{ verticalAlign: "middle", mr: 0.5 }} />}
            {event.subject || t("(No title)")}
          </Typography>
          {isOrganizer && !cancelled && <Tooltip title={t("Edit")}><IconButton size="small" onClick={withScope("edit")} aria-label={t("Edit")}><Edit fontSize="small" /></IconButton></Tooltip>}
          {canRespond && <Tooltip title={t("Details")}><IconButton size="small" onClick={() => onEdit("occurrence")} aria-label={t("Details")}><Edit fontSize="small" /></IconButton></Tooltip>}
          {!readOnly && !cancelled && <Tooltip title={t("Delete")}><IconButton size="small" onClick={withScope("delete")} aria-label={t("Delete")}><DeleteOutline fontSize="small" /></IconButton></Tooltip>}
          <Tooltip title={t("More actions")}><IconButton size="small" onClick={e => setActions(e.currentTarget)} aria-label={t("More actions")} aria-haspopup="menu"><MoreHoriz fontSize="small" /></IconButton></Tooltip>
          <IconButton size="small" onClick={onClose} aria-label={t("Close")}><Close fontSize="small" /></IconButton>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 1, color: "text.secondary" }}>
          <Schedule fontSize="small" />
          <Typography variant="body2">{formatEventRange(event.start_, event.end_, Boolean(event.isAllDay), timeFormat)}</Typography>
        </Box>
        {originalZone && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 0.5, color: "text.secondary" }}>
            <Public fontSize="small" />
            <Typography variant="body2">{originalZone}</Typography>
          </Box>
        )}
        {recurring && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 0.5, color: "text.secondary" }}>
            <Repeat fontSize="small" />
            <Typography variant="body2">{recurrence ? describeRecurrence(recurrence, t) : t("Repeats")}</Typography>
          </Box>
        )}
        {event.location?.displayName && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 0.5, color: "text.secondary" }}>
            <LocationOnOutlined fontSize="small" />
            <Typography variant="body2">{event.location.displayName}</Typography>
          </Box>
        )}
        {joinUrl && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mt: 0.5 }}>
            <Videocam fontSize="small" color="action" />
            <Link href={joinUrl} target="_blank" rel="noopener noreferrer" variant="body2">{t("Join online meeting")}</Link>
          </Box>
        )}
        {hasAttendees && (
          <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.5, mt: 0.5, color: "text.secondary" }}>
            <PeopleAltOutlined fontSize="small" />
            <Box sx={{ minWidth: 0 }}>
              {event.organizer?.emailAddress?.name && <Typography variant="body2" sx={{ wordBreak: "break-word" }}>{event.organizer.emailAddress.name} ({t("Organizer")})</Typography>}
              {attendees.slice(0, SHOWN_ATTENDEES).map((a, i) => (
                <Box key={`${a.emailAddress?.address}/${i}`} sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                  {responseIcon(a.status?.response, t)}
                  <Typography variant="body2" noWrap>{a.emailAddress?.name || a.emailAddress?.address}</Typography>
                  {a.type === "optional" && <Typography variant="caption" sx={{ flexShrink: 0 }}>({t("Optional")})</Typography>}
                  <AddToContactsButton name={a.emailAddress?.name} address={a.emailAddress?.address} />
                </Box>
              ))}
              {attendees.length > SHOWN_ATTENDEES && <Typography variant="caption">{t("+{{count}} more", { count: attendees.length - SHOWN_ATTENDEES })}</Typography>}
            </Box>
          </Box>
        )}
        {Boolean(event.categories?.length) && (
          <Box sx={{ display: "flex", gap: 0.5, mt: 1, flexWrap: "wrap" }}>
            {event.categories!.map(c => <Chip key={c} size="small" label={c} icon={<Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: presetColor(categories.find(x => x.displayName === c)?.color), ml: 1 }} />} />)}
          </Box>
        )}
        {event.bodyPreview && (
          <Typography variant="body2" sx={{ mt: 1.5, color: "text.secondary", whiteSpace: "pre-line", maxHeight: 96, overflow: "hidden" }}>{event.bodyPreview}</Typography>
        )}
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5 }}>{calendar?.name}</Typography>
      </Box>
      {cancelled && (
        <>
          <Divider />
          <Box sx={{ p: 1.5, display: "flex", alignItems: "center", gap: 1 }}>
            <EventBusy fontSize="small" color="error" />
            <Typography variant="body2" sx={{ flex: 1 }}>{t("This meeting was cancelled.")}</Typography>
            {!readOnly && <Button size="small" color="error" onClick={removeCancelled}>{t("Remove from calendar")}</Button>}
          </Box>
        </>
      )}
      {canRespond && (
        <>
          <Divider />
          <RsvpBar event={event} onDeclined={onClose} />
        </>
      )}
      {actions && <EventActionsMenu event={event} anchorEl={actions} onClose={() => setActions(null)} />}
      <Menu anchorEl={scopeMenu?.anchor} open={Boolean(scopeMenu)} onClose={() => setScopeMenu(null)}>
        <MenuItem onClick={() => chooseScope("occurrence")}>{scopeMenu?.action === "edit" ? t("This event") : t("Delete this event")}</MenuItem>
        {canSplit && <MenuItem onClick={() => chooseScope("following")}>{scopeMenu?.action === "edit" ? t("This and all following events") : t("Delete this and all following events")}</MenuItem>}
        <MenuItem onClick={() => chooseScope("series")}>{scopeMenu?.action === "edit" ? t("All events in the series") : t("Delete all events in the series")}</MenuItem>
      </Menu>
      <DeclineDeleteDialog
        open={Boolean(confirm) && deleteMode === "decline"}
        series={confirm === "series"}
        onDecline={message => handleDelete("decline", message)}
        onDeleteSilently={() => handleDelete("delete")}
        onClose={() => setConfirm(null)}
      />
      <CancelMeetingDialog
        open={Boolean(confirm) && deleteMode === "cancel" && cancels}
        series={confirm === "series"}
        onCancelMeeting={message => handleDelete("cancel", message)}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={Boolean(confirm) && deleteMode !== "decline" && !(deleteMode === "cancel" && cancels)}
        title={t("Delete event")}
        description={confirm === "series" ? t("All occurrences of this series will be deleted.") : confirm === "following" ? t("This event and all following events of the series will be deleted.") : t("This event will be deleted.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => handleDelete(deleteMode)}
        onClose={() => setConfirm(null)}
      />
    </Popover>
  );
};

export default EventPopover;
