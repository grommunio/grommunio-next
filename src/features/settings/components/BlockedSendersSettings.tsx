// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, CircularProgress, IconButton, TextField, Tooltip, Typography } from "@mui/material";
import { Block, DeleteOutline } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createRule, deleteRule, loadRules, updateRule } from "../settingsSlice";
import { loadFolders } from "../../mail/mailSlice";
import { selectWellKnownFolder } from "../../mail/selectors";
import { BlockedSender, blockedSenders, senderRule } from "../rules";
import { isEmailAddress } from "../forwarding";
import { Section } from "./GeneralSettings";
import EmptyState from "../../../components/common/EmptyState";

export const BlockedSendersSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const { rules, rulesLoaded, rulesLoading, rulesError } = useTypeSelector(state => state.settings);
  const foldersLoaded = useTypeSelector(state => state.mail.foldersLoaded);
  const junkId = useTypeSelector(state => selectWellKnownFolder("junkemail")(state)?.id);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dispatch(loadRules());
    if (!foldersLoaded) dispatch(loadFolders());
  }, []);

  const blocked = useMemo(() => blockedSenders(rules, junkId), [rules, junkId]);
  const entered = address.trim();
  const known = blocked.some(b => b.address.toLowerCase() === entered.toLowerCase());
  const ready = rulesLoaded && Boolean(junkId);

  const add = async () => {
    if (!ready || !isEmailAddress(entered) || known) return;
    setBusy(true);
    const result = await dispatch(createRule(senderRule(entered, junkId!, t("Block {{sender}}", { sender: entered }))));
    setBusy(false);
    if (createRule.fulfilled.match(result)) setAddress("");
  };

  // A rule edited to cover several senders keeps the others
  const remove = async ({ address: removed, rule }: BlockedSender) => {
    const rest = rule.conditions!.senderContains!.filter(a => a !== removed);
    setBusy(true);
    if (rest.length) await dispatch(updateRule({ id: rule.id!, rule: { conditions: { ...rule.conditions, senderContains: rest } } }));
    else await dispatch(deleteRule(rule.id!));
    setBusy(false);
  };

  return (
    <Section title={t("Blocked senders")} description={t("Mail from these senders is moved to Junk Email. Each one is an inbox rule, which is also listed under Rules.")}>
      <Box sx={{ display: "flex", gap: 1, mb: 2, alignItems: "flex-start", maxWidth: 560 }}>
        <TextField type="email" label={t("Email address")} value={address} onChange={e => setAddress(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} sx={{ flex: 1 }}
          error={known} helperText={known ? t("This sender is already blocked") : undefined} />
        <Button variant="contained" startIcon={<Block />} onClick={add} disabled={!ready || busy || !isEmailAddress(entered) || known} sx={{ mt: 1 }}>{t("Block")}</Button>
      </Box>
      {!rulesLoaded && (rulesError && !rulesLoading
        ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => dispatch(loadRules())}>{t("Retry")}</Button>}>{t("Your rules could not be loaded.")}</Alert>
        : <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1 }}><CircularProgress size={18} /><Typography variant="body2" color="text.secondary">{t("Loading rules...")}</Typography></Box>)}
      {ready && blocked.length === 0 && <EmptyState icon={<Block />} title={t("No blocked senders")} description={t("Use Block sender on a message, or add an address here.")} />}
      {blocked.map(entry => (
        <Box key={`${entry.rule.id}:${entry.address}`} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.75, borderBottom: 1, borderColor: "divider", maxWidth: 560 }}>
          <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>{entry.address}</Typography>
          <Tooltip title={t("Unblock")}><span><IconButton size="small" disabled={busy || Boolean(entry.rule.isReadOnly)} onClick={() => remove(entry)} aria-label={t("Unblock {{sender}}", { sender: entry.address })}><DeleteOutline fontSize="small" /></IconButton></span></Tooltip>
        </Box>
      ))}
    </Section>
  );
};
