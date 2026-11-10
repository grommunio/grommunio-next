// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Typography } from "@mui/material";
import { ImageNotSupportedOutlined } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ItemBody } from "microsoft-graph";
import { prepareMailHtml } from "../../mail/utils";
import { useTypeSelector } from "../../../store";

type EventBodyProps = {
  body?: ItemBody | null;
};

// The description of somebody else's meeting: read-only and sandboxed like a mail, remote content blocked
const EventBody = ({ body }: EventBodyProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [showImages, setShowImages] = useState(false);
  const blockImages = useTypeSelector(state => state.mail.prefs.blockRemoteImages) && !showImages;
  const dark = theme.palette.mode === "dark";

  const prepared = useMemo(() => prepareMailHtml(body?.content || "", {
    contentType: body?.contentType,
    dark,
    blockRemote: blockImages,
  }), [body?.content, body?.contentType, dark, blockImages]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const measure = () => {
      const h = frame.contentDocument?.body?.scrollHeight || 0;
      if (h > 0) setHeight(h + 24);
    };
    const onLoad = () => {
      measure();
      // Images load later, keep re-measuring for a bit
      [100, 400, 1000, 2500].forEach(ms => timers.push(setTimeout(measure, ms)));
    };
    frame.addEventListener("load", onLoad);
    return () => {
      frame.removeEventListener("load", onLoad);
      timers.forEach(clearTimeout);
    };
  }, [prepared.html]);

  if (!body?.content?.trim()) return <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t("No description")}</Typography>;

  return (
    <Box>
      {prepared.blockedRemote > 0 && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1, px: 1.5, py: 0.5, borderRadius: 1, bgcolor: "action.hover" }}>
          <ImageNotSupportedOutlined fontSize="small" color="action" />
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
            {t("Images from the internet were blocked to protect your privacy.")}
          </Typography>
          <Button size="small" onClick={() => setShowImages(true)}>{t("Show images")}</Button>
        </Box>
      )}
      <iframe
        ref={frameRef}
        title={t("Description")}
        srcDoc={prepared.html}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        style={{ width: "100%", height, border: "none", display: "block", colorScheme: dark ? "dark" : "light", background: "transparent" }}
      />
    </Box>
  );
};

export default EventBody;
