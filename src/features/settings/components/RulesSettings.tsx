// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Autocomplete, Box, Button, Checkbox, Chip, CircularProgress, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, Divider, FormControlLabel, IconButton, MenuItem, Switch, TextField, Tooltip, Typography } from "@mui/material";
import { Add, ArrowDownward, ArrowUpward, DeleteOutline, Edit, ExpandLess, ExpandMore, RuleOutlined } from "@mui/icons-material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Importance, MessageRule, Sensitivity } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { createRule, deleteRule, loadRules, rulePresetTaken, updateRule } from "../settingsSlice";
import { loadAllFolders, loadFolders } from "../../mail/mailSlice";
import { pushAlertStack } from "../../alerts/alertsSlice";
import { selectFlatFolders } from "../../mail/selectors";
import { folderLabel } from "../../mail/components/FolderPane";
import RecipientField from "../../mail/components/RecipientField";
import { Section } from "./GeneralSettings";
import EmptyState from "../../../components/common/EmptyState";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import { cleanPhrases, describeRule, draftHasAction, draftHasCondition, FLAG_PREDICATES, hasPredicates, hasUnsupported, missingFolders, PHRASE_PREDICATES, type PredicatesDraft, type RuleDraft, toDraft, toPredicatesDraft, toRule, unsupportedParts, validSizeRange } from "../rules";

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Rule saved")
// t("Rule deleted")
// t("a folder")
// t("a deleted folder")
// t("Sender name or address contains")
// t("Recipient name or address contains")
// t("Subject contains")
// t("Body contains")
// t("Subject or body contains")
// t("Message header contains")
const PHRASE_LABELS: Record<typeof PHRASE_PREDICATES[number], string> = {
  senderContains: "Sender name or address contains",
  recipientContains: "Recipient name or address contains",
  subjectContains: "Subject contains",
  bodyContains: "Body contains",
  bodyOrSubjectContains: "Subject or body contains",
  headerContains: "Message header contains",
};

// t("Has attachments")
// t("Sent directly to me")
// t("I'm the only recipient")
// t("I'm on the Cc line")
// t("I'm on the To or Cc line")
// t("I'm not on the To line")
// t("Is a meeting invitation")
// t("Is a meeting response")
// t("Is an automatic reply")
const FLAG_LABELS: Record<typeof FLAG_PREDICATES[number], string> = {
  hasAttachments: "Has attachments",
  sentToMe: "Sent directly to me",
  sentOnlyToMe: "I'm the only recipient",
  sentCcMe: "I'm on the Cc line",
  sentToOrCcMe: "I'm on the To or Cc line",
  notSentToMe: "I'm not on the To line",
  isMeetingRequest: "Is a meeting invitation",
  isMeetingResponse: "Is a meeting response",
  isAutomaticReply: "Is an automatic reply",
};

const COMMON_PHRASES = ["senderContains", "subjectContains", "bodyContains"] as const;
const MORE_PHRASES = PHRASE_PREDICATES.filter(k => !(COMMON_PHRASES as readonly string[]).includes(k));
const COMMON_FLAGS = ["hasAttachments", "sentToMe"] as const;
const MORE_FLAGS = FLAG_PREDICATES.filter(k => !(COMMON_FLAGS as readonly string[]).includes(k));

const usesMore = (p: PredicatesDraft) => Boolean(p.sentToAddresses.length || MORE_PHRASES.some(k => p[k].length) || MORE_FLAGS.some(k => p[k])
  || p.sensitivity || p.messageActionFlag || p.sizeMin || p.sizeMax);

// One chip per phrase, so a phrase may contain commas
const PhraseField = ({ label, value, onChange }: { label: string; value: string[]; onChange: (value: string[]) => void }) => {
  const { t } = useTranslation();
  return (
    <Autocomplete multiple freeSolo autoSelect options={[] as string[]} value={value} onChange={(_e, v) => onChange(cleanPhrases(v))}
      renderInput={params => <TextField {...params} label={label} placeholder={value.length ? undefined : t("Press Enter after each phrase")} />} />
  );
};

const boxed = { border: 1, borderColor: "divider", borderRadius: 1, px: 1.5, py: 0.5 };

const PredicatesEditor = ({ value, onChange }: { value: PredicatesDraft; onChange: (value: PredicatesDraft) => void }) => {
  const { t } = useTranslation();
  const [more, setMore] = useState(() => usesMore(value));
  const set = <K extends keyof PredicatesDraft>(key: K, v: PredicatesDraft[K]) => onChange({ ...value, [key]: v });
  const flag = (key: typeof FLAG_PREDICATES[number]) => <FormControlLabel key={key} control={<Checkbox checked={value[key]} onChange={e => set(key, e.target.checked)} />} label={t(FLAG_LABELS[key])} />;
  const validSize = validSizeRange(value);

  return <>
    <Box sx={boxed}>
      <RecipientField label={t("From")} value={value.fromAddresses} onChange={v => set("fromAddresses", v)} />
    </Box>
    {COMMON_PHRASES.map(key => <PhraseField key={key} label={t(PHRASE_LABELS[key])} value={value[key]} onChange={v => set(key, v)} />)}
    <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
      <TextField select label={t("Importance")} value={value.importance} onChange={e => set("importance", e.target.value as Importance | "")} sx={{ minWidth: 160 }}>
        <MenuItem value="">{t("Any")}</MenuItem><MenuItem value="high">{t("High")}</MenuItem><MenuItem value="normal">{t("Normal")}</MenuItem><MenuItem value="low">{t("Low")}</MenuItem>
      </TextField>
      {COMMON_FLAGS.map(flag)}
    </Box>
    <Box>
      <Button size="small" onClick={() => setMore(!more)} endIcon={more ? <ExpandLess /> : <ExpandMore />} aria-expanded={more}>{more ? t("Fewer options") : t("More options")}</Button>
    </Box>
    <Collapse in={more} unmountOnExit>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Box sx={boxed}>
          <RecipientField label={t("To")} value={value.sentToAddresses} onChange={v => set("sentToAddresses", v)} />
        </Box>
        {MORE_PHRASES.map(key => <PhraseField key={key} label={t(PHRASE_LABELS[key])} value={value[key]} onChange={v => set(key, v)} />)}
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
          <TextField select label={t("Sensitivity")} value={value.sensitivity} onChange={e => set("sensitivity", e.target.value as Sensitivity | "")} sx={{ minWidth: 160 }}>
            <MenuItem value="">{t("Any")}</MenuItem><MenuItem value="normal">{t("Normal")}</MenuItem><MenuItem value="personal">{t("Personal")}</MenuItem><MenuItem value="private">{t("Private")}</MenuItem><MenuItem value="confidential">{t("Confidential")}</MenuItem>
          </TextField>
          <TextField type="number" label={t("Size at least (KB)")} value={value.sizeMin} onChange={e => set("sizeMin", e.target.value)} inputProps={{ min: 0 }} sx={{ width: 170 }} />
          <TextField type="number" label={t("Size at most (KB)")} value={value.sizeMax} onChange={e => set("sizeMax", e.target.value)} inputProps={{ min: 0 }} sx={{ width: 170 }}
            error={!validSize} helperText={validSize ? undefined : t("Must not be smaller than the minimum")} />
        </Box>
        <Box sx={{ display: "flex", columnGap: 2, flexWrap: "wrap" }}>
          {MORE_FLAGS.map(flag)}
          {/* Keeps a more specific flag type set by another client */}
          <FormControlLabel control={<Checkbox checked={Boolean(value.messageActionFlag)} onChange={e => set("messageActionFlag", e.target.checked ? "any" : "")} />} label={t("Is flagged")} />
        </Box>
      </Box>
    </Collapse>
  </>;
};

// A rule without an id only prefills a new one
const RuleEditor = ({ rule, sequence, onClose }: { rule?: MessageRule; sequence: number; onClose: () => void }) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const folders = useTypeSelector(selectFlatFolders);
  const categories = useTypeSelector(state => state.mail.categories);
  const [draft, setDraft] = useState<RuleDraft>(() => toDraft(rule));
  const [busy, setBusy] = useState(false);
  const [exceptions, setExceptions] = useState(() => hasPredicates(draft.exceptions, rule?.exceptions));
  const set = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => setDraft({ ...draft, [key]: value });

  const hasCondition = draftHasCondition(draft, rule);
  const hasAction = draftHasAction(draft, rule);
  const unsupported = useMemo(() => unsupportedParts(rule, t), [rule, t]);
  const valid = Boolean(draft.displayName.trim()) && hasAction && validSizeRange(draft.conditions) && validSizeRange(draft.exceptions);

  const save = async () => {
    setBusy(true);
    const payload = toRule(draft, rule?.sequence || sequence, rule);
    const result = rule?.id ? await dispatch(updateRule({ id: rule.id, rule: payload })) : await dispatch(createRule(payload));
    setBusy(false);
    if (!createRule.fulfilled.match(result) && !updateRule.fulfilled.match(result)) return;
    dispatch(pushAlertStack({ message: "Rule saved", severity: "success" }));
    onClose();
  };

  const folderItems = folders.map(f => <MenuItem key={f.id} value={f.id!} sx={{ pl: 2 + f.depth * 1.5 }}>{folderLabel(f, t)}</MenuItem>);

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{rule?.id ? t("Edit rule") : t("New rule")}</DialogTitle>
      <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {hasUnsupported(unsupported) && (
          <Alert severity="info">
            {t("This rule has parts that can't be edited here. They are kept when you save.")}
            {unsupported.conditions.length > 0 && <Box>{t("Conditions: {{list}}", { list: unsupported.conditions.join(", ") })}</Box>}
            {unsupported.actions.length > 0 && <Box>{t("Actions: {{list}}", { list: unsupported.actions.join(", ") })}</Box>}
            {unsupported.exceptions.length > 0 && <Box>{t("Exceptions: {{list}}", { list: unsupported.exceptions.join(", ") })}</Box>}
          </Alert>
        )}
        <TextField label={t("Rule name")} value={draft.displayName} onChange={e => set("displayName", e.target.value)} autoFocus required />
        <Typography variant="subtitle2">{t("Apply to messages that match all of these conditions")}</Typography>
        <PredicatesEditor value={draft.conditions} onChange={v => set("conditions", v)} />
        <Divider />
        <Typography variant="subtitle2">{t("Do the following")}</Typography>
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
          <TextField select label={t("Move to")} value={draft.moveToFolder} onChange={e => set("moveToFolder", e.target.value)} sx={{ flex: 1, minWidth: 200 }}>
            <MenuItem value="">—</MenuItem>
            {folderItems}
          </TextField>
          <TextField select label={t("Copy to")} value={draft.copyToFolder} onChange={e => set("copyToFolder", e.target.value)} sx={{ flex: 1, minWidth: 200 }}>
            <MenuItem value="">—</MenuItem>
            {folderItems}
          </TextField>
        </Box>
        <Box sx={boxed}>
          <RecipientField label={t("Forward to")} value={draft.forwardTo} onChange={v => set("forwardTo", v)} />
        </Box>
        <Box sx={boxed}>
          <RecipientField label={t("Forward as attachment to")} value={draft.forwardAsAttachmentTo} onChange={v => set("forwardAsAttachmentTo", v)} />
        </Box>
        <Box sx={boxed}>
          <RecipientField label={t("Redirect to")} value={draft.redirectTo} onChange={v => set("redirectTo", v)} />
        </Box>
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
          <TextField select label={t("Categorize")} value={draft.assignCategories} onChange={e => set("assignCategories", ([] as string[]).concat(e.target.value))} SelectProps={{ multiple: true, renderValue: v => (v as string[]).join(", ") }} sx={{ flex: 1, minWidth: 200 }}>
            {categories.map(c => <MenuItem key={c.id} value={c.displayName!}>{c.displayName}</MenuItem>)}
          </TextField>
          <TextField select label={t("Mark importance")} value={draft.markImportance} onChange={e => set("markImportance", e.target.value as Importance | "")} sx={{ minWidth: 160 }}>
            <MenuItem value="">—</MenuItem><MenuItem value="high">{t("High")}</MenuItem><MenuItem value="normal">{t("Normal")}</MenuItem><MenuItem value="low">{t("Low")}</MenuItem>
          </TextField>
        </Box>
        <Box sx={{ display: "flex", columnGap: 2, flexWrap: "wrap" }}>
          <FormControlLabel control={<Checkbox checked={draft.markAsRead} onChange={e => set("markAsRead", e.target.checked)} />} label={t("Mark as read")} />
          <FormControlLabel control={<Checkbox checked={draft.deleteMessage} onChange={e => set("deleteMessage", e.target.checked)} />} label={t("Delete")} />
          <FormControlLabel control={<Checkbox checked={draft.permanentDelete} onChange={e => set("permanentDelete", e.target.checked)} />} label={t("Delete permanently")} />
          <FormControlLabel control={<Checkbox checked={draft.stopProcessingRules} onChange={e => set("stopProcessingRules", e.target.checked)} />} label={t("Stop processing more rules")} />
        </Box>
        <Divider />
        <FormControlLabel control={<Switch checked={exceptions} onChange={e => { setExceptions(e.target.checked); if (!e.target.checked) set("exceptions", toPredicatesDraft()); }} />} label={t("Except for messages that match any of these conditions")} />
        {exceptions && <PredicatesEditor value={draft.exceptions} onChange={v => set("exceptions", v)} />}
        <Divider />
        <FormControlLabel control={<Switch checked={draft.isEnabled} onChange={e => set("isEnabled", e.target.checked)} />} label={t("Rule is enabled")} />
        {!hasCondition && <Alert severity="info">{t("Without conditions the rule applies to all incoming messages.")}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("Cancel")}</Button>
        <Button variant="contained" onClick={save} disabled={busy || !valid}>{t("Save")}</Button>
      </DialogActions>
    </Dialog>
  );
};

export const RulesSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const { rules, rulesLoaded, rulesLoading, rulesError, rulePreset } = useTypeSelector(state => state.settings);
  const folders = useTypeSelector(selectFlatFolders);
  const [editor, setEditor] = useState<{ rule?: MessageRule } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<MessageRule | null>(null);
  const [moving, setMoving] = useState(false);
  const [toggling, setToggling] = useState<string[]>([]);
  // The folder tree loads branches on demand, a target is only missing once all of them are in
  const [allFolders, setAllFolders] = useState(false);

  useEffect(() => {
    dispatch(loadRules());
    const loadTargets = async () => {
      if (folders.length === 0) await dispatch(loadFolders());
      if (loadAllFolders.fulfilled.match(await dispatch(loadAllFolders()))) setAllFolders(true);
    };
    loadTargets();
  }, []);

  // "Create rule" on a message: the new rule needs the sequence after the loaded ones
  useEffect(() => {
    if (!rulePreset || !rulesLoaded) return;
    setEditor({ rule: { conditions: rulePreset } });
    dispatch(rulePresetTaken());
  }, [rulePreset, rulesLoaded]);

  const folderIds = useMemo(() => new Set(folders.map(f => f.id!)), [folders]);

  const toggle = async (rule: MessageRule, isEnabled: boolean) => {
    setToggling(list => [...list, rule.id!]);
    await dispatch(updateRule({ id: rule.id!, rule: { isEnabled } }));
    setToggling(list => list.filter(id => id !== rule.id));
  };

  const remove = async (rule: MessageRule) => {
    if (deleteRule.fulfilled.match(await dispatch(deleteRule(rule.id!)))) dispatch(pushAlertStack({ message: "Rule deleted", severity: "success" }));
  };

  const folderName = useMemo(() => (id: string) => { const f = folders.find(x => x.id === id); return f ? folderLabel(f, t) : t(allFolders ? "a deleted folder" : "a folder"); }, [folders, allFolders, t]);
  const sorted = useMemo(() => [...rules].sort((a, b) => (a.sequence || 0) - (b.sequence || 0)), [rules]);

  // Renumber from the new order one request at a time, then reload the server's numbering
  const move = async (rule: MessageRule, direction: -1 | 1) => {
    const idx = sorted.findIndex(r => r.id === rule.id);
    if (!sorted[idx + direction]) return;
    const order = [...sorted];
    [order[idx], order[idx + direction]] = [order[idx + direction], order[idx]];
    setMoving(true);
    for (const [i, r] of order.entries()) {
      if (r.sequence === i + 1 || r.isReadOnly) continue;
      const result = await dispatch(updateRule({ id: r.id!, rule: { sequence: i + 1 } }));
      if (!updateRule.fulfilled.match(result)) break;
    }
    await dispatch(loadRules());
    setMoving(false);
  };

  return (
    <Section title={t("Inbox rules")} description={t("Rules are applied by the server to messages arriving in your inbox, in the order shown.")}>
      <Button variant="contained" startIcon={<Add />} onClick={() => setEditor({})} disabled={!rulesLoaded} sx={{ mb: 2 }}>{t("Add new rule")}</Button>
      {!rulesLoaded && (rulesError && !rulesLoading
        ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => dispatch(loadRules())}>{t("Retry")}</Button>}>{t("Your rules could not be loaded.")}</Alert>
        : <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1 }}><CircularProgress size={18} /><Typography variant="body2" color="text.secondary">{t("Loading rules...")}</Typography></Box>)}
      {rulesLoaded && sorted.length === 0 && <EmptyState icon={<RuleOutlined />} title={t("No rules yet")} description={t("Create a rule to move, categorize or forward incoming mail automatically.")} />}
      {sorted.map((rule, idx) => {
        const locked = Boolean(rule.isReadOnly);
        const broken = allFolders && missingFolders(rule, folderIds).length > 0;
        // Moving renumbers the neighbour too
        const canMove = (direction: -1 | 1) => !moving && !locked && Boolean(sorted[idx + direction]) && !sorted[idx + direction].isReadOnly;
        return (
          <Box key={rule.id} sx={{ display: "flex", alignItems: "center", gap: 1, py: 1, borderBottom: 1, borderColor: "divider" }}>
            <Switch size="small" checked={rule.isEnabled !== false} disabled={locked || toggling.includes(rule.id!)} onChange={e => toggle(rule, e.target.checked)} inputProps={{ "aria-label": t("Enable rule {{name}}", { name: rule.displayName }) }} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
                {rule.displayName}
                {rule.hasError && <Chip size="small" color="error" label={t("Error")} sx={{ ml: 1 }} />}
                {broken && <Tooltip title={t("The folder this rule moves or copies messages to no longer exists. Edit the rule to choose another one.")}><Chip size="small" color="warning" label={t("Folder not found")} sx={{ ml: 1 }} /></Tooltip>}
                {locked && <Tooltip title={t("This rule is managed by the server and can't be changed here.")}><Chip size="small" label={t("Read-only")} sx={{ ml: 1 }} /></Tooltip>}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>{describeRule(rule, folderName, t)}</Typography>
            </Box>
            <Tooltip title={t("Move up")}><span><IconButton size="small" disabled={!canMove(-1)} onClick={() => move(rule, -1)} aria-label={t("Move rule {{name}} up", { name: rule.displayName })}><ArrowUpward fontSize="small" /></IconButton></span></Tooltip>
            <Tooltip title={t("Move down")}><span><IconButton size="small" disabled={!canMove(1)} onClick={() => move(rule, 1)} aria-label={t("Move rule {{name}} down", { name: rule.displayName })}><ArrowDownward fontSize="small" /></IconButton></span></Tooltip>
            <Tooltip title={t("Edit")}><span><IconButton size="small" disabled={locked} onClick={() => setEditor({ rule })} aria-label={t("Edit rule {{name}}", { name: rule.displayName })}><Edit fontSize="small" /></IconButton></span></Tooltip>
            <Tooltip title={t("Delete")}><span><IconButton size="small" disabled={locked} onClick={() => setConfirmDelete(rule)} aria-label={t("Delete rule {{name}}", { name: rule.displayName })}><DeleteOutline fontSize="small" /></IconButton></span></Tooltip>
          </Box>
        );
      })}
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t("Delete rule {{name}}?", { name: confirmDelete?.displayName || "" })}
        description={t("The rule is removed from the server and cannot be restored.")}
        confirmLabel={t("Delete")}
        destructive
        onConfirm={() => confirmDelete?.id && remove(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
      />
      {editor && <RuleEditor rule={editor.rule} sequence={(sorted[sorted.length - 1]?.sequence || 0) + 1} onClose={() => setEditor(null)} />}
    </Section>
  );
};
