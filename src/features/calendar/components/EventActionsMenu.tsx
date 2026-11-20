// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Divider, ListItemIcon, ListItemText, Menu, MenuItem } from "@mui/material";
import { Check, ChevronRight, ContentCopy, EventAvailable, Forward, LabelOutlined, LockOutlined, OpenInNew, Reply, ReplyAll } from "@mui/icons-material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { Event, FreeBusyStatus } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createEvent, loadEventDetails, updateEvent } from "../calendarSlice";
import { duplicatePayload, isWritableCalendar, replyAllAddresses } from "../eventUtils";
import { isSharedCalendarId } from "../prefs";
import { FREEBUSY_TYPES } from "../../../constants";
import { presetColor } from "../../mail/categories";
import { selectOwnAddress } from "../../mail/mailSlice";
import ForwardEventDialog from "./ForwardEventDialog";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import type { CalendarEvent } from "../types";

type EventActionsMenuProps = {
  event: CalendarEvent;
  anchorEl?: HTMLElement | null;
  anchorPosition?: { top: number; left: number };
  onClose: () => void;
  // Opens the event in the editor; left out where the caller has its own button for it
  onOpen?: () => void;
};

const EventActionsMenu = ({ event: snapshot, anchorEl, anchorPosition, onClose, onOpen }: EventActionsMenuProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const stored = useTypeSelector(state => state.calendar.events[snapshot.calendarId]?.find(e => e.id === snapshot.id));
  const calendar = useTypeSelector(state => state.calendar.calendars.find(c => c.id === snapshot.calendarId));
  const categories = useTypeSelector(state => state.mail.categories);
  const ownAddress = useTypeSelector(selectOwnAddress);
  const [sub, setSub] = useState<{ anchor: HTMLElement; kind: "showAs" | "categories" } | null>(null);
  const [forwarding, setForwarding] = useState(false);

  const event: CalendarEvent = stored ? { ...snapshot, ...stored } : snapshot;
  const own = !isSharedCalendarId(event.calendarId);
  const editable = !event.readOnly && !event.isCancelled;
  const organizer = event.organizer?.emailAddress?.address;
  const selected = event.categories || [];
  const everyone = replyAllAddresses(event, ownAddress);

  const patch = (props: Event) => {
    dispatch(updateEvent({ event: { id: event.id!, ...props }, silent: true }));
    onClose();
  };

  const toggleCategory = (name: string) => patch({ categories: selected.includes(name) ? selected.filter(c => c !== name) : [...selected, name] });

  const reply = (to: string | string[]) => {
    navigate("/mail/inbox", { state: { compose: { to, subject: `RE: ${event.subject || ""}` } } });
    onClose();
  };

  const duplicate = async () => {
    onClose();
    // The list only has a preview of the body
    const details = await dispatch(loadEventDetails(event.id!));
    if (!loadEventDetails.fulfilled.match(details)) {
      dispatch(pushAlertStack({ message: details.payload || "The event could not be duplicated", severity: "error" }));
      return;
    }
    dispatch(createEvent({ event: duplicatePayload(details.payload), calendarId: calendar && isWritableCalendar(calendar) ? calendar.id! : undefined }));
  };
  // t("The event could not be duplicated")

  return (
    <>
      <Menu
        open={!forwarding}
        onClose={onClose}
        anchorEl={anchorEl}
        anchorReference={anchorPosition ? "anchorPosition" : "anchorEl"}
        anchorPosition={anchorPosition}
      >
        {onOpen && editable && (
          <MenuItem onClick={() => { onOpen(); onClose(); }}>
            <ListItemIcon><OpenInNew fontSize="small" /></ListItemIcon><ListItemText>{t("Open")}</ListItemText>
          </MenuItem>
        )}
        {event.isOrganizer === false && organizer && (
          <MenuItem onClick={() => reply(organizer)}>
            <ListItemIcon><Reply fontSize="small" /></ListItemIcon><ListItemText>{t("Reply to organizer")}</ListItemText>
          </MenuItem>
        )}
        {own && everyone.length > (event.isOrganizer === false ? 1 : 0) && (
          <MenuItem onClick={() => reply(everyone)}>
            <ListItemIcon><ReplyAll fontSize="small" /></ListItemIcon><ListItemText>{t("Reply all")}</ListItemText>
          </MenuItem>
        )}
        {own && !event.isCancelled && (
          <MenuItem onClick={() => setForwarding(true)}>
            <ListItemIcon><Forward fontSize="small" /></ListItemIcon><ListItemText>{t("Forward")}</ListItemText>
          </MenuItem>
        )}
        {own && (
          <MenuItem onClick={duplicate}>
            <ListItemIcon><ContentCopy fontSize="small" /></ListItemIcon><ListItemText>{t("Duplicate")}</ListItemText>
          </MenuItem>
        )}
        {editable && <Divider />}
        {editable && (
          <MenuItem onClick={e => setSub({ anchor: e.currentTarget, kind: "showAs" })} aria-haspopup="menu">
            <ListItemIcon><EventAvailable fontSize="small" /></ListItemIcon><ListItemText>{t("Show as")}</ListItemText><ChevronRight fontSize="small" />
          </MenuItem>
        )}
        {editable && (
          <MenuItem onClick={e => setSub({ anchor: e.currentTarget, kind: "categories" })} aria-haspopup="menu">
            <ListItemIcon><LabelOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Categorize")}</ListItemText><ChevronRight fontSize="small" />
          </MenuItem>
        )}
        {editable && (
          <MenuItem role="menuitemcheckbox" aria-checked={event.sensitivity === "private"} onClick={() => patch({ sensitivity: event.sensitivity === "private" ? "normal" : "private" })}>
            <ListItemIcon>{event.sensitivity === "private" ? <Check fontSize="small" /> : <LockOutlined fontSize="small" />}</ListItemIcon><ListItemText>{t("Private")}</ListItemText>
          </MenuItem>
        )}
      </Menu>
      <Menu
        anchorEl={sub?.anchor}
        open={Boolean(sub) && !forwarding}
        onClose={() => setSub(null)}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
      >
        {sub?.kind === "showAs" && FREEBUSY_TYPES.map(type => (
          <MenuItem key={type.value} role="menuitemradio" aria-checked={event.showAs === type.value} onClick={() => patch({ showAs: type.value as FreeBusyStatus })}>
            <ListItemIcon>{event.showAs === type.value && <Check fontSize="small" />}</ListItemIcon><ListItemText>{t(type.label)}</ListItemText>
          </MenuItem>
        ))}
        {sub?.kind === "categories" && categories.map(category => (
          <MenuItem key={category.id || category.displayName} role="menuitemcheckbox" aria-checked={selected.includes(category.displayName || "")} onClick={() => toggleCategory(category.displayName || "")}>
            <ListItemIcon>{selected.includes(category.displayName || "") && <Check fontSize="small" />}</ListItemIcon>
            <Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: presetColor(category.color), mr: 1 }} />
            <ListItemText>{category.displayName}</ListItemText>
          </MenuItem>
        ))}
        {sub?.kind === "categories" && categories.length === 0 && <MenuItem disabled>{t("No categories")}</MenuItem>}
        {sub?.kind === "categories" && selected.length > 0 && <Divider />}
        {sub?.kind === "categories" && selected.length > 0 && <MenuItem onClick={() => patch({ categories: [] })}><ListItemText inset>{t("Clear categories")}</ListItemText></MenuItem>}
      </Menu>
      {forwarding && <ForwardEventDialog eventId={event.id!} onClose={onClose} />}
    </>
  );
};

export default EventActionsMenu;
