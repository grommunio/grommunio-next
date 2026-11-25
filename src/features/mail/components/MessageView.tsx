// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Box, Button, Chip, CircularProgress, Collapse, IconButton, Link, Skeleton, Tooltip, Typography } from "@mui/material";
import { ArrowBack, Check, ExpandLess, ExpandMore, Flag, Forward, MarkEmailReadOutlined, MoreHoriz, PriorityHigh, Reply, ReplyAll, UnfoldLess } from "@mui/icons-material";
import { MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Attachment, EventMessage, FileAttachment, Message, Recipient } from "microsoft-graph";
import PersonAvatar from "../../../components/common/PersonAvatar";
import MessageBody from "./MessageBody";
import AttachmentList from "./AttachmentList";
import MeetingCard from "./MeetingCard";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadMessageDetails, selectOwnAddress } from "../mailSlice";
import { getAttachment, getAttachments, getItemAttachment, isItemAttachment } from "../../../api/messages";
import { requestUnsubscribe } from "../unsubscribe";
import { pushAlertStack } from "../../alerts/alertsSlice";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import { attachmentCacheKey, cacheAttachments, cachedAttachments, getAttachmentRaw } from "../attachments";
import { formatFullDate, formatRecipient, inlineCandidates, hasMeetingDetails, listedAttachments, parseListUnsubscribe, recipientName, senderAddress, senderName, flagDueDate } from "../utils";
import { categoryColor } from "../categories";
import CategoryDot from "./CategoryDot";

type MessageActionsProps = {
  onReply: () => void;
  onReplyAll: () => void;
  onForward: () => void;
  onMore: (anchor: HTMLElement) => void;
};

type MessageViewProps = MessageActionsProps & {
  message: Message;
  onBack?: () => void;
  onBodyHtml: (html: string) => void;
};

const RecipientLine = ({ label, recipients }: { label: string; recipients?: Recipient[] | null }) => {
  if (!recipients?.length) return null;
  return (
    <Typography variant="body2" color="text.secondary" sx={{ wordBreak: "break-word" }}>
      <Box component="span" sx={{ display: "inline-block", minWidth: 36 }}>{label}</Box>
      {recipients.map((r, i) => (
        <Tooltip key={i} title={r.emailAddress?.address || ""}>
          <Box component="span" sx={{ color: "text.primary" }}>{recipientName(r)}{i < recipients.length - 1 ? ", " : ""}</Box>
        </Tooltip>
      ))}
    </Typography>
  );
};

export const MessageSubject = ({ message, onBack }: { message: Message; onBack?: () => void }) => {
  const { t } = useTranslation();
  const categories = useTypeSelector(state => state.mail.categories);
  const flagged = message.flag?.flagStatus === "flagged";
  const due = flagDueDate(message);
  return <>
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
      {onBack && <IconButton onClick={onBack} aria-label={t("Back")} sx={{ ml: -1 }}><ArrowBack /></IconButton>}
      <Typography variant="h5" sx={{ flex: 1, fontWeight: 600, wordBreak: "break-word", fontSize: { xs: "1.15rem", md: "1.4rem" } }}>
        {message.importance === "high" && <Tooltip title={t("High importance")}><PriorityHigh color="error" sx={{ verticalAlign: "middle", mr: 0.5 }} /></Tooltip>}
        {message.subject || t("(No subject)")}
      </Typography>
      {flagged && <Tooltip title={due ? t("Due {{date}}", { date: due }) : t("Flagged")}><Flag color="error" sx={{ mt: 0.5 }} /></Tooltip>}
      {message.flag?.flagStatus === "complete" && <Tooltip title={t("Completed")}><Check color="success" sx={{ mt: 0.5 }} /></Tooltip>}
    </Box>
    {Boolean(message.categories?.length) && (
      <Box sx={{ display: "flex", gap: 0.5, mt: 1, flexWrap: "wrap" }}>
        {message.categories!.map(cat => (
          <Chip key={cat} size="small" label={cat} icon={<CategoryDot color={categoryColor(cat, categories)} size={10} sx={{ ml: 1 }} />} />
        ))}
      </Box>
    )}
  </>;
};

export const MessageHeader = ({ message, onReply, onReplyAll, onForward, onMore, onHeaderClick }: MessageActionsProps & {
  message: Message;
  onHeaderClick?: () => void;
}) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [showDetails, setShowDetails] = useState(false);
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState(false);
  const unsubscribe = useMemo(
    () => message.isDraft ? null : parseListUnsubscribe(message.internetMessageHeaders),
    [message.isDraft, message.internetMessageHeaders],
  );

  useEffect(() => setShowDetails(false), [message.id]);

  const handleUnsubscribe = async () => {
    if (!unsubscribe) return;
    try {
      const result = await requestUnsubscribe(unsubscribe);
      if (result === "sent") dispatch(pushAlertStack({ message: t("Unsubscribe request sent"), severity: "success" }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  };

  const name = senderName(message);
  const address = senderAddress(message);
  const date = formatFullDate(message.receivedDateTime || message.sentDateTime);
  const stop = (fn: () => void) => (e: MouseEvent) => { e.stopPropagation(); fn(); };

  return <>
    <Box onClick={onHeaderClick} sx={{ display: "flex", alignItems: "flex-start", gap: 1.5, cursor: onHeaderClick ? "pointer" : undefined }}>
      <PersonAvatar name={name} email={address} size={40} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, flexWrap: "wrap" }}>
          <Typography variant="subtitle2" noWrap>{name}</Typography>
          {address && address !== name && <Typography variant="body2" color="text.secondary" noWrap>&lt;{address}&gt;</Typography>}
          {unsubscribe && <Link component="button" variant="body2" onClick={stop(() => setConfirmUnsubscribe(true))}>{t("Unsubscribe")}</Link>}
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Typography variant="body2" color="text.secondary" noWrap sx={{ flex: 1 }}>
            {t("To")}: {(message.toRecipients || []).map(recipientName).join(", ") || t("(No recipients)")}
            {Boolean(message.ccRecipients?.length) && ` · ${t("Cc")}: ${message.ccRecipients!.map(recipientName).join(", ")}`}
          </Typography>
          <IconButton size="small" onClick={stop(() => setShowDetails(!showDetails))} aria-label={t("Show details")} aria-expanded={showDetails}>
            {showDetails ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
          </IconButton>
        </Box>
        <Collapse in={showDetails}>
          <Box sx={{ mt: 1, display: "flex", flexDirection: "column", gap: 0.5, cursor: "auto" }} onClick={e => e.stopPropagation()}>
            <Typography variant="body2" color="text.secondary"><Box component="span" sx={{ display: "inline-block", minWidth: 36 }}>{t("From")}</Box><Box component="span" sx={{ color: "text.primary" }}>{formatRecipient(message.from || message.sender || {})}</Box></Typography>
            <RecipientLine label={t("To")} recipients={message.toRecipients} />
            <RecipientLine label={t("Cc")} recipients={message.ccRecipients} />
            <RecipientLine label={t("Bcc")} recipients={message.bccRecipients} />
            {Boolean(message.replyTo?.length) && <RecipientLine label={t("Reply to")} recipients={message.replyTo} />}
            <Typography variant="body2" color="text.secondary"><Box component="span" sx={{ display: "inline-block", minWidth: 36 }}>{t("Date")}</Box><Box component="span" sx={{ color: "text.primary" }}>{date}</Box></Typography>
            {message.webLink && <Link href={message.webLink} target="_blank" rel="noopener" variant="body2">{t("Open in Outlook on the web")}</Link>}
          </Box>
        </Collapse>
      </Box>
      <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5, flexShrink: 0 }}>
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>{date}</Typography>
        <Box sx={{ display: "flex" }}>
          {onHeaderClick && <Tooltip title={t("Collapse")}><IconButton size="small" onClick={stop(onHeaderClick)} aria-label={t("Collapse")} aria-expanded><UnfoldLess fontSize="small" /></IconButton></Tooltip>}
          <Tooltip title={t("Reply")}><IconButton size="small" onClick={stop(onReply)} aria-label={t("Reply")}><Reply fontSize="small" /></IconButton></Tooltip>
          <Tooltip title={t("Reply all")}><IconButton size="small" onClick={stop(onReplyAll)} aria-label={t("Reply all")}><ReplyAll fontSize="small" /></IconButton></Tooltip>
          <Tooltip title={t("Forward")}><IconButton size="small" onClick={stop(onForward)} aria-label={t("Forward")}><Forward fontSize="small" /></IconButton></Tooltip>
          <Tooltip title={t("More actions")}><IconButton size="small" onClick={(e: MouseEvent<HTMLElement>) => { e.stopPropagation(); onMore(e.currentTarget); }} aria-label={t("More actions")}><MoreHoriz fontSize="small" /></IconButton></Tooltip>
        </Box>
      </Box>
    </Box>
    {unsubscribe && (
      <ConfirmDialog
        open={confirmUnsubscribe}
        title={t("Unsubscribe from {{name}}?", { name })}
        description={unsubscribe.oneClick ? t("The sender is asked to stop sending you these messages.") :
          unsubscribe.mailto ? t("A message asking to unsubscribe is sent to {{address}}.", { address: unsubscribe.mailto.to[0].emailAddress?.address }) :
            t("The unsubscribe page of the sender opens in a new tab.")}
        confirmLabel={t("Unsubscribe")}
        onConfirm={handleUnsubscribe}
        onClose={() => setConfirmUnsubscribe(false)}
      />
    )}
  </>;
};

const NO_ATTACHMENTS: Attachment[] = [];
// Two lines of text, padding and border of a chip in AttachmentList
const ATTACHMENT_CHIP_HEIGHT = 50;

export const MessageContent = ({ message, onBodyHtml, trimQuoted }: { message: Message; onBodyHtml?: (html: string) => void; trimQuoted?: boolean }) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const loaded = useTypeSelector(state => state.mail.loadedDetails[message.id!]);
  const loading = useTypeSelector(state => state.mail.loadingDetails[message.id!]);
  const error = useTypeSelector(state => state.mail.detailsError[message.id!]);
  const cacheKey = attachmentCacheKey(message);
  const [fetched, setFetched] = useState<{ key: string; list: Attachment[]; complete: boolean }>();
  const [attachmentsFailed, setAttachmentsFailed] = useState(false);
  const [attachmentsTry, setAttachmentsTry] = useState(0);
  const body = message.body?.content || "";
  const needsInline = /cid:/i.test(body);
  const current = fetched?.key === cacheKey ? fetched : undefined;
  const cached = cachedAttachments(cacheKey);
  const attachments = cached || current?.list || NO_ATTACHMENTS;
  const inlinePending = needsInline && !cached && !attachmentsFailed;

  useEffect(() => {
    if (!loaded && !error) dispatch(loadMessageDetails(message.id!));
  }, [message.id, loaded]);

  // Metadata first, content only for inline cid: attachments. hasAttachments does not count
  // files sent with an inline disposition, so every message is asked.
  useEffect(() => {
    let cancelled = false;
    setAttachmentsFailed(false);
    if (!loaded || cachedAttachments(cacheKey)) return;
    (async () => {
      let list = await getAttachments(message.id!);
      if (cancelled) return;
      if (list.some(isItemAttachment)) {
        // The list does not say whether an attached item is a message, an event or a contact
        list = await Promise.all(list.map(a => isItemAttachment(a) ? getItemAttachment(message.id!, a.id!).then(item => ({ ...a, item: item.item }), () => a) : a));
        if (cancelled) return;
      }
      if (needsInline) {
        setFetched({ key: cacheKey, list, complete: false });
        const inline = inlineCandidates(list);
        const withContent = await Promise.all(inline.map(a => getAttachment(message.id!, a.id!).catch(() => a)));
        if (cancelled) return;
        const byId = new Map(withContent.map(a => [a.id, a]));
        list = list.map(a => byId.get(a.id) || a);
      }
      cacheAttachments(cacheKey, list);
      setFetched({ key: cacheKey, list, complete: true });
    })().catch(() => { if (!cancelled && (message.hasAttachments || needsInline)) setAttachmentsFailed(true); });
    return () => { cancelled = true; };
  }, [cacheKey, loaded, attachmentsTry]);

  const inlineAttachments = useMemo(() => attachments.filter(a => a.isInline || (a as FileAttachment).contentId), [attachments]);
  const contentLoaded = Boolean(cached || current?.complete || attachmentsFailed);
  const listed = useMemo(() => listedAttachments(attachments, body, contentLoaded), [attachments, body, contentLoaded]);

  const ownAddress = useTypeSelector(selectOwnAddress);
  const receiptRequested = Boolean(message.isReadReceiptRequested) && !message.isDraft &&
    senderAddress(message).toLowerCase() !== ownAddress?.toLowerCase();

  const fetchContent = async (attachment: Attachment) => {
    const file = attachment as FileAttachment;
    if (file.contentBytes) return file;
    return getAttachment(message.id!, attachment.id!);
  };

  const fetchRaw = (attachment: Attachment) => getAttachmentRaw(message.id!, attachment.id!);
  const fetchItem = (attachment: Attachment) => getItemAttachment(message.id!, attachment.id!);
  // hasAttachments is known from the list, hold the place until the names are there
  const attachmentsPending = Boolean(message.hasAttachments) && !cached && !current && !attachmentsFailed;

  return <>
    {receiptRequested && (
      <Typography variant="body2" color="text.secondary" sx={{ display: "flex", alignItems: "center", gap: 0.75, mb: 1.5 }} role="note">
        <MarkEmailReadOutlined fontSize="small" />{t("The sender asked for a read receipt.")}
      </Typography>
    )}
    {hasMeetingDetails(message) && <MeetingCard key={message.id} message={message as EventMessage} />}
    {attachmentsFailed && (
      <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => setAttachmentsTry(n => n + 1)}>{t("Try again")}</Button>}>
        {t("The attachments could not be loaded.")}
      </Alert>
    )}
    {attachmentsPending && (
      <Box sx={{ mt: 1.5, mb: 2 }} aria-hidden>
        <Skeleton variant="text" width={140} sx={{ typography: "caption", mb: 0.5 }} />
        <Skeleton variant="rounded" width={220} height={ATTACHMENT_CHIP_HEIGHT} />
      </Box>
    )}
    {listed.length > 0 && <Box sx={{ mb: 2 }}><AttachmentList attachments={listed} fetchContent={fetchContent} fetchRaw={fetchRaw} fetchItem={fetchItem} webLink={message.webLink} /></Box>}
    {!loaded && loading ? (
      <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}><CircularProgress size={28} /></Box>
    ) : !loaded && error ? (
      <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => dispatch(loadMessageDetails(message.id!))}>{t("Try again")}</Button>}>
        {t("The message could not be loaded.")} {t(error)}
      </Alert>
    ) : (
      <MessageBody message={message} inlineAttachments={inlineAttachments} inlinePending={inlinePending} onHtml={onBodyHtml} trimQuoted={trimQuoted} />
    )}
  </>;
};

const MessageView = ({ message, onReply, onReplyAll, onForward, onMore, onBack, onBodyHtml }: MessageViewProps) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [message.id]);

  return (
    <Box ref={scrollRef} component="section" role="region" sx={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column" }} aria-label={t("Reading pane")}>
      <Box sx={{ px: { xs: 2, md: 3 }, pt: 2 }}>
        <MessageSubject message={message} onBack={onBack} />
        <Box sx={{ mt: 2, pb: 2, borderBottom: 1, borderColor: "divider" }}>
          <MessageHeader message={message} onReply={onReply} onReplyAll={onReplyAll} onForward={onForward} onMore={onMore} />
        </Box>
      </Box>

      <Box sx={{ px: { xs: 2, md: 3 }, py: 2, flex: 1 }}>
        <MessageContent message={message} onBodyHtml={onBodyHtml} />
      </Box>
    </Box>
  );
};

export default MessageView;
