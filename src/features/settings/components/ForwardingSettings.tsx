// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, Checkbox, FormControlLabel, Switch, TextField } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createRule, deleteRule, loadRules, updateRule } from "../settingsSlice";
import { findForwardingRule, forwardingOf, forwardingRule, isEmailAddress } from "../forwarding";
import { Section } from "./GeneralSettings";
import { useUnsavedChanges } from "./UnsavedChanges";

export const ForwardingSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const { rules, rulesLoaded } = useTypeSelector(state => state.settings);
  const rule = useMemo(() => findForwardingRule(rules), [rules]);
  const [enabled, setEnabled] = useState(false);
  const [address, setAddress] = useState("");
  const [keepCopy, setKeepCopy] = useState(true);
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { dispatch(loadRules()); }, []);

  const stored = useMemo(() => forwardingOf(rule), [rule]);

  // A reload that brings the same rule again must not undo what was typed meanwhile
  useEffect(() => {
    setEnabled(stored.enabled);
    setAddress(stored.address);
    setKeepCopy(stored.keepCopy);
    setEdited(false);
  }, [rule?.id, stored.enabled, stored.address, stored.keepCopy]);

  const validAddress = isEmailAddress(address);
  // Switched off without an address there is nothing worth keeping
  const valid = enabled ? validAddress : validAddress || !address.trim();

  const save = async () => {
    if (!rulesLoaded || !valid) return false;
    setBusy(true);
    let saved: boolean;
    if (!validAddress) {
      saved = !rule?.id || deleteRule.fulfilled.match(await dispatch(deleteRule(rule.id)));
    } else {
      const payload = forwardingRule({ enabled, address, keepCopy }, t("Forwarding"), rule);
      const result = rule?.id ? await dispatch(updateRule({ id: rule.id, rule: payload })) : await dispatch(createRule(payload));
      saved = createRule.fulfilled.match(result) || updateRule.fulfilled.match(result);
    }
    setBusy(false);
    if (saved) setEdited(false);
    return saved;
  };
  useUnsavedChanges(edited, save);
  const edit = <T,>(apply: (value: T) => void) => (value: T) => { apply(value); setEdited(true); };

  return (
    <Section title={t("Forwarding")} description={t("Send every message that arrives in your inbox on to another address. This is done by an inbox rule, which is also listed under Rules.")}>
      {!rulesLoaded && <Alert severity="info" sx={{ mb: 2 }}>{t("Loading...")}</Alert>}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, maxWidth: 480 }}>
        <FormControlLabel control={<Switch checked={enabled} onChange={e => edit(setEnabled)(e.target.checked)} />} label={t("Enable forwarding")} />
        <TextField type="email" label={t("Forward my email to")} value={address} onChange={e => edit(setAddress)(e.target.value)} disabled={!enabled}
          error={enabled && edited && !validAddress} helperText={enabled && edited && !validAddress ? t("Enter a valid email address") : undefined} />
        <FormControlLabel disabled={!enabled} control={<Checkbox checked={keepCopy} onChange={e => edit(setKeepCopy)(e.target.checked)} />} label={t("Keep a copy of forwarded messages")} />
        {enabled && !keepCopy && <Alert severity="warning">{t("Forwarded messages are moved to Deleted Items.")}</Alert>}
        <Box>
          <Button variant="contained" onClick={save} disabled={!rulesLoaded || busy || !valid || !edited}>{t("Save")}</Button>
        </Box>
      </Box>
    </Section>
  );
};
