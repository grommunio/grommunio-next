// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton, InputBase, ListItemIcon, ListItemText,
  ListSubheader, Menu, MenuItem, TextField, Tooltip, Typography,
} from "@mui/material";
import {
  AttachFile, Close, DeleteOutline, Fullscreen, FullscreenExit, KeyboardArrowDown, OpenInNew, PriorityHigh, Send,
  ArrowDownward, SaveOutlined, MarkEmailReadOutlined, Check, ErrorOutline, Refresh, MoreHoriz, ScheduleSend, DescriptionOutlined,
  LocalShippingOutlined, TextFormat,
} from "@mui/icons-material";
import { Editor } from "@tinymce/tinymce-react";
import { ChangeEvent, DragEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { alpha, useTheme } from "@mui/material/styles";
import type { Attachment, FileAttachment, Recipient } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import {
  addDraftAttachments, addInlineImage, composeClosed, discardCompose, registerComposeFlusher, removeDraftAttachment, saveDraft, saveOpenCompose,
  sendCompose, updatePrefs, uploadRemoved,
} from "../mailSlice";
import RecipientField from "./RecipientField";
import AttachmentList from "./AttachmentList";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import { TINYMCE_SCRIPT_SRC } from "../../../constants";
import { readableBytesFormat } from "../../../utils";
import { pushAlertStack } from "../../../features/alerts/alertsSlice";
import {
  carriesFiles, composeFocusTarget, defaultSendTime, dropsAsAttachments, htmlToPlainText, isValidEmail, mentionsAttachment, purify,
  replaceInlineImageSources, resolveCidSources, tinymceLanguage, toDateTimeLocal,
} from "../utils-compose";
import { listedAttachments, openPendingPopout, popoutKind, popoutUrl, textToHtml } from "../utils";
import { UNDO_SEND_DELAYS } from "../prefs";
import { getAttachment } from "../../../api/messages";
import { MessageSensitivity, SENSITIVITIES } from "../../../types/messages";
import TemplatesDialog from "./TemplatesDialog";
import { getAttachmentRaw, loadInlineImageUrls } from "../attachments";
import { loadSignatures } from "../../settings/signatures";
import { autoRepliesActive } from "../../settings/autoReplies";
import { useSettingsDialog } from "../../settings/useSettingsDialog";

type ComposeProps = {
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  // Offers to move the message into a window of its own
  canPopOut?: boolean;
};

const AUTOSAVE_DELAY = 5000;
const AUTOSAVE_RETRY_MAX = 60000;
// Below this the toolbar moves its less used buttons into the menu
const COMPACT_TOOLBAR_WIDTH = 640;
// #dfe2e6 comes out as the dark paper color, pictures are turned back
const DARK_EDITOR_STYLE = "html { background: #dfe2e6; filter: invert(1) hue-rotate(180deg); } body { background: transparent; } img, video, picture, svg { filter: invert(1) hue-rotate(180deg); }";

type SendPrompt = { kind: "subject" | "attachment"; sendAt?: string };

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Normal")
// t("Personal")
// t("Private")
// t("Confidential")
const SENSITIVITY_LABELS: Record<MessageSensitivity, string> = {
  normal: "Normal",
  personal: "Personal",
  private: "Private",
  confidential: "Confidential",
};

const ScheduleDialog = ({ open, onClose, onSchedule }: { open: boolean; onClose: () => void; onSchedule: (sendAt: string) => void }) => {
  const { t } = useTranslation();
  const [value, setValue] = useState("");

  useEffect(() => {
    if (open) setValue(toDateTimeLocal(defaultSendTime()));
  }, [open]);

  const date = new Date(value);
  const valid = !isNaN(date.getTime()) && date.getTime() > Date.now();

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t("Schedule send")}</DialogTitle>
      <DialogContent>
        <TextField
          fullWidth
          autoFocus
          type="datetime-local"
          label={t("Send at")}
          value={value}
          onChange={e => setValue(e.target.value)}
          error={!valid}
          helperText={valid ? t("The message waits in the outbox until then.") : t("Pick a time in the future")}
          InputLabelProps={{ shrink: true }}
          inputProps={{ min: toDateTimeLocal(new Date()) }}
          sx={{ mt: 1 }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">{t("Cancel")}</Button>
        <Button variant="contained" disabled={!valid} onClick={() => { onClose(); onSchedule(date.toISOString()); }}>{t("Schedule")}</Button>
      </DialogActions>
    </Dialog>
  );
};

// Where the message that is answered or forwarded starts
const QUOTE_SELECTOR = "hr, blockquote, #divRplyFwdMsg, #appendonsend, #mail-editor-reference-message-container, .gmail_quote";

const Compose = ({ fullscreen, onToggleFullscreen, canPopOut }: ComposeProps) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const compose = useTypeSelector(state => state.mail.compose);
  const undoSendDelay = useTypeSelector(state => state.mail.prefs.undoSendDelay);
  const scheduleSendUnsupported = useTypeSelector(state => state.mail.scheduleSendUnsupported);
  const mailPrefs = useTypeSelector(state => state.mail.prefs);
  const autoReplies = useTypeSelector(state => autoRepliesActive(state.settings.mailboxSettings.automaticRepliesSetting));
  const { open: openSettings } = useSettingsDialog();
  // The settings only exist in the main window
  const hasSettings = !popoutKind(window.location.search);
  const editorRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [to, setTo] = useState<Recipient[]>([]);
  const [cc, setCc] = useState<Recipient[]>([]);
  const [bcc, setBcc] = useState<Recipient[]>([]);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [importance, setImportance] = useState<"normal" | "high" | "low">("normal");
  const [readReceipt, setReadReceipt] = useState(false);
  const [deliveryReceipt, setDeliveryReceipt] = useState(false);
  const [replyTo, setReplyTo] = useState<Recipient[]>([]);
  const [showReplyTo, setShowReplyTo] = useState(false);
  const [sensitivity, setSensitivity] = useState<MessageSensitivity>("normal");
  const [plainText, setPlainText] = useState(false);
  const [confirmPlainText, setConfirmPlainText] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  // What the form holds while the editor is rebuilt for the other format
  const pendingBody = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const [optionsAnchor, setOptionsAnchor] = useState<HTMLElement | null>(null);
  // Read again whenever the menu opens, the settings may have changed them
  const signatures = useMemo(() => loadSignatures(mailPrefs, t("Signature")).signatures, [Boolean(optionsAnchor), mailPrefs, t]);
  const [sendAnchor, setSendAnchor] = useState<HTMLElement | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const [sendPrompt, setSendPrompt] = useState<SendPrompt | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // Seconds until a message with undo time left really goes out
  const [countdown, setCountdown] = useState<number | null>(null);
  const pendingSend = useRef(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout>>();
  const retryDelay = useRef(AUTOSAVE_DELAY);
  const unmounted = useRef(false);
  const dirtyRef = useRef(false);
  // editor blob:/data: URL -> cid: of uploaded inline images
  const inlineImages = useRef(new Map<string, string>());
  // object URLs for the draft's existing cid: images
  const objectUrls = useRef<string[]>([]);
  const [editorBody, setEditorBody] = useState<{ key: number; html: string }>();

  const key = compose?.key;
  const composeRef = useRef(compose);
  composeRef.current = compose;

  useEffect(() => {
    if (!compose || compose.status === "creating") return;
    const init = compose.initial;
    setTo(init.toRecipients);
    setCc(init.ccRecipients);
    setBcc(init.bccRecipients);
    setShowCc(init.ccRecipients.length > 0);
    setShowBcc(init.bccRecipients.length > 0);
    setSubject(init.subject);
    setImportance((init.importance as "normal" | "high" | "low") || "normal");
    setReadReceipt(init.isReadReceiptRequested);
    setDeliveryReceipt(init.isDeliveryReceiptRequested);
    setReplyTo(init.replyTo);
    setShowReplyTo(init.replyTo.length > 0);
    setSensitivity(init.sensitivity);
    setPlainText(init.plainText);
    pendingBody.current = null;
    setDirty(false);
    dirtyRef.current = false;
    setSaveFailed(false);
    setCountdown(null);
    pendingSend.current = false;
    retryDelay.current = AUTOSAVE_DELAY;
    clearTimeout(autosaveTimer.current);
    inlineImages.current = new Map();
    editorRef.current = null;
    setEditorReady(false);
    revokeObjectUrls();
    const formKey = compose.key;
    const draftId = compose.draftId;
    if (!draftId || !/cid:/i.test(init.body)) {
      setEditorBody({ key: formKey, html: init.body });
      return;
    }
    // Show existing inline images from the attachments, saving maps them back to cid:
    setEditorBody(undefined);
    loadInlineImageUrls(draftId).then(urls => {
      if (composeRef.current?.key !== formKey) {
        urls.forEach(url => URL.revokeObjectURL(url));
        return;
      }
      const resolved = resolveCidSources(init.body, urls);
      resolved.sources.forEach((cid, url) => inlineImages.current.set(url, cid));
      objectUrls.current = [...urls.values()];
      setEditorBody({ key: formKey, html: resolved.html });
    }).catch(() => {
      if (composeRef.current?.key === formKey) setEditorBody({ key: formKey, html: init.body });
    });
  }, [key, compose?.status === "creating"]);

  const revokeObjectUrls = () => {
    objectUrls.current.forEach(url => URL.revokeObjectURL(url));
    objectUrls.current = [];
  };
  useEffect(() => revokeObjectUrls, []);

  const currentPatch = useCallback(() => ({
    toRecipients: to,
    ccRecipients: cc,
    bccRecipients: bcc,
    replyTo,
    subject,
    body: editorRef.current || pendingBody.current !== null ?
      purify(replaceInlineImageSources(editorRef.current ? editorRef.current.getContent() : pendingBody.current, inlineImages.current)) :
      compose?.initial.body || "",
    plainText,
    importance,
    sensitivity,
    isReadReceiptRequested: readReceipt,
    isDeliveryReceiptRequested: deliveryReceipt,
  }), [to, cc, bcc, replyTo, subject, plainText, importance, sensitivity, readReceipt, deliveryReceipt, compose?.initial.body]);

  const markDirty = () => {
    if (!dirtyRef.current) {
      dirtyRef.current = true;
      setDirty(true);
    }
    scheduleAutosave(AUTOSAVE_DELAY);
  };

  const scheduleAutosave = (delay: number) => {
    clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => saveRef.current(true, delay > AUTOSAVE_DELAY), delay);
  };

  const markUnsaved = () => {
    dirtyRef.current = true;
    setDirty(true);
  };

  // A failed save leaves the form dirty, closing would drop the edits otherwise. Autosaves try again, slower each time.
  const save = async (auto: boolean, retry = false): Promise<boolean> => {
    clearTimeout(autosaveTimer.current);
    const formKey = composeRef.current?.key;
    if (auto && !dirtyRef.current) return true;
    const result = await dispatch(saveDraft({ patch: takePatch(), silent: auto, quiet: retry }));
    if (unmounted.current || composeRef.current?.key !== formKey) return false;
    if (saveDraft.fulfilled.match(result)) {
      retryDelay.current = AUTOSAVE_DELAY;
      setSaveFailed(false);
      return true;
    }
    markUnsaved();
    setSaveFailed(true);
    if (auto) {
      retryDelay.current = Math.min(retryDelay.current * 2, AUTOSAVE_RETRY_MAX);
      scheduleAutosave(retryDelay.current);
    }
    return false;
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // later edits mark the form dirty again
  const takePatch = () => {
    const patch = currentPatchRef.current();
    dirtyRef.current = false;
    setDirty(false);
    // TinyMCE only fires "dirty" again after its flag was reset
    editorRef.current?.setDirty(false);
    return patch;
  };

  const currentPatchRef = useRef(currentPatch);
  currentPatchRef.current = currentPatch;

  // Leaving the mail module unmounts the form while the message stays open: save what was typed.
  // A layout effect, the editor is gone by the time passive cleanups run.
  useLayoutEffect(() => {
    unmounted.current = false;
    return unmount;
  }, []);
  const unmount = () => {
    unmounted.current = true;
    clearTimeout(autosaveTimer.current);
    const current = composeRef.current;
    if (!current) return;
    // The undo time ends with the form
    if (pendingSend.current) {
      pendingSend.current = false;
      dispatch(sendCompose({ patch: currentPatchRef.current() }));
      return;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    dispatch(saveOpenCompose(current.key, currentPatchRef.current()));
  };

  useEffect(() => { if (compose && compose.status !== "creating") markDirtyIfChanged(); }, [to, cc, bcc, replyTo, subject, plainText, importance, sensitivity, readReceipt, deliveryReceipt]);
  const initialised = useRef(false);
  const markDirtyIfChanged = () => {
    if (!initialised.current) { initialised.current = true; return; }
    markDirty();
  };
  useEffect(() => { initialised.current = false; }, [key]);

  const recipients = useMemo(() => [...to, ...cc, ...bcc], [to, cc, bcc]);
  const allAddresses = useMemo(() => [...recipients, ...replyTo], [recipients, replyTo]);
  // Embedded images are part of the text, not of the list
  const attachments = useMemo(() => listedAttachments(compose?.initial.attachments || [], compose?.initial.body || "", false),
    [compose?.initial.attachments, compose?.initial.body]);
  const invalid = allAddresses.filter(r => !isValidEmail(r.emailAddress?.address || ""));

  // sendAt schedules the message. Each confirmed question is skipped the next time round.
  const handleSend = (sendAt?: string, confirmed: { subject?: boolean; attachment?: boolean } = {}) => {
    setSendAnchor(null);
    // Ctrl+Enter bypasses the disabled Send button
    const status = composeRef.current?.status;
    if (!composeRef.current || status === "sending" || status === "creating" || pendingSend.current) return;
    if (recipients.length === 0) {
      dispatch(pushAlertStack({ message: t("Add at least one recipient"), severity: "warning" }));
      return;
    }
    if (invalid.length) {
      dispatch(pushAlertStack({ message: t("Some addresses are invalid"), severity: "warning" }));
      return;
    }
    if (composeRef.current.uploads.some(upload => !upload.error)) {
      dispatch(pushAlertStack({ message: t("Wait until the attachments are uploaded"), severity: "warning" }));
      return;
    }
    if (composeRef.current.uploads.length) {
      dispatch(pushAlertStack({ message: t("Some attachments could not be uploaded. Try again or remove them."), severity: "warning" }));
      return;
    }
    if (!confirmed.subject && !subject.trim()) {
      setSendPrompt({ kind: "subject", sendAt });
      return;
    }
    if (!confirmed.attachment && attachments.length === 0 && mentionsAttachment(editorRef.current?.getContent() || "")) {
      setSendPrompt({ kind: "attachment", sendAt });
      return;
    }
    if (!sendAt && undoSendDelay > 0) {
      pendingSend.current = true;
      setCountdown(undoSendDelay);
      return;
    }
    send(sendAt);
  };

  const send = async (sendAt?: string): Promise<boolean> => {
    clearTimeout(autosaveTimer.current);
    pendingSend.current = false;
    setCountdown(null);
    const result = await dispatch(sendCompose({ patch: takePatch(), sendAt }));
    if (sendCompose.fulfilled.match(result)) return true;
    // Still open with everything in it, keep it saved
    if (!unmounted.current) {
      markUnsaved();
      scheduleAutosave(AUTOSAVE_DELAY);
    }
    return false;
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      sendRef.current();
      return;
    }
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const undoSend = () => {
    pendingSend.current = false;
    setCountdown(null);
  };

  const handleSave = () => save(false);

  // Outlook keeps closed messages as drafts, untouched replies/forwards get dropped
  const flush = async (): Promise<boolean> => {
    clearTimeout(autosaveTimer.current);
    const current = composeRef.current;
    if (!current || current.status === "creating" || current.status === "sending") return true;
    if (pendingSend.current) return send();
    const untouched = !dirtyRef.current && !current.lastSaved;
    if (untouched && current.draftId && (current.mode === "reply" || current.mode === "replyAll" || current.mode === "forward")) {
      await dispatch(discardCompose());
      return true;
    }
    const hasText = subject || recipients.length || editorRef.current?.getContent({ format: "text" })?.trim();
    if (dirtyRef.current || (!current.draftId && hasText)) return save(false);
    return true;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // Lets startCompose save this draft before another compose replaces it
  useEffect(() => {
    registerComposeFlusher(() => flushRef.current());
    return () => registerComposeFlusher(null);
  }, []);

  const uploading = Boolean(compose?.uploads.some(upload => !upload.error));
  const unsaved = dirty || compose?.status === "saving" || uploading || countdown !== null;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const handleClose = async () => {
    if (await flush()) dispatch(composeClosed());
  };

  // The new window loads the draft from the server, so everything is saved first
  const handlePopOut = async () => {
    const popup = openPendingPopout();
    if (!popup) {
      dispatch(pushAlertStack({ message: t("The browser blocked the new window"), severity: "warning" }));
      return;
    }
    clearTimeout(autosaveTimer.current);
    const result = await dispatch(saveDraft({ patch: takePatch(), silent: true }));
    if (!saveDraft.fulfilled.match(result)) {
      popup.close();
      markUnsaved();
      setSaveFailed(true);
      return;
    }
    popup.location.replace(popoutUrl("compose", "drafts", result.payload.draftId));
    dispatch(composeClosed());
  };

  // Pasted images become inline attachments referenced by cid:
  const uploadImage = async (blobInfo: { blob: () => Blob; filename: () => string; base64: () => string; blobUri: () => string }) => {
    const blob = blobInfo.blob();
    const file = new File([blob], blobInfo.filename(), { type: blob.type || "image/png" });
    const cid = await dispatch(addInlineImage({ file, patch: currentPatchRef.current() })).unwrap();
    // The editor keeps showing the local image, the saved body references the attachment
    inlineImages.current.set(blobInfo.blobUri(), cid);
    inlineImages.current.set(`data:${blob.type || "image/png"};base64,${blobInfo.base64()}`, cid);
    // TinyMCE revokes its own blob URL once the upload is done, so the picture gets one that lives as long as the form
    const url = URL.createObjectURL(blob);
    objectUrls.current.push(url);
    inlineImages.current.set(url, cid);
    return url;
  };

  const handleDiscard = () => {
    clearTimeout(autosaveTimer.current);
    dirtyRef.current = false;
    dispatch(discardCompose());
  };

  const addFiles = (files: FileList | File[] | null) => {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    // Attachment changes are edits: an untouched reply must not be discarded with them
    markDirty();
    dispatch(addDraftAttachments({ files: list, patch: currentPatch() }));
  };

  const handleFiles = (e: ChangeEvent<HTMLInputElement>) => {
    addFiles(e.target.files);
    e.target.value = "";
  };

  // Enter and leave fire for every element crossed, the editor frame included: count them
  const dragEnter = (transfer: DataTransfer | null) => {
    if (!carriesFiles(transfer)) return;
    dragDepth.current++;
    setDragging(true);
  };
  const dragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const dragEnd = () => {
    dragDepth.current = 0;
    setDragging(false);
  };

  const handleDrop = (e: DragEvent) => {
    if (!carriesFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragEnd();
    addFiles(e.dataTransfer.files);
  };

  // Drops on the editor never reach the form. Images stay with the editor, which embeds them.
  const handleEditorDrop = (e: globalThis.DragEvent) => {
    dragEnd();
    const files = e.dataTransfer?.files;
    if (!files?.length || (!plainText && !dropsAsAttachments(files))) return;
    e.preventDefault();
    addFiles(files);
  };
  const editorDrag = useRef({ enter: dragEnter, leave: dragLeave, drop: handleEditorDrop });
  editorDrag.current = { enter: dragEnter, leave: dragLeave, drop: handleEditorDrop };

  // The editor is built anew: its toolbar and paste handling differ between the formats
  const switchFormat = (plain: boolean) => {
    if (key === undefined) return;
    const html = editorRef.current ? editorRef.current.getContent() : editorBody?.html || "";
    const body = plain ? textToHtml(htmlToPlainText(html)) : html;
    pendingBody.current = body;
    editorRef.current = null;
    setEditorReady(false);
    setEditorBody({ key, html: body });
    setPlainText(plain);
  };

  const insertTemplate = (html: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    editor.insertContent(plainText ? textToHtml(htmlToPlainText(html)) : html);
    markDirty();
  };

  // Swaps the signature in the text, a new one goes above the quoted message
  const insertSignature = (html: string | null) => {
    const editor = editorRef.current;
    if (!editor) return;
    const body: HTMLElement = editor.getBody();
    const content = html === null ? "" : plainText ? textToHtml(htmlToPlainText(html)) : html;
    editor.undoManager.transact(() => {
      const existing = body.querySelector("div.signature");
      if (existing) {
        if (html === null) existing.remove();
        else existing.innerHTML = content;
        return;
      }
      if (html === null) return;
      const block: HTMLElement = editor.getDoc().createElement("div");
      block.className = "signature";
      block.innerHTML = content;
      let quote = body.querySelector(QUOTE_SELECTOR);
      while (quote?.parentElement && quote.parentElement !== body) quote = quote.parentElement;
      body.insertBefore(block, quote);
    });
    editor.nodeChanged();
    markDirty();
  };

  const handleEditorInit = (editor: any) => {
    pendingBody.current = null;
    editorRef.current = editor;
    setEditorReady(true);
    const doc: Document = editor.getDoc();
    doc.addEventListener("dragenter", e => editorDrag.current.enter(e.dataTransfer));
    doc.addEventListener("dragleave", () => editorDrag.current.leave());
    const current = composeRef.current;
    if (current && composeFocusTarget(current.mode, current.initial) === "body") editor.focus();
  };

  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !("ResizeObserver" in window)) return;
    const observer = new ResizeObserver(entries => setCompact(entries[0].contentRect.width < COMPACT_TOOLBAR_WIDTH));
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [Boolean(compose)]);

  const fetchContent = async (attachment: Attachment) => {
    if (!compose?.draftId) return attachment as FileAttachment;
    return getAttachment(compose.draftId, attachment.id!);
  };

  const fetchRaw = async (attachment: Attachment) => {
    if (!compose?.draftId) throw new Error(t("The draft has not been saved yet"));
    return getAttachmentRaw(compose.draftId, attachment.id!);
  };

  if (!compose) return null;

  const busy = compose.status === "creating" || compose.status === "sending" || countdown !== null;
  // Cc/Bcc only messages are valid too
  const hasContent = recipients.length > 0 || subject.length > 0;
  const focusTarget = composeFocusTarget(compose.mode, compose.initial);
  const toggleImportance = (value: "high" | "low") => setImportance(importance === value ? "normal" : value);
  const askDiscard = () => (hasContent || compose.draftId ? setConfirmDiscard(true) : handleDiscard());
  const statusText = compose.status === "sending" ? t("Sending…") : uploading ? t("Uploading attachments…") : compose.status === "saving" ? t("Saving…") :
    dirty ? (saveFailed ? t("Not saved") : t("Unsaved changes")) : compose.lastSaved ? t("Draft saved") : "";

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", height: "100%", bgcolor: "background.paper", position: "relative" }}
      onDragEnter={e => dragEnter(e.dataTransfer)}
      onDragOver={e => { if (carriesFiles(e.dataTransfer)) e.preventDefault(); }}
      onDragLeave={dragLeave}
      onDrop={handleDrop}
      component="section"
      role="region"
      aria-label={t("Compose")}
    >
      {dragging && (
        <Box sx={{ position: "absolute", inset: 8, zIndex: 5, border: "2px dashed", borderColor: "primary.main", borderRadius: 2, bgcolor: "rgba(29,75,153,0.06)", display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
          <Typography color="primary">{t("Drop files to attach them")}</Typography>
        </Box>
      )}
      {/* Wraps as a last resort, Close must stay reachable in any pane width */}
      <Box ref={toolbarRef} sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: compact ? 0.5 : 1, px: compact ? 1 : 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Button variant="contained" startIcon={<Send />} onClick={() => handleSend()} disabled={busy || !hasContent || uploading} sx={{ pr: 1.5, flexShrink: 0 }}>
          {t("Send")}
        </Button>
        <IconButton size="small" onClick={e => setSendAnchor(e.currentTarget)} disabled={busy} aria-label={t("Send options")} sx={{ ml: compact ? -0.5 : -1 }}>
          <KeyboardArrowDown />
        </IconButton>
        <Menu anchorEl={sendAnchor} open={Boolean(sendAnchor)} onClose={() => setSendAnchor(null)}>
          <MenuItem onClick={() => handleSend()} disabled={uploading}><ListItemIcon><Send fontSize="small" /></ListItemIcon><ListItemText>{t("Send")}</ListItemText></MenuItem>
          {!scheduleSendUnsupported && (
            <MenuItem onClick={() => { setSendAnchor(null); setScheduleOpen(true); }} disabled={uploading || !hasContent}>
              <ListItemIcon><ScheduleSend fontSize="small" /></ListItemIcon><ListItemText>{t("Schedule send")}</ListItemText>
            </MenuItem>
          )}
          <MenuItem onClick={() => { setSendAnchor(null); handleSave(); }}><ListItemIcon><SaveOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Save draft")}</ListItemText></MenuItem>
          <Divider />
          <ListSubheader sx={{ lineHeight: "32px", bgcolor: "transparent" }}>{t("Undo send")}</ListSubheader>
          {UNDO_SEND_DELAYS.map(seconds => (
            <MenuItem key={seconds} dense selected={undoSendDelay === seconds} onClick={() => { dispatch(updatePrefs({ undoSendDelay: seconds })); setSendAnchor(null); }}>
              <ListItemIcon>{undoSendDelay === seconds && <Check fontSize="small" />}</ListItemIcon>
              <ListItemText>{seconds === 0 ? t("Off") : t("{{seconds}} seconds", { seconds })}</ListItemText>
            </MenuItem>
          ))}
        </Menu>
        <Tooltip title={t("Attach file")}>
          <IconButton onClick={() => fileInputRef.current?.click()} disabled={busy} aria-label={t("Attach file")}><AttachFile /></IconButton>
        </Tooltip>
        {!compact && <>
          <Tooltip title={importance === "high" ? t("Normal importance") : t("High importance")}>
            <IconButton color={importance === "high" ? "error" : "default"} onClick={() => toggleImportance("high")} aria-pressed={importance === "high"} aria-label={t("High importance")}>
              <PriorityHigh />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("Low importance")}>
            <IconButton color={importance === "low" ? "primary" : "default"} onClick={() => toggleImportance("low")} aria-pressed={importance === "low"} aria-label={t("Low importance")}>
              <ArrowDownward />
            </IconButton>
          </Tooltip>
        </>}
        {compact ? (
          <Tooltip title={t("Options")}>
            <IconButton onClick={e => setOptionsAnchor(e.currentTarget)} aria-label={t("Options")}><MoreHoriz /></IconButton>
          </Tooltip>
        ) : (
          <Button size="small" color="inherit" endIcon={<KeyboardArrowDown />} onClick={e => setOptionsAnchor(e.currentTarget)}>{t("Options")}</Button>
        )}
        <Menu anchorEl={optionsAnchor} open={Boolean(optionsAnchor)} onClose={() => setOptionsAnchor(null)}>
          {compact && [
            <MenuItem key="high" onClick={() => { toggleImportance("high"); setOptionsAnchor(null); }}>
              <ListItemIcon>{importance === "high" ? <Check fontSize="small" /> : <PriorityHigh fontSize="small" />}</ListItemIcon>
              <ListItemText>{t("High importance")}</ListItemText>
            </MenuItem>,
            <MenuItem key="low" onClick={() => { toggleImportance("low"); setOptionsAnchor(null); }}>
              <ListItemIcon>{importance === "low" ? <Check fontSize="small" /> : <ArrowDownward fontSize="small" />}</ListItemIcon>
              <ListItemText>{t("Low importance")}</ListItemText>
            </MenuItem>,
          ]}
          <MenuItem onClick={() => { setReadReceipt(!readReceipt); setOptionsAnchor(null); }}>
            <ListItemIcon>{readReceipt ? <Check fontSize="small" /> : <MarkEmailReadOutlined fontSize="small" />}</ListItemIcon>
            <ListItemText>{t("Request a read receipt")}</ListItemText>
          </MenuItem>
          <MenuItem onClick={() => { setDeliveryReceipt(!deliveryReceipt); setOptionsAnchor(null); }}>
            <ListItemIcon>{deliveryReceipt ? <Check fontSize="small" /> : <LocalShippingOutlined fontSize="small" />}</ListItemIcon>
            <ListItemText>{t("Request a delivery receipt")}</ListItemText>
          </MenuItem>
          {!showBcc && (
            <MenuItem onClick={() => { setShowBcc(true); setOptionsAnchor(null); }}>
              <ListItemText inset>{t("Show Bcc")}</ListItemText>
            </MenuItem>
          )}
          {!showReplyTo && (
            <MenuItem onClick={() => { setShowReplyTo(true); setOptionsAnchor(null); }}>
              <ListItemText inset>{t("Show Reply to")}</ListItemText>
            </MenuItem>
          )}
          <MenuItem disabled={!editorReady} onClick={() => { setOptionsAnchor(null); if (plainText) switchFormat(false); else setConfirmPlainText(true); }}>
            <ListItemIcon><TextFormat fontSize="small" /></ListItemIcon>
            <ListItemText>{plainText ? t("Switch to formatted text") : t("Switch to plain text")}</ListItemText>
          </MenuItem>
          <MenuItem disabled={!editorReady} onClick={() => { setOptionsAnchor(null); setTemplatesOpen(true); }}>
            <ListItemIcon><DescriptionOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>{t("My templates")}</ListItemText>
          </MenuItem>
          <Divider />
          <ListSubheader sx={{ lineHeight: "32px", bgcolor: "transparent" }}>{t("Insert signature")}</ListSubheader>
          {signatures.map(signature => (
            <MenuItem key={signature.id} dense disabled={!editorReady} onClick={() => { setOptionsAnchor(null); insertSignature(signature.html); }}>
              <ListItemText inset>{signature.name}</ListItemText>
            </MenuItem>
          ))}
          <MenuItem dense disabled={!editorReady} onClick={() => { setOptionsAnchor(null); insertSignature(null); }}>
            <ListItemText inset>{t("No signature")}</ListItemText>
          </MenuItem>
          {hasSettings && (
            <MenuItem dense onClick={() => { setOptionsAnchor(null); openSettings("mail-compose"); }}>
              <ListItemText inset>{t("Manage signatures")}</ListItemText>
            </MenuItem>
          )}
          <Divider />
          <ListSubheader sx={{ lineHeight: "32px", bgcolor: "transparent" }}>{t("Sensitivity")}</ListSubheader>
          {SENSITIVITIES.map(value => (
            <MenuItem key={value} dense selected={sensitivity === value} onClick={() => { setSensitivity(value); setOptionsAnchor(null); }}>
              <ListItemIcon>{sensitivity === value && <Check fontSize="small" />}</ListItemIcon>
              <ListItemText>{t(SENSITIVITY_LABELS[value])}</ListItemText>
            </MenuItem>
          ))}
          {compact && [
            <Divider key="divider" />,
            <MenuItem key="discard" disabled={busy} onClick={() => { setOptionsAnchor(null); askDiscard(); }}>
              <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon>
              <ListItemText>{t("Discard")}</ListItemText>
            </MenuItem>,
          ]}
        </Menu>
        <Box sx={{ display: "flex", alignItems: "center", ml: "auto", flexShrink: 0 }}>
          {!compact && (
            <Typography variant="caption" color={saveFailed && dirty ? "error" : "text.secondary"} sx={{ mr: 1 }} aria-live="polite">{statusText}</Typography>
          )}
          {compact && saveFailed && dirty && <Tooltip title={t("Not saved")}><ErrorOutline color="error" fontSize="small" sx={{ mr: 0.5 }} /></Tooltip>}
          {!compact && (
            <Tooltip title={t("Discard")}>
              <IconButton onClick={askDiscard} disabled={busy} aria-label={t("Discard")}><DeleteOutline /></IconButton>
            </Tooltip>
          )}
          {canPopOut && (
            <Tooltip title={t("Open in new window")}>
              <span>
                <IconButton onClick={handlePopOut} disabled={busy || uploading} aria-label={t("Open in new window")}><OpenInNew /></IconButton>
              </span>
            </Tooltip>
          )}
          {onToggleFullscreen && (
            <Tooltip title={fullscreen ? t("Exit full screen") : t("Full screen")}>
              <IconButton onClick={onToggleFullscreen} aria-label={fullscreen ? t("Exit full screen") : t("Full screen")}>{fullscreen ? <FullscreenExit /> : <Fullscreen />}</IconButton>
            </Tooltip>
          )}
          <Tooltip title={t("Close")}>
            <IconButton onClick={handleClose} disabled={busy} aria-label={t("Close")}><Close /></IconButton>
          </Tooltip>
        </Box>
      </Box>

      {compose.status === "creating" ? (
        <Box sx={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><CircularProgress /></Box>
      ) : (
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflowY: "auto", position: "relative" }}>
          {countdown !== null && (
            <Box sx={{ position: "sticky", top: 0, zIndex: 4, display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.75, bgcolor: alpha(theme.palette.primary.main, 0.12), backdropFilter: "blur(4px)" }} role="status">
              <CircularProgress size={16} />
              <Typography variant="body2" sx={{ flex: 1 }}>{t("Sending in {{seconds}} s", { seconds: countdown })}</Typography>
              <Button size="small" variant="outlined" onClick={undoSend} autoFocus>{t("Undo")}</Button>
              <Button size="small" onClick={() => send()}>{t("Send now")}</Button>
            </Box>
          )}
          {autoReplies && (
            <Alert severity="info" sx={{ borderRadius: 0, py: 0, alignItems: "center", flexShrink: 0 }}
              action={hasSettings ? <Button color="inherit" size="small" onClick={() => openSettings("mail-autoreplies")}>{t("Edit")}</Button> : undefined}>
              {t("Automatic replies are on")}
            </Alert>
          )}
          <Box sx={{ px: 2 }}>
            <Box sx={{ display: "flex", alignItems: "center", borderBottom: 1, borderColor: "divider", py: 0.25 }}>
              <RecipientField
                label={t("To")}
                value={to}
                onChange={setTo}
                autoFocus={focusTarget === "to"}
                endAdornment={<>
                  {!showCc && <Button size="small" onClick={() => setShowCc(true)} sx={{ minWidth: 0 }}>{t("Cc")}</Button>}
                  {!showBcc && <Button size="small" onClick={() => setShowBcc(true)} sx={{ minWidth: 0 }}>{t("Bcc")}</Button>}
                </>}
              />
            </Box>
            {showCc && (
              <Box sx={{ display: "flex", alignItems: "center", borderBottom: 1, borderColor: "divider", py: 0.25 }}>
                <RecipientField label={t("Cc")} value={cc} onChange={setCc} />
              </Box>
            )}
            {showBcc && (
              <Box sx={{ display: "flex", alignItems: "center", borderBottom: 1, borderColor: "divider", py: 0.25 }}>
                <RecipientField label={t("Bcc")} value={bcc} onChange={setBcc} />
              </Box>
            )}
            {showReplyTo && (
              <Box sx={{ display: "flex", alignItems: "center", borderBottom: 1, borderColor: "divider", py: 0.25 }}>
                <RecipientField label={t("Reply to")} value={replyTo} onChange={setReplyTo} />
              </Box>
            )}
            <Box sx={{ display: "flex", alignItems: "center", borderBottom: 1, borderColor: "divider", py: 0.75 }}>
              <InputBase
                fullWidth
                placeholder={t("Add a subject")}
                value={subject}
                onChange={e => setSubject(e.target.value)}
                autoFocus={focusTarget === "subject"}
                inputProps={{ "aria-label": t("Subject") }}
                sx={{ fontSize: 15, fontWeight: 500 }}
              />
            </Box>
            {attachments.length > 0 && (
              <Box sx={{ py: 1 }}>
                <AttachmentList
                  dense
                  attachments={attachments}
                  fetchContent={fetchContent}
                  fetchRaw={fetchRaw}
                  onRemove={attachment => { markDirty(); dispatch(removeDraftAttachment(attachment.id!)); }}
                />
              </Box>
            )}
            {compose.uploads.length > 0 && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, py: 1 }}>
                {compose.uploads.map(upload => (
                  <Box
                    key={upload.id}
                    title={upload.error && t(upload.error)}
                    sx={{ display: "inline-flex", alignItems: "center", gap: 1, pl: 1, pr: 0.5, py: 0.5, border: 1, borderColor: upload.error ? "error.main" : "divider", borderRadius: 1.5 }}
                  >
                    {upload.error ?
                      <ErrorOutline color="error" fontSize="small" /> :
                      <CircularProgress size={16} variant={upload.progress > 0 ? "determinate" : "indeterminate"} value={upload.progress * 100} />}
                    <Box sx={{ display: "flex", flexDirection: "column", lineHeight: 1.2, pr: 0.5 }}>
                      <Typography variant="body2" noWrap sx={{ maxWidth: 200 }}>{upload.name}</Typography>
                      <Typography variant="caption" color={upload.error ? "error" : "text.secondary"}>
                        {upload.error ? t("Upload failed") : upload.progress > 0 ?
                          `${Math.round(upload.progress * 100)} % · ${readableBytesFormat(upload.size)}` :
                          `${t("Uploading…")} ${readableBytesFormat(upload.size)}`}
                      </Typography>
                    </Box>
                    {upload.error && <>
                      <Tooltip title={t("Try again")}>
                        <IconButton size="small" aria-label={t("Upload {{name}} again", { name: upload.name })} onClick={() => dispatch(addDraftAttachments({ retryId: upload.id, patch: currentPatch() }))}>
                          <Refresh fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title={t("Remove")}>
                        <IconButton size="small" aria-label={t("Remove {{name}}", { name: upload.name })} onClick={() => dispatch(uploadRemoved(upload.id))}>
                          <DeleteOutline fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </>}
                  </Box>
                ))}
              </Box>
            )}
          </Box>
          <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 320, p: 2, pt: 1, "& .tox .tox-edit-area__iframe": { borderRadius: 1 }, "& .tox-tinymce": { border: "none !important", flex: 1 }, "& .tox .tox-edit-area::before": { border: "none !important" } }}>
            {!editorReady && <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress size={24} /></Box>}
            {editorBody && editorBody.key === key && <Editor licenseKey="gpl"
              key={`${key}-${plainText}`}
              tinymceScriptSrc={TINYMCE_SCRIPT_SRC}
              onInit={(_evt, editor) => handleEditorInit(editor)}
              initialValue={editorBody.html}
              onDirty={markDirty}
              onKeyDown={(e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); handleSend(); } }}
              init={{
                language: tinymceLanguage(i18n.language),
                menubar: false,
                statusbar: false,
                branding: false,
                promotion: false,
                skin: theme.palette.mode === "dark" ? "oxide-dark" : "oxide",
                // The content stays a light page like the recipient gets it. Dark mode only
                // inverts how it is shown, so quoted mails with their own colors stay readable.
                content_css: "default",
                plugins: plainText ? "autolink searchreplace" : "lists link image table autolink emoticons charmap searchreplace",
                toolbar: plainText ? false : "undo redo | blocks fontfamily fontsize | bold italic underline strikethrough forecolor backcolor | alignleft aligncenter alignright | bullist numlist outdent indent | link image table emoticons | removeformat",
                toolbar_mode: "sliding",
                // Fills the pane and scrolls inside, so recipients and formatting stay in view
                height: "100%",
                resize: false,
                paste_data_images: !plainText,
                paste_as_text: plainText,
                automatic_uploads: true,
                images_upload_handler: uploadImage,
                convert_urls: false,
                browser_spellcheck: true,
                content_style: 'html { color-scheme: light; } body { background: #fff; color: #000; font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 14px; }'
                  + (theme.palette.mode === "dark" ? " " + DARK_EDITOR_STYLE : ""),
                // Existing inline images are attachments already, never upload them again
                setup: (editor: any) => {
                  editor.on("PreInit", () => {
                    editor.editorUpload?.addFilter((img: HTMLImageElement) => !inlineImages.current.has(img.getAttribute("src") || ""));
                  });
                  editor.on("drop", (e: globalThis.DragEvent) => editorDrag.current.drop(e));
                },
              }}
            />}
          </Box>
        </Box>
      )}
      <input ref={fileInputRef} type="file" hidden multiple onChange={handleFiles} />
      <ConfirmDialog
        open={confirmDiscard}
        title={t("Discard draft?")}
        description={t("The message and its attachments will be deleted.")}
        confirmLabel={t("Discard")}
        destructive
        onConfirm={handleDiscard}
        onClose={() => setConfirmDiscard(false)}
      />
      <ConfirmDialog
        open={Boolean(sendPrompt)}
        title={sendPrompt?.kind === "attachment" ? t("Send without an attachment?") : t("Send without a subject?")}
        description={sendPrompt?.kind === "attachment" ? t("The message mentions an attachment, but nothing is attached.") : t("This message has no subject.")}
        confirmLabel={t("Send anyway")}
        onConfirm={() => sendPrompt && handleSend(sendPrompt.sendAt, { subject: true, attachment: sendPrompt.kind === "attachment" })}
        // Confirming may have raised the next question, that one stays open
        onClose={() => setSendPrompt(current => current === sendPrompt ? null : current)}
      />
      <ConfirmDialog
        open={confirmPlainText}
        title={t("Switch to plain text?")}
        description={t("Formatting, pictures in the text and links are removed.")}
        confirmLabel={t("Switch")}
        onConfirm={() => switchFormat(true)}
        onClose={() => setConfirmPlainText(false)}
      />
      <TemplatesDialog
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        subject={subject}
        getHtml={() => editorRef.current?.getContent() || ""}
        onInsert={insertTemplate}
      />
      <ScheduleDialog open={scheduleOpen} onClose={() => setScheduleOpen(false)} onSchedule={sendAt => handleSend(sendAt)} />
    </Box>
  );
};

export default Compose;
