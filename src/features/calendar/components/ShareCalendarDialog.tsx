// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2023-2024 grommunio GmbH

import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, TextField, Tooltip, Typography } from "@mui/material";
import { DeleteOutline } from "@mui/icons-material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Calendar, CalendarPermission, CalendarRoleType, Recipient } from "microsoft-graph";
import { createCalendarPermission, deleteCalendarPermission, getCalendarPermissions, updateCalendarPermission } from "../../../api/calendar";
import PersonAvatar from "../../../components/common/PersonAvatar";
import RecipientField from "../../mail/components/RecipientField";
import { isValidEmail } from "../../mail/utils";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import { inviteRoles, roleOptions, sameDomain } from "../eventUtils";
import { backendOffers, isPersonalAccount } from "../account";

// What a calendar added by address makes use of
const READ_ROLES: CalendarRoleType[] = ["freeBusyRead", "limitedRead", "read"];

type ShareCalendarDialogProps = {
  calendar: Calendar;
  onClose: () => void;
};

const ShareCalendarDialog = ({ calendar, onClose }: ShareCalendarDialogProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const ownAddress = useTypeSelector(state => state.session.me.mail || state.session.me.userPrincipalName);
  const [permissions, setPermissions] = useState<CalendarPermission[]>([]);
  const [loading, setLoading] = useState(true);
  const [people, setPeople] = useState<Recipient[]>([]);
  const [role, setRole] = useState<CalendarRoleType>("read");
  const [busy, setBusy] = useState(false);

  const load = () => {
    setLoading(true);
    getCalendarPermissions(calendar.id!)
      .then(setPermissions)
      .catch(() => dispatch(pushAlertStack({ message: t("The permissions of this calendar could not be loaded."), severity: "error" })))
      .finally(() => setLoading(false));
  };

  useEffect(load, [calendar.id]);

  const personal = isPersonalAccount(ownAddress);
  const addressOf = (person: Recipient) => (person.emailAddress?.address || "").trim();
  const isInside = (person: Recipient) => !personal && sameDomain(addressOf(person), ownAddress);
  const roles = inviteRoles({ isDefaultCalendar: calendar.isDefaultCalendar, personal, external: !personal && !people.every(isInside) });
  // The role may no longer be offered once an address turns out to be external
  const inviteRole = roles.some(r => r.value === role) ? role : "read";
  // Without it the server only grants the right. The people add the calendar
  // by address, which opens the default calendar and shows it read-only.
  const invites = backendOffers("sharingInvitation");
  const beyondApp = !invites && (!calendar.isDefaultCalendar || !READ_ROLES.includes(inviteRole));
  const canShare = people.length > 0 && people.every(p => isValidEmail(addressOf(p)));

  const handleAdd = async () => {
    if (busy || !canShare) return;
    setBusy(true);
    // The people that could not be invited stay in the field
    const failed: Recipient[] = [];
    for (const person of people) {
      const address = addressOf(person);
      try {
        await createCalendarPermission(calendar.id!, { emailAddress: { address, name: person.emailAddress?.name || undefined }, role: inviteRole, isRemovable: true, isInsideOrganization: isInside(person) });
      } catch {
        failed.push(person);
        dispatch(pushAlertStack({ message: t("The calendar could not be shared with {{address}}. This permission may not be available for this person.", { address }), severity: "error" }));
      }
    }
    setPeople(failed);
    setBusy(false);
    if (failed.length === people.length) return;
    load();
    dispatch(pushAlertStack({ message: invites ? t("Sharing invitation sent") : t("Calendar shared"), severity: "success" }));
  };

  const handleRole = async (permission: CalendarPermission, newRole: CalendarRoleType) => {
    if (newRole === permission.role || newRole === "custom") return;
    try {
      await updateCalendarPermission(calendar.id!, permission.id!, newRole);
      setPermissions(permissions.map(p => p.id === permission.id ? { ...p, role: newRole } : p));
      dispatch(pushAlertStack({ message: t("Permission changed"), severity: "success" }));
    } catch {
      dispatch(pushAlertStack({ message: t("The permission could not be changed. It may not be available for this person."), severity: "error" }));
    }
  };

  const handleRemove = async (permission: CalendarPermission) => {
    try {
      await deleteCalendarPermission(calendar.id!, permission.id!);
      setPermissions(permissions.filter(p => p.id !== permission.id));
      dispatch(pushAlertStack({ message: t("Sharing ended"), severity: "success" }));
    } catch {
      dispatch(pushAlertStack({ message: t("The permission could not be removed."), severity: "error" }));
    }
  };

  // The organization-wide entry has no address and means nothing for a personal mailbox
  const shown = personal ? permissions.filter(p => p.emailAddress?.address) : permissions;
  const sortedPermissions = [...shown].sort((a, b) => Number(Boolean(a.emailAddress?.address)) - Number(Boolean(b.emailAddress?.address)));

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t("Sharing and permissions")} – {calendar.name}</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {invites
            ? t("Send a sharing invitation by email. You can choose how much access to allow and change it at any time.")
            : t("Give people access to this calendar. No invitation is sent: they add the calendar with your address. You can change the access at any time.")}
        </Typography>
        {beyondApp && (
          <Alert severity="info" sx={{ mb: 2 }}>
            {t("This app opens only the default calendar of another person and shows it read-only. This permission takes effect in other mail clients.")}
          </Alert>
        )}
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, mb: 3 }}>
          <Box sx={{ flex: "1 1 220px", minWidth: 0, display: "flex", border: 1, borderColor: "divider", borderRadius: 1, px: 1 }}>
            <RecipientField label={t("Share with")} value={people} onChange={setPeople} />
          </Box>
          <TextField select size="small" value={inviteRole} onChange={e => setRole(e.target.value as CalendarRoleType)} sx={{ flex: "1 1 160px", minWidth: 0 }} label={t("Permission")}>
            {roles.map(r => <MenuItem key={r.value} value={r.value}>{t(r.label)}</MenuItem>)}
          </TextField>
          <Button variant="contained" onClick={handleAdd} disabled={busy || !canShare}>{t("Share")}</Button>
        </Box>
        <Typography variant="subtitle2" gutterBottom>{t("People with access")}</Typography>
        {loading ? <CircularProgress size={24} /> : shown.length === 0 ? (
          <Typography variant="body2" color="text.secondary">{t("This calendar is not shared with anyone.")}</Typography>
        ) : sortedPermissions.map(permission => {
          const address = permission.emailAddress?.address || "";
          // A server whose entry for everybody reaches past the organization says so
          const everybody = permission.isInsideOrganization === false ? t("Everyone on this server") : t("My organization");
          const name = address ? (permission.emailAddress?.name || address) : everybody;
          return (
            <Box key={permission.id} sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: { xs: 1, sm: 1.5 }, py: 1, borderBottom: 1, borderColor: "divider" }}>
              <PersonAvatar name={name} email={address} size={32} />
              <Box sx={{ flex: "1 1 140px", minWidth: 0 }}>
                <Typography variant="body2" noWrap>{name}</Typography>
                {address && address !== name && <Typography variant="caption" color="text.secondary" noWrap>{address}</Typography>}
              </Box>
              <TextField
                select
                size="small"
                value={permission.role || "read"}
                onChange={e => handleRole(permission, e.target.value as CalendarRoleType)}
                disabled={permission.isRemovable === false && !permission.allowedRoles?.length}
                sx={{ flex: { xs: "1 1 150px", sm: "0 0 auto" }, minWidth: { xs: 0, sm: 200 } }}
              >
                {roleOptions(permission).map(r => (
                  <MenuItem key={r.value} value={r.value} disabled={r.disabled}>{t(r.label)}</MenuItem>
                ))}
              </TextField>
              <Tooltip title={t("Remove")}>
                <span>
                  <IconButton size="small" onClick={() => handleRemove(permission)} disabled={permission.isRemovable === false} aria-label={t("Remove")}>
                    <DeleteOutline fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
            </Box>
          );
        })}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("Close")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default ShareCalendarDialog;
