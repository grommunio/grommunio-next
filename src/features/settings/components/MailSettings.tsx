// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, FormControl, FormControlLabel, FormLabel, MenuItem, Radio, RadioGroup, Switch, TextField, Typography } from "@mui/material";
import { DateTimePicker } from "@mui/x-date-pickers/DateTimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { Editor } from "@tinymce/tinymce-react";
import { useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AutomaticRepliesSetting, DateTimeTimeZone, NullableOption } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { updatePrefs } from "../../mail/mailSlice";
import { UNDO_SEND_DELAYS } from "../../mail/prefs";
import { saveAutomaticReplies } from "../settingsSlice";
import { TINYMCE_SCRIPT_SRC } from "../../../constants";
import { purify, tinymceLanguage } from "../../mail/utils-compose";
import { browserTimeZone, dayjs, Dayjs, graphDateToDate } from "../../calendar/dates";
import { MailboxSettingsStatus, Section, useMailboxSettingsReady } from "./GeneralSettings";
import { externalReplyMessage, personalAudience } from "../autoReplies";
import { currentSession } from "../../../auth/session";
import type { ConversationOrder, ReadingPanePosition } from "../../mail/types";
import { pushAlertStack } from "../../alerts/alertsSlice";
import { useUnsavedChanges } from "./UnsavedChanges";
import { loadSignatures, newSignatureId, putSignature, removeSignature, saveSignatures, toMailPrefs } from "../signatures";
import type { SignatureStore } from "../signatures";

// Pasted images are embedded, a few of them would fill the browser storage and bloat every message
const MAX_SIGNATURE_LENGTH = 1000000;

// Honours the returned timeZone; values without one are UTC
const fromGraphDate = (value: NullableOption<DateTimeTimeZone> | undefined): Dayjs =>
  value?.timeZone ? dayjs(graphDateToDate(value)) : dayjs.utc(value?.dateTime || undefined).local();

export const MailLayoutSettings = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const prefs = useTypeSelector(state => state.mail.prefs);
  const set = (patch: Partial<typeof prefs>) => dispatch(updatePrefs(patch));

  return <>
    <Section title={t("Reading pane")}>
      <RadioGroup row value={prefs.readingPane} onChange={e => set({ readingPane: e.target.value as ReadingPanePosition })}>
        <FormControlLabel value="right" control={<Radio />} label={t("Show on the right")} />
        <FormControlLabel value="bottom" control={<Radio />} label={t("Show at the bottom")} />
        <FormControlLabel value="off" control={<Radio />} label={t("Hide")} />
      </RadioGroup>
    </Section>
    <Section title={t("Message list")}>
      <Box sx={{ display: "flex", flexDirection: "column" }}>
        <FormControlLabel control={<Switch checked={prefs.density === "compact"} onChange={e => set({ density: e.target.checked ? "compact" : "comfortable" })} />} label={t("Compact layout")} />
        <FormControlLabel control={<Switch checked={prefs.showPreview} onChange={e => set({ showPreview: e.target.checked })} />} label={t("Show preview text")} />
        <FormControlLabel control={<Switch checked={prefs.showAvatars} onChange={e => set({ showAvatars: e.target.checked })} />} label={t("Show sender pictures")} />
        <FormControlLabel control={<Switch checked={prefs.focusedInbox} onChange={e => set({ focusedInbox: e.target.checked })} />} label={t("Sort messages into Focused and Other")} />
      </Box>
    </Section>
    <Section title={t("Conversations")} description={t("Sent Items and Drafts always show individual messages.")}>
      <FormControlLabel control={<Switch checked={prefs.conversationView} onChange={e => set({ conversationView: e.target.checked })} />} label={t("Group messages by conversation")} />
      <Typography variant="subtitle2" sx={{ mt: 1 }}>{t("Reading pane order")}</Typography>
      <RadioGroup value={prefs.conversationOrder} onChange={e => set({ conversationOrder: e.target.value as ConversationOrder })}>
        <FormControlLabel value="newestFirst" disabled={!prefs.conversationView} control={<Radio />} label={t("Newest message on top")} />
        <FormControlLabel value="oldestFirst" disabled={!prefs.conversationView} control={<Radio />} label={t("Newest message on bottom")} />
      </RadioGroup>
    </Section>
    <Section title={t("Mark as read")}>
      <RadioGroup value={prefs.markAsRead} onChange={e => set({ markAsRead: e.target.value as typeof prefs.markAsRead })}>
        <FormControlLabel value="onSelect" control={<Radio />} label={t("Mark items as read when selected")} />
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <FormControlLabel value="afterDelay" control={<Radio />} label={t("Mark items as read after")} />
          <TextField type="number" size="small" value={prefs.markAsReadDelay} onChange={e => set({ markAsReadDelay: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} inputProps={{ min: 0, max: 60, "aria-label": t("Seconds") }} sx={{ width: 80 }} disabled={prefs.markAsRead !== "afterDelay"} />
          <Typography variant="body2">{t("seconds")}</Typography>
        </Box>
        <FormControlLabel value="never" control={<Radio />} label={t("Don't automatically mark items as read")} />
      </RadioGroup>
    </Section>
    <Section title={t("Deleting")}>
      <FormControlLabel control={<Switch checked={prefs.confirmDelete} onChange={e => set({ confirmDelete: e.target.checked })} />} label={t("Ask before deleting messages")} />
    </Section>
    <Section title={t("Privacy")} description={t("Images from the internet can tell senders when you opened a message.")}>
      <FormControlLabel control={<Switch checked={prefs.blockRemoteImages} onChange={e => set({ blockRemoteImages: e.target.checked })} />} label={t("Block images from the internet")} />
    </Section>
  </>;
};

export const SignatureSettings = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const prefs = useTypeSelector(state => state.mail.prefs);
  const editorRef = useRef<any>(null);
  const [settings, setSettings] = useState(() => loadSignatures(prefs, t("Signature")));
  const [selected, setSelected] = useState(() => settings.signatures[0]?.id || newSignatureId());
  const current = settings.signatures.find(s => s.id === selected);
  const [name, setName] = useState(current?.name || "");
  const [dirty, setDirty] = useState(false);

  // Toast keys, translated by AlertStack:
  // t("The signature is too large. Use smaller images.")
  // t("The signature could not be saved.")
  const store = (next: SignatureStore) => {
    try {
      saveSignatures(next);
    } catch {
      // The browser storage is full
      dispatch(pushAlertStack({ message: "The signature could not be saved.", severity: "error" }));
      return false;
    }
    dispatch(updatePrefs(toMailPrefs(next)));
    setSettings(next);
    return true;
  };

  const save = () => {
    if (!editorRef.current) return false;
    const html = purify(editorRef.current.getContent());
    if (html.length > MAX_SIGNATURE_LENGTH) {
      dispatch(pushAlertStack({ message: "The signature is too large. Use smaller images.", severity: "error" }));
      return false;
    }
    const saved = { id: selected, name: name.trim() || t("Signature"), html };
    if (!store(putSignature(settings, saved))) return false;
    setName(saved.name);
    // Reset the editor's own flag too, otherwise onDirty never fires again
    editorRef.current.setDirty(false);
    setDirty(false);
    return true;
  };
  useUnsavedChanges(dirty, save);

  // Pending edits are saved first, the editor is rebuilt for the other signature
  const show = (id: string) => {
    if (dirty && !save()) return;
    setSelected(id);
    setName(settings.signatures.find(s => s.id === id)?.name || "");
    setDirty(false);
  };

  const remove = () => {
    const next = removeSignature(settings, selected);
    if (!store(next)) return;
    const id = next.signatures[0]?.id || newSignatureId();
    setSelected(id);
    setName(next.signatures[0]?.name || "");
    setDirty(false);
  };

  const defaultPicker = (label: string, field: "defaultNew" | "defaultReply") => (
    <TextField select size="small" label={label} value={settings[field] || ""} onChange={e => store({ ...settings, [field]: e.target.value || null })} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }} sx={{ minWidth: 240 }}>
      <MenuItem value="">{t("No signature")}</MenuItem>
      {settings.signatures.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
    </TextField>
  );

  return <>
    <Section title={t("Email signature")} description={t("Signatures are kept in this browser. A browser without any starts with your default signature from the mailbox.")}>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mb: 1.5 }}>
        {settings.signatures.length > 0 && (
          <TextField select size="small" label={t("Edit signature")} value={current ? selected : ""} onChange={e => show(e.target.value)} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }} sx={{ minWidth: 200 }}>
            {!current && <MenuItem value="">{t("New signature")}</MenuItem>}
            {settings.signatures.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
          </TextField>
        )}
        <TextField size="small" label={t("Signature name")} value={name} onChange={e => { setName(e.target.value); setDirty(true); }} inputProps={{ maxLength: 60 }} sx={{ minWidth: 200, flex: 1 }} />
      </Box>
      <Box sx={{ "& .tox-tinymce": { borderRadius: 1 }, mb: 1.5 }}>
        <Editor licenseKey="gpl"
          key={selected}
          tinymceScriptSrc={TINYMCE_SCRIPT_SRC}
          onInit={(_e, editor) => { editorRef.current = editor; }}
          initialValue={current?.html || ""}
          onDirty={() => setDirty(true)}
          init={{
            language: tinymceLanguage(i18n.language),
            menubar: false, statusbar: false, branding: false, promotion: false, height: 220,
            skin: theme.palette.mode === "dark" ? "oxide-dark" : "oxide",
            content_css: theme.palette.mode === "dark" ? "dark" : "default",
            plugins: "lists link image autolink",
            toolbar: "bold italic underline | forecolor | link image | alignleft aligncenter | removeformat",
            paste_data_images: true,
            content_style: `body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px;${theme.palette.mode === "dark" ? " background: #1b1e22;" : ""} }`,
          }}
        />
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
        <Button variant="contained" onClick={save} disabled={!dirty}>{t("Save")}</Button>
        {current && <Button onClick={() => show(newSignatureId())}>{t("New signature")}</Button>}
        {current && <Button color="error" onClick={remove}>{t("Delete")}</Button>}
      </Box>
    </Section>
    <Section title={t("Default signatures")} description={t("Added automatically when you start writing.")}>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mt: 1 }}>
        {defaultPicker(t("New messages"), "defaultNew")}
        {defaultPicker(t("Replies and forwards"), "defaultReply")}
      </Box>
    </Section>
    <Section title={t("Undo send")} description={t("Hold messages back for a few seconds after you choose Send, so you can still cancel them.")}>
      <TextField select size="small" value={prefs.undoSendDelay} onChange={e => dispatch(updatePrefs({ undoSendDelay: Number(e.target.value) }))} inputProps={{ "aria-label": t("Undo send") }} sx={{ minWidth: 240, mt: 1 }}>
        {UNDO_SEND_DELAYS.map(seconds => <MenuItem key={seconds} value={seconds}>{seconds === 0 ? t("Off") : t("{{seconds}} seconds", { seconds })}</MenuItem>)}
      </TextField>
    </Section>
  </>;
};

export const AutoRepliesSettings = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const current = useTypeSelector(state => state.settings.mailboxSettings.automaticRepliesSetting);
  const ready = useMailboxSettingsReady();
  // A personal mailbox has no organization: one message and one choice of who gets it
  const personal = useMemo(() => currentSession()?.personal ?? false, []);
  const [enabled, setEnabled] = useState(false);
  const [scheduled, setScheduled] = useState(false);
  const [start, setStart] = useState<Dayjs>(dayjs().add(1, "hour").startOf("hour"));
  const [end, setEnd] = useState<Dayjs>(dayjs().add(1, "day").startOf("hour"));
  const [external, setExternal] = useState<"none" | "contactsOnly" | "all">("none");
  const [sameExternal, setSameExternal] = useState(true);
  const internalRef = useRef<any>(null);
  // Kept in state: the external editor unmounts when hidden
  const [externalEdited, setExternalEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);

  useEffect(() => {
    setEdited(false);
    if (!current) return;
    setEnabled(current.status !== "disabled");
    setScheduled(current.status === "scheduled");
    if (current.scheduledStartDateTime?.dateTime) setStart(fromGraphDate(current.scheduledStartDateTime));
    if (current.scheduledEndDateTime?.dateTime) setEnd(fromGraphDate(current.scheduledEndDateTime));
    setExternal((current.externalAudience as typeof external) || "none");
    setSameExternal(!current.externalReplyMessage || current.externalReplyMessage === current.internalReplyMessage);
    setExternalEdited(null);
  }, [current]);

  const validRange = !scheduled || end.isAfter(start);
  const endPassed = scheduled && validRange && end.isBefore(dayjs());
  const showExternalEditor = !personal && external !== "none" && !sameExternal;
  // Snapshot on (re)mount: a changing initialValue would reset the editor while typing
  const externalInitial = useMemo(() => externalEdited ?? current?.externalReplyMessage ?? "", [current, showExternalEditor]);

  const changeStart = (value: Dayjs) => {
    setEdited(true);
    setStart(value);
    // Keep the end after the start
    if (value.isValid() && !end.isAfter(value)) setEnd(value.add(1, "hour"));
  };

  const save = async () => {
    if (!ready || (enabled && !validRange)) return false;
    const internal = internalRef.current ? purify(internalRef.current.getContent()) : current?.internalReplyMessage || "";
    const externalMsg = externalReplyMessage(personal || sameExternal, internal, externalEdited === null ? null : purify(externalEdited), current?.externalReplyMessage);
    const setting: AutomaticRepliesSetting = {
      status: !enabled ? "disabled" : scheduled ? "scheduled" : "alwaysEnabled",
      externalAudience: personal ? personalAudience(external === "contactsOnly") : external,
      internalReplyMessage: internal,
      externalReplyMessage: externalMsg,
      ...(enabled && scheduled ? {
        scheduledStartDateTime: { dateTime: start.utc().format("YYYY-MM-DDTHH:mm:ss"), timeZone: "UTC" },
        scheduledEndDateTime: { dateTime: end.utc().format("YYYY-MM-DDTHH:mm:ss"), timeZone: "UTC" },
      } : {}),
    };
    setBusy(true);
    const saved = saveAutomaticReplies.fulfilled.match(await dispatch(saveAutomaticReplies(setting)));
    setBusy(false);
    if (saved) setEdited(false);
    return saved;
  };
  useUnsavedChanges(edited, save);
  const edit = <T,>(apply: (value: T) => void) => (value: T) => { apply(value); setEdited(true); };

  const editorInit = {
    language: tinymceLanguage(i18n.language),
    menubar: false, statusbar: false, branding: false, promotion: false, height: 180,
    skin: theme.palette.mode === "dark" ? "oxide-dark" : "oxide",
    content_css: theme.palette.mode === "dark" ? "dark" : "default",
    plugins: "lists link autolink",
    toolbar: "bold italic underline | bullist numlist | link | removeformat",
    content_style: `body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px;${theme.palette.mode === "dark" ? " background: #1b1e22;" : ""} }`,
  };
  const disabled = !enabled;

  return (
    <Section title={t("Automatic replies")} description={t("Let people know you are away. Replies are sent once per sender while automatic replies are on.")}>
      <MailboxSettingsStatus />
      <FormControlLabel control={<Switch checked={enabled} onChange={e => edit(setEnabled)(e.target.checked)} />} label={t("Turn on automatic replies")} />
      <Box sx={{ opacity: enabled ? 1 : 0.5, display: "flex", flexDirection: "column", gap: 1.5, mt: 1 }}>
        <FormControlLabel disabled={disabled} control={<Checkbox checked={scheduled} onChange={e => edit(setScheduled)(e.target.checked)} />} label={t("Send replies only during a time period")} />
        {scheduled && (
          <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
            <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
              <DateTimePicker label={t("Start time")} value={start} onChange={v => v && changeStart(v)} disabled={disabled} slotProps={{ textField: { size: "small" } }} />
              <DateTimePicker label={t("End time")} value={end} onChange={v => v && edit(setEnd)(v)} minDateTime={start} disabled={disabled}
                slotProps={{ textField: { size: "small", error: !validRange, helperText: !validRange ? t("The end time must be after the start time") : endPassed ? t("This time has already passed, no replies will be sent") : undefined } }} />
            </Box>
            <Typography variant="caption" color="text.secondary">{t("Times are in your current time zone ({{zone}}).", { zone: browserTimeZone() })}</Typography>
          </LocalizationProvider>
        )}
        <Typography variant="subtitle2">{personal ? t("Reply message") : t("Reply inside my organization")}</Typography>
        <Box sx={{ "& .tox-tinymce": { borderRadius: 1 } }}>
          <Editor licenseKey="gpl" key={"i" + (current?.internalReplyMessage || "").length} tinymceScriptSrc={TINYMCE_SCRIPT_SRC} onInit={(_e, ed) => { internalRef.current = ed; }} onDirty={() => setEdited(true)} initialValue={current?.internalReplyMessage || ""} init={editorInit} disabled={disabled} />
        </Box>
        {personal && <FormControlLabel disabled={disabled} control={<Checkbox checked={external === "contactsOnly"} onChange={e => edit(setExternal)(e.target.checked ? "contactsOnly" : "all")} />} label={t("Send replies only to my contacts")} />}
        {!personal && <FormControl disabled={disabled}>
          <FormLabel sx={{ fontSize: 14, fontWeight: 600, color: "text.primary" }}>{t("Reply to people outside my organization")}</FormLabel>
          <RadioGroup value={external} onChange={e => edit(setExternal)(e.target.value as typeof external)}>
            <FormControlLabel value="none" control={<Radio size="small" />} label={t("Don't send replies outside my organization")} />
            <FormControlLabel value="contactsOnly" control={<Radio size="small" />} label={t("Send replies only to my contacts")} />
            <FormControlLabel value="all" control={<Radio size="small" />} label={t("Send replies to everyone")} />
          </RadioGroup>
        </FormControl>}
        {!personal && external !== "none" && <>
          <FormControlLabel disabled={disabled} control={<Checkbox checked={sameExternal} onChange={e => edit(setSameExternal)(e.target.checked)} />} label={t("Use the same message for people outside my organization")} />
          {!sameExternal && (
            <Box sx={{ "& .tox-tinymce": { borderRadius: 1 } }}>
              <Editor licenseKey="gpl" key={"e" + (current?.externalReplyMessage || "").length} tinymceScriptSrc={TINYMCE_SCRIPT_SRC} onEditorChange={value => setExternalEdited(value)} onDirty={() => setEdited(true)} initialValue={externalInitial} init={editorInit} disabled={disabled} />
            </Box>
          )}
        </>}
      </Box>
      <Box sx={{ mt: 2 }}>
        <Button variant="contained" onClick={save} disabled={!ready || busy || (enabled && !validRange)}>{t("Save")}</Button>
      </Box>
    </Section>
  );
};
