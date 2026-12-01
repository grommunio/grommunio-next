// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, FormControlLabel, IconButton, MenuItem, Switch, TextField, Tooltip, Typography } from "@mui/material";
import { Add, DeleteOutline } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InferenceClassificationType } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { updatePrefs } from "../../mail/mailSlice";
import { deleteFocusedOverride, loadFocusedOverrides, saveFocusedOverride } from "../settingsSlice";
import { isEmailAddress } from "../forwarding";
import { Section } from "./GeneralSettings";
import { backendOffers } from "../../calendar/account";

export const FocusedInboxSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const focusedInbox = useTypeSelector(state => state.mail.prefs.focusedInbox);
  const { focusedOverrides, focusedOverridesLoaded } = useTypeSelector(state => state.settings);
  const [address, setAddress] = useState("");
  const [classifyAs, setClassifyAs] = useState<InferenceClassificationType>("focused");
  const [busy, setBusy] = useState(false);

  // Where the server sorts no incoming mail the list would promise what never happens
  const overrides = backendOffers("inferenceOverrides");

  useEffect(() => { if (overrides) dispatch(loadFocusedOverrides()); }, []);

  const sorted = useMemo(() => [...focusedOverrides].sort((a, b) => (a.senderEmailAddress?.address || "").localeCompare(b.senderEmailAddress?.address || "")), [focusedOverrides]);
  const valid = isEmailAddress(address);

  const add = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const result = await dispatch(saveFocusedOverride({ address: address.trim(), classifyAs }));
    setBusy(false);
    if (saveFocusedOverride.fulfilled.match(result)) setAddress("");
  };

  const choices = [
    <MenuItem key="focused" value="focused">{t("Focused")}</MenuItem>,
    <MenuItem key="other" value="other">{t("Other")}</MenuItem>,
  ];

  return <>
    <Section title={t("Focused Inbox")} description={overrides ? t("Focused shows your most important messages, everything else is in Other.") : undefined}>
      <FormControlLabel control={<Switch checked={focusedInbox} onChange={e => dispatch(updatePrefs({ focusedInbox: e.target.checked }))} />} label={t("Sort messages into Focused and Other")} />
    </Section>
    {overrides && <Section title={t("Senders")} description={t("Messages from these senders always go to the tab you choose.")}>
      <Box sx={{ display: "flex", gap: 1, mb: 2, alignItems: "flex-start", flexWrap: "wrap", maxWidth: 560 }}>
        <TextField type="email" label={t("Email address")} value={address} onChange={e => setAddress(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} sx={{ flex: 1, minWidth: 200 }} />
        <TextField select value={classifyAs} onChange={e => setClassifyAs(e.target.value as InferenceClassificationType)} sx={{ width: 130 }} inputProps={{ "aria-label": t("Always move to") }}>
          {choices}
        </TextField>
        <Button variant="contained" startIcon={<Add />} onClick={add} disabled={!valid || busy} sx={{ height: 40 }}>{t("Add")}</Button>
      </Box>
      {sorted.map(override => {
        const sender = override.senderEmailAddress;
        return (
          <Box key={override.id} sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 0.75, borderBottom: 1, borderColor: "divider", maxWidth: 560 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography noWrap>{sender?.name || sender?.address}</Typography>
              {sender?.name && sender.name !== sender.address && <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{sender.address}</Typography>}
            </Box>
            <TextField select size="small" value={override.classifyAs || "focused"} onChange={e => sender?.address && dispatch(saveFocusedOverride({ address: sender.address, name: sender.name || undefined, classifyAs: e.target.value as InferenceClassificationType }))} sx={{ width: 130 }} inputProps={{ "aria-label": t("Always move messages from {{name}} to", { name: sender?.address }) }}>
              {choices}
            </TextField>
            <Tooltip title={t("Remove")}><IconButton size="small" onClick={() => override.id && dispatch(deleteFocusedOverride(override.id))} aria-label={t("Remove {{name}}", { name: sender?.address })}><DeleteOutline fontSize="small" /></IconButton></Tooltip>
          </Box>
        );
      })}
      {focusedOverridesLoaded && sorted.length === 0 && <Typography color="text.secondary">{t("No senders yet")}</Typography>}
    </Section>}
  </>;
};
