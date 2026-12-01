// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, ButtonGroup, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, TextField, Tooltip, Typography } from "@mui/material";
import { ArrowDropDown, Check, CheckBox, CheckBoxOutlineBlank, Close, HelpOutline, Update } from "@mui/icons-material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Event } from "microsoft-graph";
import { useTypeDispatch } from "../../../store";
import { refreshEvents, respondToEvent } from "../calendarSlice";
import { EventReponseType } from "../../../types/calendar";
import ProposeTimeDialog from "./ProposeTimeDialog";
import { backendOffers } from "../account";

type RsvpBarProps = {
  event: Event;
  // The server takes declined meetings off the calendar
  onDeclined: () => void;
};

const RsvpBar = ({ event, onDeclined }: RsvpBarProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [sendResponse, setSendResponse] = useState(true);
  const [respondToSeries, setRespondToSeries] = useState(false);
  const [showComment, setShowComment] = useState(false);
  const [comment, setComment] = useState("");
  const [proposing, setProposing] = useState(false);

  const response = event.responseStatus?.response;
  // Graph refuses to send a response the organizer did not ask for
  const canNotify = event.responseRequested !== false;
  const notify = sendResponse && canNotify;
  const canPropose = canNotify && !event.isAllDay && event.allowNewTimeProposals !== false && backendOffers("proposeNewTime");

  const respond = async (type: EventReponseType) => {
    const series = respondToSeries && Boolean(event.seriesMasterId);
    const result = await dispatch(respondToEvent({ id: series ? event.seriesMasterId! : event.id!, response: type, comment: notify ? comment.trim() || undefined : undefined, sendResponse: notify }));
    if (!respondToEvent.fulfilled.match(result)) return;
    if (type === EventReponseType.decline) return onDeclined();
    setComment("");
    setShowComment(false);
    // Series responses change every occurrence
    if (series) dispatch(refreshEvents());
  };

  return (
    <>
      <Box sx={{ p: 1.5, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
        <Typography variant="body2" sx={{ flex: 1 }}>{t("RSVP")}</Typography>
        <ButtonGroup size="small" variant="outlined">
          <Button color="success" variant={response === "accepted" ? "contained" : "outlined"} startIcon={<Check />} onClick={() => respond(EventReponseType.accept)}>{t("Yes")}</Button>
          <Button color="warning" variant={response === "tentativelyAccepted" ? "contained" : "outlined"} startIcon={<HelpOutline />} onClick={() => respond(EventReponseType.tentatively)}>{t("Maybe")}</Button>
          <Button color="error" variant={response === "declined" ? "contained" : "outlined"} startIcon={<Close />} onClick={() => respond(EventReponseType.decline)}>{t("No")}</Button>
        </ButtonGroup>
        <Tooltip title={t("Response options")}>
          <IconButton size="small" onClick={e => setMenu(e.currentTarget)} aria-label={t("Response options")} aria-haspopup="menu"><ArrowDropDown fontSize="small" /></IconButton>
        </Tooltip>
      </Box>
      {showComment && notify && (
        <Box sx={{ px: 1.5, pb: 1.5 }}>
          <TextField fullWidth size="small" multiline maxRows={4} autoFocus placeholder={t("Add a message")} value={comment} onChange={e => setComment(e.target.value)} inputProps={{ "aria-label": t("Add a message") }} />
        </Box>
      )}
      <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => { setShowComment(true); setMenu(null); }} disabled={!notify}>
          <ListItemText inset>{t("Add a message")}</ListItemText>
        </MenuItem>
        {canPropose && (
          <MenuItem onClick={() => { setProposing(true); setMenu(null); }}>
            <ListItemIcon><Update fontSize="small" /></ListItemIcon>
            <ListItemText>{t("Propose new time")}</ListItemText>
          </MenuItem>
        )}
        <MenuItem role="menuitemcheckbox" aria-checked={!notify} onClick={() => setSendResponse(!sendResponse)} disabled={!canNotify}>
          <ListItemIcon>{!notify ? <CheckBox fontSize="small" /> : <CheckBoxOutlineBlank fontSize="small" />}</ListItemIcon>
          <ListItemText>{t("Do not send a response")}</ListItemText>
        </MenuItem>
        {event.seriesMasterId && (
          <MenuItem role="menuitemcheckbox" aria-checked={respondToSeries} onClick={() => setRespondToSeries(!respondToSeries)}>
            <ListItemIcon>{respondToSeries ? <CheckBox fontSize="small" /> : <CheckBoxOutlineBlank fontSize="small" />}</ListItemIcon>
            <ListItemText>{t("Respond to all events in the series")}</ListItemText>
          </MenuItem>
        )}
      </Menu>
      {proposing && <ProposeTimeDialog event={event} onClose={() => setProposing(false)} onDeclined={onDeclined} />}
    </>
  );
};

export default RsvpBar;
