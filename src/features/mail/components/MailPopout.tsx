// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, CircularProgress } from "@mui/material";
import { ErrorOutline } from "@mui/icons-material";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import EmptyState from "../../../components/common/EmptyState";
import Compose from "./Compose";
import DeleteConfirmDialog from "./DeleteConfirmDialog";
import MessageView from "./MessageView";
import MessageActionsMenu from "./MessageActionsMenu";
import useMailActions from "../useMailActions";
import useMarkAsRead from "../useMarkAsRead";
import { loadCategories, loadMessageDetails, startCompose } from "../mailSlice";
import type { PopoutKind } from "../utils";

// A message or a draft in a window of its own, the layout leaves the app frame out
const MailPopout = ({ kind }: { kind: PopoutKind }) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const params = useParams<{ messageId?: string }>();
  const id = params.messageId ? decodeURIComponent(params.messageId) : undefined;
  const message = useTypeSelector(state => kind === "message" && id ? state.mail.messages[id] : undefined);
  const failed = useTypeSelector(state => kind === "message" && id ? Boolean(state.mail.detailsError[id]) : false);
  const compose = useTypeSelector(state => state.mail.compose);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [bodyHtml, setBodyHtml] = useState<string>();
  const [draftRequested, setDraftRequested] = useState(false);
  const ids = message?.id ? [message.id] : [];
  const actions = useMailActions(ids);

  useEffect(() => {
    dispatch(loadCategories());
    if (!id) return;
    if (kind === "message") {
      dispatch(loadMessageDetails(id));
    } else {
      dispatch(startCompose({ mode: "draft", originalId: id })).then(() => setDraftRequested(true));
    }
  }, [id, kind]);

  useMarkAsRead(ids, message?.id);

  const title = compose ? compose.initial.subject : message?.subject;
  useEffect(() => {
    document.title = title || t("(No subject)");
  }, [title, t]);

  // Sent, closed, deleted or moved: nothing is left to show
  const content = kind === "compose" ? Boolean(compose && compose.status !== "creating") : Boolean(message);
  const shown = useRef(false);
  useEffect(() => {
    if (content) shown.current = true;
    else if (shown.current && !compose) window.close();
  }, [content, Boolean(compose)]);

  const handleBodyHtml = useCallback((html: string) => setBodyHtml(html), []);
  const missing = kind === "compose" ? draftRequested && !compose : failed && !message;

  return (
    <Box sx={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", bgcolor: "background.paper" }}>
      {compose ? (
        <Box sx={{ flex: 1, minHeight: 0 }}><Compose /></Box>
      ) : message ? (
        <MessageView
          message={message}
          onReply={actions.reply}
          onReplyAll={actions.replyAll}
          onForward={actions.forward}
          onMore={setMore}
          onBodyHtml={handleBodyHtml}
        />
      ) : missing || !id ? (
        <EmptyState icon={<ErrorOutline />} title={t("This message is no longer available")} description={t("It may have been moved or deleted.")} />
      ) : (
        <Box sx={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}><CircularProgress /></Box>
      )}
      <MessageActionsMenu ids={ids} anchorEl={more} open={Boolean(more)} onClose={() => setMore(null)} bodyHtml={bodyHtml} compact />
      <DeleteConfirmDialog />
    </Box>
  );
};

export default MailPopout;
