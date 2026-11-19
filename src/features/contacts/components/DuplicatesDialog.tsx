// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Radio, Typography, useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import PersonAvatar from "../../../components/common/PersonAvatar";
import { ALL_CONTACTS, loadContacts, makeSelectContactList } from "../contactsSlice";
import { findDuplicates } from "../contactUtils";

export type MergeGroup = { keep: string; remove: string[] };

type DuplicatesDialogProps = {
  onMerge: (groups: MergeGroup[]) => Promise<unknown>;
  onClose: () => void;
};

const selectAll = makeSelectContactList(ALL_CONTACTS);

const DuplicatesDialog = ({ onMerge, onClose }: DuplicatesDialogProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const list = useTypeSelector(state => state.contacts.lists[ALL_CONTACTS]);
  const contacts = useTypeSelector(selectAll);
  const folders = useTypeSelector(state => state.contacts.folders);
  const photos = useTypeSelector(state => state.contacts.photos);
  const groups = useMemo(() => findDuplicates(contacts), [contacts]);
  // Group key (its first contact) to the contact that is kept, absent when the group is left alone
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const ready = Boolean(list?.loaded) && !list?.loading;

  useEffect(() => { dispatch(loadContacts({ folderId: ALL_CONTACTS, force: true })); }, []);

  useEffect(() => {
    if (ready) setChosen(Object.fromEntries(groups.filter(g => g.certain).map(g => [g.contacts[0].id!, g.contacts[0].id!])));
  }, [ready]);

  const selected = groups.filter(g => chosen[g.contacts[0].id!]);
  const toggle = (key: string) => setChosen(current => {
    const { [key]: kept, ...rest } = current;
    return kept ? rest : { ...current, [key]: key };
  });

  const merge = async () => {
    setBusy(true);
    await onMerge(selected.map(g => {
      const keep = chosen[g.contacts[0].id!];
      return { keep, remove: g.contacts.map(c => c.id!).filter(id => id !== keep) };
    }));
    onClose();
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth fullScreen={isMobile}>
      <DialogTitle>{t("Clean up duplicates")}</DialogTitle>
      <DialogContent dividers sx={{ p: 0 }}>
        {!ready ? (
          <Box sx={{ display: "flex", justifyContent: "center", p: 4 }}><CircularProgress size={28} aria-label={t("Loading")} /></Box>
        ) : list?.error ? (
          <Typography variant="body2" color="error" sx={{ p: 3 }}>{t(list.error)}</Typography>
        ) : groups.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ p: 3 }}>{t("No duplicate contacts found.")}</Typography>
        ) : <>
          <Typography variant="body2" color="text.secondary" sx={{ px: 3, py: 1.5 }}>
            {t("These contacts share a name or an email address. Choose the contact to keep in each group: it takes over the details of the others, which are then deleted.")}
          </Typography>
          {groups.map(group => {
            const key = group.contacts[0].id!;
            const keep = chosen[key];
            const name = group.contacts[0].displayName || group.contacts[0].emailAddresses?.[0]?.address || "";
            return (
              <Box key={key} role="group" aria-label={name} sx={{ display: "flex", alignItems: "flex-start", px: 1, py: 0.5, borderTop: 1, borderColor: "divider" }}>
                <Checkbox checked={Boolean(keep)} disabled={busy} onChange={() => toggle(key)} inputProps={{ "aria-label": t("Merge \"{{name}}\"", { name }) }} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  {group.contacts.map(contact => {
                    const folder = folders.find(f => f.id === contact.parentFolderId)?.displayName || t("Contacts");
                    const details = [...(contact.emailAddresses || []).map(e => e.address), contact.companyName, contact.mobilePhone || contact.businessPhones?.[0], folder].filter(Boolean).join(" · ");
                    return (
                      <Box key={contact.id} component="label" sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.5, cursor: keep ? "pointer" : "default", opacity: keep ? 1 : 0.6 }}>
                        <PersonAvatar name={contact.displayName} email={contact.emailAddresses?.[0]?.address} src={photos[contact.id!]} size={32} />
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Typography variant="body2" noWrap>{contact.displayName || t("(No name)")}</Typography>
                          <Typography variant="caption" color="text.secondary" noWrap component="div">{details}</Typography>
                        </Box>
                        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, visibility: keep === contact.id ? "visible" : "hidden" }}>{t("Keep")}</Typography>
                        <Radio size="small" checked={keep === contact.id} disabled={!keep || busy} onChange={() => setChosen(current => ({ ...current, [key]: contact.id! }))} inputProps={{ "aria-label": t("Keep \"{{name}}\"", { name: contact.displayName || details }) }} />
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            );
          })}
        </>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit" disabled={busy}>{groups.length === 0 && ready ? t("Close") : t("Cancel")}</Button>
        {groups.length > 0 && <Button variant="contained" onClick={merge} disabled={busy || !ready || selected.length === 0}>{t("Merge selected")}</Button>}
      </DialogActions>
    </Dialog>
  );
};

export default DuplicatesDialog;
