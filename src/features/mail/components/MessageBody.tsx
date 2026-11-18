// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, IconButton, Link, Tooltip, Typography } from "@mui/material";
import { ImageNotSupportedOutlined, MoreHoriz } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Attachment, Message } from "microsoft-graph";
import { inMailAnchor, parseMailto, prepareMailHtml, textToHtml, uniqueBodyContent } from "../utils";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { startCompose } from "../mailSlice";

type MessageBodyProps = {
  message: Message;
  inlineAttachments: Attachment[];
  // Inline images are still being fetched
  inlinePending?: boolean;
  onHtml?: (html: string) => void;
  // Hide the quoted history of a reply until asked for
  trimQuoted?: boolean;
};

// Sandboxed without allow-scripts, the iframe grows with its content
const MessageBody = ({ message, inlineAttachments, inlinePending, onHtml, trimQuoted }: MessageBodyProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);
  // Overrides are tied to a message id, so the next one starts out blocked
  const [originalFor, setOriginalFor] = useState<string>();
  const [imagesFor, setImagesFor] = useState<string>();
  const showOriginal = originalFor === message.id;
  const showImages = imagesFor === message.id;
  const [quotedFor, setQuotedFor] = useState<string>();
  const showQuoted = quotedFor === message.id;
  const unique = useMemo(() => trimQuoted ? uniqueBodyContent(message) : null, [trimQuoted, message.id, message.body?.content, message.uniqueBody?.content]);
  const trimmed = unique !== null && !showQuoted;
  const content = (trimmed ? unique : message.body?.content) || "";
  const blockImages = useTypeSelector(state => state.mail.prefs.blockRemoteImages) && !showImages;
  const dark = theme.palette.mode === "dark";

  const prepared = useMemo(() => prepareMailHtml(content, {
    contentType: message.body?.contentType,
    dark,
    keepColors: showOriginal,
    inlineAttachments,
    inlinePending,
    blockRemote: blockImages,
  }), [message.id, content, dark, showOriginal, inlineAttachments, inlinePending, blockImages]);

  // Printing always uses the whole mail in the light version, dark text would vanish on paper
  const printable = useMemo(() => dark || trimmed ? prepareMailHtml(message.body?.content || "", {
    contentType: message.body?.contentType,
    inlineAttachments,
    blockRemote: blockImages,
  }).html : prepared.html, [dark, trimmed, prepared.html, blockImages]);

  useEffect(() => {
    onHtml?.(printable);
  }, [printable]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let observer: ResizeObserver | undefined;
    let keyDocument: Document | undefined;
    let linkDocument: Document | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    // Measured with the frame collapsed: content sized in viewport units would follow every
    // height it is given, and the height has to be able to shrink.
    const measure = () => {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      // Collapsing shortens the page for a moment, which would pull the panes around it up
      const scrolled: [Element, number][] = [];
      for (let el = frame.parentElement; el; el = el.parentElement) {
        if (el.scrollTop > 0) scrolled.push([el, el.scrollTop]);
      }
      const previous = frame.style.height;
      frame.style.height = "0px";
      const h = doc.documentElement.scrollHeight;
      frame.style.height = previous;
      scrolled.forEach(([el, top]) => { el.scrollTop = top; });
      if (h > 0) setHeight(h + 8);
    };
    // Keys pressed inside the frame never reach the window, hand them to the app's shortcuts
    const onKey = (e: KeyboardEvent) => {
      // Copy, select all and browser shortcuts belong to the frame
      if (e.ctrlKey || e.metaKey || e.key === "Tab") return;
      if ((e.key === "Enter" || e.key === " ") && (e.target as Element | null)?.closest?.("a[href], summary")) return;
      const forwarded = new KeyboardEvent("keydown", { key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
      if (!frame.dispatchEvent(forwarded)) e.preventDefault();
    };
    // Links the app handles itself: jumps inside the mail and new messages
    const onClick = (e: globalThis.MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const href = (e.target as Element | null)?.closest?.("a[href]")?.getAttribute("href");
      const anchor = inMailAnchor(href);
      if (anchor !== null) {
        e.preventDefault();
        const doc = frame.contentDocument;
        // The frame is as high as the mail, so this scrolls the pane around it
        (anchor && (doc?.getElementById(anchor) || doc?.getElementsByName(anchor)[0]) || frame).scrollIntoView();
        return;
      }
      const mailto = parseMailto(href);
      if (!mailto) return;
      e.preventDefault();
      dispatch(startCompose({ mode: "new", to: mailto.to, cc: mailto.cc, bcc: mailto.bcc, subject: mailto.subject, body: textToHtml(mailto.body) }));
    };
    const onLoad = () => {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      keyDocument?.removeEventListener("keydown", onKey);
      keyDocument = doc;
      doc.addEventListener("keydown", onKey);
      linkDocument?.removeEventListener("click", onClick);
      linkDocument = doc;
      doc.addEventListener("click", onClick);
      measure();
      if (doc.body && "ResizeObserver" in window) {
        observer = new ResizeObserver(measure);
        observer.observe(doc.body);
      }
      // Images load later, keep re-measuring for a bit
      [100, 400, 1000, 2500].forEach(ms => timers.push(setTimeout(measure, ms)));
    };
    frame.addEventListener("load", onLoad);
    return () => {
      frame.removeEventListener("load", onLoad);
      keyDocument?.removeEventListener("keydown", onKey);
      linkDocument?.removeEventListener("click", onClick);
      observer?.disconnect();
      timers.forEach(clearTimeout);
    };
  }, [prepared.html]);

  return (
    <Box>
      {dark && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
          {showOriginal ? t("Showing the original colors.") : t("Colors were adjusted for dark mode.")}{" "}
          <Link component="button" variant="caption" onClick={() => setOriginalFor(showOriginal ? undefined : message.id!)}>
            {showOriginal ? t("Adjust for dark mode") : t("Show original")}
          </Link>
        </Typography>
      )}
      {prepared.blockedRemote > 0 && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1, px: 1.5, py: 0.5, borderRadius: 1, bgcolor: "action.hover" }}>
          <ImageNotSupportedOutlined fontSize="small" color="action" />
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
            {t("Images from the internet were blocked to protect your privacy.")}
          </Typography>
          <Button size="small" onClick={() => setImagesFor(message.id!)}>{t("Show images")}</Button>
        </Box>
      )}
      {prepared.missingInline > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
          {t("Some embedded images could not be displayed.")}
        </Typography>
      )}
      <iframe
        ref={frameRef}
        title={message.subject || t("Message")}
        srcDoc={prepared.html}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        style={{ width: "100%", height, border: "none", display: "block", colorScheme: dark && !showOriginal ? "dark" : "light", background: "transparent" }}
      />
      {unique !== null && (
        <Tooltip title={showQuoted ? t("Hide quoted text") : t("Show quoted text")}>
          <IconButton
            size="small"
            onClick={() => setQuotedFor(showQuoted ? undefined : message.id!)}
            aria-label={showQuoted ? t("Hide quoted text") : t("Show quoted text")}
            aria-expanded={showQuoted}
            sx={{ mt: 0.5, py: 0, borderRadius: 1, bgcolor: "action.hover" }}
          >
            <MoreHoriz fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );
};

export default MessageBody;
