// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, CircularProgress, Dialog, IconButton, Tooltip, Typography } from "@mui/material";
import { Close, Pause, TextDecrease, TextIncrease, VolumeUp } from "@mui/icons-material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadMessageDetails } from "../mailSlice";
import { senderName } from "../utils";
import { readingParagraphs } from "../utils-compose";

type ImmersiveReaderProps = {
  open: boolean;
  onClose: () => void;
  messageId?: string;
};

const FONT_SIZES = [18, 22, 28, 36];
const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

// The text of a message alone, large, and read out where the browser can
const ImmersiveReader = ({ open, onClose, messageId }: ImmersiveReaderProps) => {
  const { t, i18n } = useTranslation();
  const dispatch = useTypeDispatch();
  const message = useTypeSelector(state => messageId ? state.mail.messages[messageId] : undefined);
  const loaded = useTypeSelector(state => Boolean(messageId && state.mail.loadedDetails[messageId]));
  const failed = useTypeSelector(state => messageId ? state.mail.detailsError[messageId] : undefined);
  const [size, setSize] = useState(1);
  // Paragraph being read, null while silent
  const [speaking, setSpeaking] = useState<number | null>(null);
  const paragraphRefs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    if (open && messageId && !loaded && !failed) dispatch(loadMessageDetails(messageId));
  }, [open, messageId, loaded]);

  const paragraphs = useMemo(
    () => open && loaded ? readingParagraphs(message?.body?.content || "", message?.body?.contentType) : [],
    [open, loaded, message?.body?.content]);

  useEffect(() => {
    if (speaking === null || !canSpeak()) return;
    if (speaking >= paragraphs.length) {
      setSpeaking(null);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(paragraphs[speaking]);
    utterance.lang = i18n.language;
    let current = true;
    utterance.onend = () => { if (current) setSpeaking(speaking + 1); };
    utterance.onerror = () => { if (current) setSpeaking(null); };
    window.speechSynthesis.speak(utterance);
    paragraphRefs.current[speaking]?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    return () => {
      current = false;
      window.speechSynthesis.cancel();
    };
  }, [speaking, paragraphs]);

  useEffect(() => {
    if (!open) setSpeaking(null);
  }, [open, messageId]);

  return (
    <Dialog fullScreen open={open} onClose={onClose} aria-label={t("Immersive reader")}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
        <Typography variant="subtitle1" noWrap sx={{ flex: 1 }}>{t("Immersive reader")}</Typography>
        {canSpeak() && (
          <Tooltip title={speaking === null ? t("Read aloud") : t("Stop reading")}>
            <span>
              <IconButton
                onClick={() => setSpeaking(speaking === null ? 0 : null)}
                disabled={paragraphs.length === 0}
                aria-label={speaking === null ? t("Read aloud") : t("Stop reading")}
              >
                {speaking === null ? <VolumeUp /> : <Pause />}
              </IconButton>
            </span>
          </Tooltip>
        )}
        <Tooltip title={t("Smaller text")}>
          <span><IconButton onClick={() => setSize(size - 1)} disabled={size === 0} aria-label={t("Smaller text")}><TextDecrease /></IconButton></span>
        </Tooltip>
        <Tooltip title={t("Larger text")}>
          <span>
            <IconButton onClick={() => setSize(size + 1)} disabled={size === FONT_SIZES.length - 1} aria-label={t("Larger text")}><TextIncrease /></IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t("Close")}><IconButton onClick={onClose} aria-label={t("Close")}><Close /></IconButton></Tooltip>
      </Box>
      <Box sx={{ flex: 1, overflowY: "auto", px: 3, py: 4 }}>
        <Box sx={{ maxWidth: 760, mx: "auto", fontSize: FONT_SIZES[size], lineHeight: 1.7 }}>
          <Typography component="h1" sx={{ fontSize: "1.3em", fontWeight: 600, lineHeight: 1.3 }}>{message?.subject || t("(No subject)")}</Typography>
          {message && <Typography color="text.secondary" sx={{ fontSize: "0.7em", mt: 1, mb: 3 }}>{senderName(message)}</Typography>}
          {!loaded && !failed && <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}><CircularProgress size={28} /></Box>}
          {failed && !loaded && <Typography color="error" sx={{ fontSize: "0.7em" }}>{t("The message could not be loaded.")}</Typography>}
          {loaded && paragraphs.length === 0 && <Typography color="text.secondary" sx={{ fontSize: "0.7em" }}>{t("This message has no text.")}</Typography>}
          {paragraphs.map((paragraph, i) => (
            <Box
              key={i}
              component="p"
              ref={(el: HTMLElement | null) => { paragraphRefs.current[i] = el; }}
              sx={{ my: "0.8em", wordBreak: "break-word", borderRadius: 1, bgcolor: speaking === i ? "action.selected" : undefined }}
            >
              {paragraph}
            </Box>
          ))}
        </Box>
      </Box>
    </Dialog>
  );
};

export default ImmersiveReader;
