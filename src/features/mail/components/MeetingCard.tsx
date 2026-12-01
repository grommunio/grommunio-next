// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2023-2024 grommunio GmbH

import {
  Box, Button, ButtonGroup, CircularProgress, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Menu, MenuItem, TextField, Typography,
} from "@mui/material";
import {
  ArrowDropDown, Check, Close, EventAvailable, EventBusy, EventOutlined, HelpOutline, LocationOnOutlined, Schedule, Update, WarningAmber,
} from "@mui/icons-material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Event, EventMessage } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { deleteEvent, getCalendarView, getEventFromEventMessage, respondToEvent, RespondOptions } from "../../../api/calendar";
import { EventReponseType } from "../../../types/calendar";
import { formatEventRange, graphDateToDate, graphEventRange } from "../../calendar/dates";
import { isOwnMeeting, meetingConflicts, proposedTime } from "../meetings";
import { backendOffers } from "../../calendar/account";
import { toDateTimeLocal } from "../utils-compose";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import { deleteMessages, selectOwnAddress } from "../mailSlice";

type MeetingCardProps = {
  message: EventMessage;
};

type CardStyle = { title: string; icon: JSX.Element; color: string };

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Meeting invitation")
// t("Meeting cancelled")
// t("Accepted")
// t("Tentatively accepted")
// t("Declined")
// t("Meeting")
function cardStyle(type?: string | null): CardStyle {
  switch (type) {
  case "meetingRequest": return { title: "Meeting invitation", icon: <EventOutlined />, color: "primary.main" };
  case "meetingCancelled": return { title: "Meeting cancelled", icon: <EventBusy />, color: "error.main" };
  case "meetingAccepted": return { title: "Accepted", icon: <EventAvailable />, color: "success.main" };
  // Graph spells the enum value this way
  case "meetingTenativelyAccepted":
  case "meetingTentativelyAccepted": return { title: "Tentatively accepted", icon: <HelpOutline />, color: "warning.main" };
  case "meetingDeclined": return { title: "Declined", icon: <EventBusy />, color: "error.main" };
  default: return { title: "Meeting", icon: <EventOutlined />, color: "primary.main" };
  }
}

// t("You accepted this meeting")
// t("You tentatively accepted this meeting")
// t("You declined this meeting")
const RESPONSES: Record<string, string> = {
  accepted: "You accepted this meeting",
  tentativelyAccepted: "You tentatively accepted this meeting",
  declined: "You declined this meeting",
};

const MAX_CONFLICTS = 3;

type ProposeDialogProps = {
  open: boolean;
  start: Date;
  end: Date;
  onClose: () => void;
  onPropose: (type: EventReponseType, time: NonNullable<RespondOptions["proposedNewTime"]>) => void;
};

const ProposeTimeDialog = ({ open, start, end, onClose, onPropose }: ProposeDialogProps) => {
  const { t } = useTranslation();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  useEffect(() => {
    if (!open) return;
    setFrom(toDateTimeLocal(start));
    setTo(toDateTimeLocal(end));
  }, [open]);

  const time = proposedTime(from, to);
  // Moving the start keeps the length of the meeting
  const changeFrom = (value: string) => {
    const length = new Date(to).getTime() - new Date(from).getTime();
    const next = new Date(value).getTime();
    if (length > 0 && !isNaN(next)) setTo(toDateTimeLocal(new Date(next + length)));
    setFrom(value);
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Propose new time")}</DialogTitle>
      <DialogContent>
        <TextField
          fullWidth
          autoFocus
          type="datetime-local"
          label={t("Start")}
          value={from}
          onChange={e => changeFrom(e.target.value)}
          InputLabelProps={{ shrink: true }}
          sx={{ mt: 1 }}
        />
        <TextField
          fullWidth
          type="datetime-local"
          label={t("End")}
          value={to}
          onChange={e => setTo(e.target.value)}
          error={!time}
          helperText={time ? t("The organizer decides whether the meeting is moved.") : t("The end must be after the start")}
          InputLabelProps={{ shrink: true }}
          inputProps={{ min: from }}
          sx={{ mt: 2 }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">{t("Cancel")}</Button>
        <Button disabled={!time} onClick={() => time && onPropose(EventReponseType.decline, time)}>{t("Decline and propose")}</Button>
        <Button variant="contained" disabled={!time} onClick={() => time && onPropose(EventReponseType.tentatively, time)}>{t("Tentative and propose")}</Button>
      </DialogActions>
    </Dialog>
  );
};

const MeetingCard = ({ message }: MeetingCardProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [comment, setComment] = useState("");
  const [showComment, setShowComment] = useState(false);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; type: EventReponseType } | null>(null);
  const [event, setEvent] = useState<Event | null>(null);
  const [conflicts, setConflicts] = useState<Event[] | null>(null);
  const [proposing, setProposing] = useState(false);

  const start = graphDateToDate(message.startDateTime);
  const end = graphDateToDate(message.endDateTime);
  // formatEventRange shows the inclusive last day of all-day meetings
  const range = isNaN(start.getTime()) ? "" : formatEventRange(start, isNaN(end.getTime()) ? start : end, Boolean(message.isAllDay));
  const style = cardStyle(message.meetingMessageType);
  const cancelled = message.meetingMessageType === "meetingCancelled";
  const isRequest = message.meetingMessageType === "meetingRequest";

  // The calendar entry behind the invitation: own response and what else happens at that time
  useEffect(() => {
    if (!isRequest) return;
    let cancelled = false;
    (async () => {
      const found: Event | undefined = (await getEventFromEventMessage(message.id || ""))?.event;
      if (cancelled || !found?.id) return;
      setEvent(found);
      const { start: from, end: to } = graphEventRange(found);
      if (isNaN(from.getTime()) || isNaN(to.getTime())) return;
      const others = await getCalendarView(undefined, from.toISOString(), to.toISOString());
      if (!cancelled) setConflicts(meetingConflicts(found, others));
    })().catch(() => undefined);
    return () => { cancelled = true; };
  }, [message.id, isRequest]);

  const response = RESPONSES[event?.responseStatus?.response || ""];
  const ownAddress = useTypeSelector(selectOwnAddress);
  const canRespond = isRequest && !isOwnMeeting(message, event, ownAddress);
  const canPropose = canRespond && Boolean(event) && event?.allowNewTimeProposals !== false && !message.isAllDay && !isNaN(start.getTime())
    && backendOffers("proposeNewTime");

  const respond = async (type: EventReponseType, sendResponse: boolean, proposedNewTime?: RespondOptions["proposedNewTime"]) => {
    setMenu(null);
    setProposing(false);
    setBusy(true);
    try {
      const eventId = event?.id || (await getEventFromEventMessage(message.id || ""))?.event?.id;
      if (!eventId) throw new Error(t("The meeting could not be found in your calendar"));
      await respondToEvent(eventId, type, { comment, sendResponse, proposedNewTime });
      dispatch(pushAlertStack({ message: t("Response sent"), severity: "success" }));
      dispatch(deleteMessages({ ids: [message.id!] }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    } finally {
      setBusy(false);
    }
  };

  const removeFromCalendar = async () => {
    setBusy(true);
    try {
      const details = await getEventFromEventMessage(message.id || "");
      if (details?.event?.id) await deleteEvent(details.event.id);
      dispatch(deleteMessages({ ids: [message.id!] }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    } finally {
      setBusy(false);
    }
  };

  const responseButton = (type: EventReponseType, label: string, icon: JSX.Element, color: "success" | "warning" | "error") => (
    <ButtonGroup key={type} variant="outlined" size="small" color={color} disabled={busy}>
      <Button startIcon={icon} onClick={() => respond(type, true)}>{label}</Button>
      <Button size="small" onClick={e => setMenu({ anchor: e.currentTarget, type })} aria-label={t("Response options")}><ArrowDropDown /></Button>
    </ButtonGroup>
  );

  return (
    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 2, mb: 2, overflow: "hidden" }}>
      <Box sx={{ p: 1.5, display: "flex", gap: 1.5, alignItems: "flex-start" }}>
        <Box sx={{ width: 40, height: 40, borderRadius: 1.5, bgcolor: style.color, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
          {style.icon}
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle2">{t(style.title)}</Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", mt: 0.5 }}>
            <Schedule fontSize="small" />
            <Typography variant="body2" sx={{ textDecoration: cancelled ? "line-through" : "none" }}>
              {range}{message.isAllDay ? ` (${t("All day")})` : ""}
            </Typography>
          </Box>
          {message.location?.displayName && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", mt: 0.5 }}>
              <LocationOnOutlined fontSize="small" />
              <Typography variant="body2">{message.location.displayName}</Typography>
            </Box>
          )}
          {response && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", mt: 0.5 }}>
              <Check fontSize="small" />
              <Typography variant="body2">{t(response)}</Typography>
            </Box>
          )}
          {conflicts && (conflicts.length === 0 ? (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary", mt: 0.5 }}>
              <EventAvailable fontSize="small" />
              <Typography variant="body2">{t("Nothing else in your calendar at this time")}</Typography>
            </Box>
          ) : (
            <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1, color: "warning.main", mt: 0.5 }}>
              <WarningAmber fontSize="small" />
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2">{t("Conflicts with your calendar")}</Typography>
                {conflicts.slice(0, MAX_CONFLICTS).map(other => {
                  const span = graphEventRange(other);
                  return (
                    <Typography key={other.id} variant="body2" color="text.secondary" noWrap>
                      {other.subject || t("(No subject)")} · {formatEventRange(span.start, span.end, Boolean(other.isAllDay))}
                    </Typography>
                  );
                })}
                {conflicts.length > MAX_CONFLICTS && (
                  <Typography variant="body2" color="text.secondary">{t("and {{count}} more", { count: conflicts.length - MAX_CONFLICTS })}</Typography>
                )}
              </Box>
            </Box>
          ))}
        </Box>
        {busy && <CircularProgress size={20} />}
      </Box>
      {(canRespond || cancelled) && <Divider />}
      {(canRespond || cancelled) && <Box sx={{ p: 1.5, bgcolor: "background.default", display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center" }}>
        {canRespond && <>
          {responseButton(EventReponseType.accept, t("Accept"), <Check />, "success")}
          {responseButton(EventReponseType.tentatively, t("Tentative"), <HelpOutline />, "warning")}
          {responseButton(EventReponseType.decline, t("Decline"), <Close />, "error")}
          {canPropose && <Button size="small" startIcon={<Update />} onClick={() => setProposing(true)} disabled={busy}>{t("Propose new time")}</Button>}
          <Button size="small" onClick={() => setShowComment(!showComment)} sx={{ ml: "auto" }}>{t("Add a message")}</Button>
        </>}
        {cancelled && (
          <Button variant="outlined" size="small" startIcon={<EventBusy />} onClick={removeFromCalendar} disabled={busy}>
            {t("Remove from calendar")}
          </Button>
        )}
      </Box>}
      <Collapse in={showComment}>
        <Box sx={{ p: 1.5, pt: 0, bgcolor: "background.default" }}>
          <TextField fullWidth multiline minRows={2} placeholder={t("Message to the organizer")} value={comment} onChange={e => setComment(e.target.value)} />
        </Box>
      </Collapse>
      <Menu anchorEl={menu?.anchor} open={Boolean(menu)} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => menu && respond(menu.type, true)}>{t("Send the response now")}</MenuItem>
        <MenuItem onClick={() => menu && respond(menu.type, false)}>{t("Do not send a response")}</MenuItem>
      </Menu>
      {canPropose && (
        <ProposeTimeDialog
          open={proposing}
          start={start}
          end={isNaN(end.getTime()) ? start : end}
          onClose={() => setProposing(false)}
          onPropose={(type, time) => respond(type, true, time)}
        />
      )}
    </Box>
  );
};

export default MeetingCard;
