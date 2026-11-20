// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, ButtonBase, CircularProgress, Dialog, DialogContent, IconButton, Tooltip, Typography } from "@mui/material";
import {
  Close, Description, Download, Image as ImageIcon, InsertDriveFileOutlined, PictureAsPdf, Slideshow, TableChart,
  FolderZip, AudioFile, VideoFile, Event, EventAvailableOutlined, ContactPage, DeleteOutline, MailOutline, CloudOutlined, OpenInNew,
} from "@mui/icons-material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Attachment, FileAttachment, ItemAttachment, Message } from "microsoft-graph";
import { readableBytesFormat } from "../../../utils";
import { base64ToBytes, downloadAttachment, downloadBlob, formatFullDate, formatRecipient } from "../utils";
import { itemFileExtension, itemKind } from "../attachments";
import MessageBody from "./MessageBody";
import { useTypeDispatch } from "../../../store";
import { pushAlertStack } from "../../alerts/alertsSlice";
import { importToDefaultCalendar } from "../../calendar/calendarSlice";
import { parseIcs } from "../../calendar/ics";

type AttachmentListProps = {
  // Without the images the body shows, see listedAttachments
  attachments: Attachment[];
  fetchContent: (attachment: Attachment) => Promise<FileAttachment>;
  // MIME for attached messages, needed for item attachments
  fetchRaw?: (attachment: Attachment) => Promise<Blob>;
  // The attached item itself, to read attached messages in place
  fetchItem?: (attachment: Attachment) => Promise<ItemAttachment>;
  onRemove?: (attachment: Attachment) => void;
  dense?: boolean;
  // Where files shared from cloud storage can be opened
  webLink?: string | null;
};

const odataType = (attachment: Attachment) => (attachment as any)["@odata.type"] as string | undefined;

const isCloudFile = (attachment: Attachment) => odataType(attachment) === "#microsoft.graph.referenceAttachment";

const isCalendarFile = (attachment: Attachment) => odataType(attachment) !== "#microsoft.graph.itemAttachment" && !isCloudFile(attachment)
  && ((attachment.contentType || "").toLowerCase().startsWith("text/calendar") || /\.ics$/i.test(attachment.name || ""));

const MAX_ICS_SIZE = 5 * 1024 * 1024;

const NO_INLINE: Attachment[] = [];

export function attachmentIcon(attachment: Attachment) {
  const type = (attachment.contentType || "").toLowerCase();
  const name = (attachment.name || "").toLowerCase();
  if (odataType(attachment) === "#microsoft.graph.itemAttachment") {
    const kind = itemKind(attachment);
    if (kind === "event") return <Event color="action" />;
    if (kind === "contact") return <ContactPage color="action" />;
    return kind === "message" ? <MailOutline color="action" /> : <Description color="action" />;
  }
  if (isCloudFile(attachment)) return <CloudOutlined color="action" />;
  if (type.startsWith("image/")) return <ImageIcon color="action" />;
  if (type === "application/pdf" || name.endsWith(".pdf")) return <PictureAsPdf color="error" />;
  if (/spreadsheet|excel|csv/.test(type) || /\.(xlsx?|csv|ods)$/.test(name)) return <TableChart sx={{ color: "#1d6f42" }} />;
  if (/presentation|powerpoint/.test(type) || /\.(pptx?|odp)$/.test(name)) return <Slideshow sx={{ color: "#c43e1c" }} />;
  if (/msword|wordprocessing|opendocument\.text/.test(type) || /\.(docx?|odt|rtf)$/.test(name)) return <Description sx={{ color: "#2b579a" }} />;
  if (/zip|compressed|tar|7z|rar/.test(type) || /\.(zip|7z|rar|gz|tgz)$/.test(name)) return <FolderZip color="action" />;
  if (type.startsWith("audio/")) return <AudioFile color="action" />;
  if (type.startsWith("video/")) return <VideoFile color="action" />;
  return <InsertDriveFileOutlined color="action" />;
}

// Plural forms of the attachment count:
// t("{{count}} attachments_one")
// t("{{count}} attachments_other")
const AttachmentList = ({ attachments, fetchContent, fetchRaw, fetchItem, onRemove, dense, webLink }: AttachmentListProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [savingAll, setSavingAll] = useState(false);
  const [preview, setPreview] = useState<{ name: string; url: string; type: "image" | "pdf" | "text" } | null>(null);
  const [opened, setOpened] = useState<{ attachment: Attachment; message: Message } | null>(null);

  const visible = attachments;
  if (visible.length === 0) return null;

  const setBusyFor = (attachment: Attachment, on: boolean) => setBusy(current => {
    const next = new Set(current);
    if (on) next.add(attachment.id || "");
    else next.delete(attachment.id || "");
    return next;
  });

  // Shows the spinner on the chip and reports what went wrong, undefined after a failure
  const run = async <T,>(attachment: Attachment, task: () => Promise<T>): Promise<T | undefined> => {
    setBusyFor(attachment, true);
    try {
      return await task();
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
      return undefined;
    } finally {
      setBusyFor(attachment, false);
    }
  };

  const unsupported = () => {
    // t("This attachment cannot be opened here")
    dispatch(pushAlertStack({ message: "This attachment cannot be opened here", severity: "warning" }));
  };

  // Graph v1.0 does not say where a shared file lives, Outlook on the web does
  const openCloudFile = () => {
    if (!webLink) return unsupported();
    window.open(webLink, "_blank", "noopener");
  };

  const handleDownload = async (attachment: Attachment) => {
    const type = odataType(attachment);
    if (type === "#microsoft.graph.itemAttachment") {
      // Attached messages, events and contacts are saved in their raw format
      if (!fetchRaw) return unsupported();
      await run(attachment, async () => {
        const blob = await fetchRaw(attachment);
        const name = (attachment.name || "item").replace(/[\\/:*?"<>|]+/g, "_");
        downloadBlob(blob, name + await itemFileExtension(blob, itemKind(attachment)));
      });
      return;
    }
    if (type === "#microsoft.graph.referenceAttachment") return openCloudFile();
    await run(attachment, async () => {
      const file = await fetchContent(attachment);
      if (file.contentBytes) downloadAttachment(file);
      else unsupported();
    });
  };

  const openItem = async (attachment: Attachment) => {
    let item = (attachment as ItemAttachment).item;
    let kind = itemKind(attachment);
    if (!item && fetchItem) {
      const full = await run(attachment, () => fetchItem(attachment));
      if (!full) return;
      item = full.item;
      kind = itemKind(full);
    }
    if (!item || kind !== "message") return handleDownload(attachment);
    // The reading frame keys its state by message id
    setOpened({ attachment, message: { ...(item as Message), id: item.id || attachment.id } });
  };

  const handleOpen = async (attachment: Attachment) => {
    if (odataType(attachment) === "#microsoft.graph.itemAttachment") return openItem(attachment);
    if (odataType(attachment) === "#microsoft.graph.referenceAttachment") return openCloudFile();
    const type = (attachment.contentType || "").toLowerCase();
    // SVG can carry scripts, download only
    let kind: "image" | "pdf" | "text" | null = null;
    if (type.startsWith("image/") && type !== "image/svg+xml") kind = "image";
    else if (type === "application/pdf") kind = "pdf";
    else if (type.startsWith("text/")) kind = "text";
    if (!kind) return handleDownload(attachment);
    const file = await run(attachment, () => fetchContent(attachment));
    if (!file) return;
    if (!file.contentBytes) return unsupported();
    // Text (including HTML) is shown as plain text so it never runs in the app origin
    const blobType = kind === "text" ? "text/plain;charset=utf-8" : kind === "pdf" ? "application/pdf" : type;
    const url = URL.createObjectURL(new Blob([base64ToBytes(file.contentBytes)], { type: blobType }));
    setPreview({ name: file.name || "", url, type: kind });
  };

  // t("The file is too large")
  // t("None of the events in this file can be imported.")
  // t("This file contains no events.")
  const addToCalendar = async (attachment: Attachment) => {
    if ((attachment.size || 0) > MAX_ICS_SIZE) {
      dispatch(pushAlertStack({ message: "The file is too large", severity: "error" }));
      return;
    }
    await run(attachment, async () => {
      const file = await fetchContent(attachment);
      if (!file.contentBytes) return unsupported();
      const content = parseIcs(new TextDecoder().decode(base64ToBytes(file.contentBytes)));
      if (!content.events.length) {
        dispatch(pushAlertStack({ message: content.skipped ? "None of the events in this file can be imported." : "This file contains no events.", severity: "warning" }));
        return;
      }
      await dispatch(importToDefaultCalendar(content.events));
    });
  };

  const closePreview = () => {
    if (preview) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  // One after the other, browsers refuse a burst of downloads
  const downloadAll = async () => {
    setSavingAll(true);
    try {
      for (const attachment of visible) if (!isCloudFile(attachment)) await handleDownload(attachment);
    } finally {
      setSavingAll(false);
    }
  };

  const openedMessage = opened?.message;

  return (
    <Box sx={{ mt: dense ? 0 : 1.5 }}>
      {!dense && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
          <Typography variant="caption" color="text.secondary">
            {t("{{count}} attachments", { count: visible.length })}
            {" · "}{readableBytesFormat(visible.reduce((sum, a) => sum + (a.size || 0), 0))}
          </Typography>
          {visible.filter(a => !isCloudFile(a)).length > 1 && <Button size="small" onClick={downloadAll} disabled={savingAll} sx={{ py: 0 }}>{t("Download all")}</Button>}
        </Box>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
        {visible.map(attachment => {
          const cloud = isCloudFile(attachment);
          const actionLabel = onRemove ? t("Remove {{name}}", { name: attachment.name }) : cloud ? t("Open {{name}}", { name: attachment.name }) :
            t("Download {{name}}", { name: attachment.name });
          return (
            <Box key={attachment.id} sx={{ display: "inline-flex", alignItems: "center", border: 1, borderColor: "divider", borderRadius: 1.5, overflow: "hidden" }}>
              <ButtonBase
                onClick={() => handleOpen(attachment)}
                aria-label={t("Open {{name}}", { name: attachment.name })}
                sx={{ display: "flex", alignItems: "center", gap: 1, pl: 1, pr: 0.5, py: 0.5, textAlign: "left", "&:hover, &.Mui-focusVisible": { bgcolor: "action.hover" } }}
              >
                {busy.has(attachment.id || "") ? <CircularProgress size={16} /> : attachmentIcon(attachment)}
                <Box sx={{ display: "flex", flexDirection: "column", lineHeight: 1.2 }}>
                  <Typography variant="body2" noWrap sx={{ maxWidth: 200 }}>{attachment.name}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {cloud ? (webLink ? t("Cloud file, opens in Outlook on the web") : t("Cloud file")) : readableBytesFormat(attachment.size || 0)}
                  </Typography>
                </Box>
              </ButtonBase>
              {!onRemove && isCalendarFile(attachment) && (
                <Tooltip title={t("Add to calendar")}>
                  <IconButton size="small" aria-label={t("Add {{name}} to calendar", { name: attachment.name })} onClick={() => addToCalendar(attachment)} disabled={busy.has(attachment.id || "")}>
                    <EventAvailableOutlined fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title={onRemove ? t("Remove") : cloud ? t("Open") : t("Download")}>
                <IconButton size="small" aria-label={actionLabel} onClick={() => onRemove ? onRemove(attachment) : handleDownload(attachment)}>
                  {onRemove ? <DeleteOutline fontSize="small" /> : cloud ? <OpenInNew fontSize="small" /> : <Download fontSize="small" />}
                </IconButton>
              </Tooltip>
            </Box>
          );
        })}
      </Box>
      <Dialog open={Boolean(preview)} onClose={closePreview} maxWidth="lg" fullWidth PaperProps={{ sx: { height: "90vh" } }}>
        <Box sx={{ display: "flex", alignItems: "center", px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
          <Typography variant="subtitle1" noWrap sx={{ flex: 1 }}>{preview?.name}</Typography>
          <IconButton component="a" href={preview?.url} download={preview?.name} aria-label={t("Download")}><Download /></IconButton>
          <IconButton onClick={closePreview} aria-label={t("Close")}><Close /></IconButton>
        </Box>
        <DialogContent sx={{ p: 0, display: "flex", alignItems: "center", justifyContent: "center", bgcolor: "background.default" }}>
          {preview?.type === "image" ?
            <img src={preview.url} alt={preview.name} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} /> :
            preview && <iframe
              title={preview.name}
              src={preview.url}
              // Text runs in an opaque origin; the PDF viewer needs an unsandboxed frame
              sandbox={preview.type === "text" ? "" : undefined}
              style={{ width: "100%", height: "100%", border: "none", background: "#fff" }}
            />}
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(opened)} onClose={() => setOpened(null)} maxWidth="md" fullWidth>
        <Box sx={{ display: "flex", alignItems: "center", px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
          <Typography variant="subtitle1" noWrap sx={{ flex: 1 }}>{openedMessage?.subject || t("(No subject)")}</Typography>
          {fetchRaw && <IconButton onClick={() => opened && handleDownload(opened.attachment)} aria-label={t("Download")}><Download /></IconButton>}
          <IconButton onClick={() => setOpened(null)} aria-label={t("Close")}><Close /></IconButton>
        </Box>
        {openedMessage && (
          <DialogContent>
            <Box sx={{ display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 1.5, rowGap: 0.25, mb: 2 }}>
              {([
                [t("From"), formatRecipient(openedMessage.from || openedMessage.sender || {})],
                [t("To"), (openedMessage.toRecipients || []).map(formatRecipient).join(", ")],
                [t("Cc"), (openedMessage.ccRecipients || []).map(formatRecipient).join(", ")],
                [t("Date"), formatFullDate(openedMessage.receivedDateTime || openedMessage.sentDateTime)],
              ] as const).filter(([, value]) => value).map(([label, value]) => [
                <Typography key={label} variant="body2" color="text.secondary">{label}</Typography>,
                <Typography key={label + "-value"} variant="body2" sx={{ wordBreak: "break-word" }}>{value}</Typography>,
              ])}
            </Box>
            <MessageBody message={openedMessage} inlineAttachments={NO_INLINE} />
          </DialogContent>
        )}
      </Dialog>
    </Box>
  );
};

export default AttachmentList;
