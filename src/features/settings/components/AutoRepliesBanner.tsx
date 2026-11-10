// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Alert, Button } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { saveAutomaticReplies } from "../settingsSlice";
import { autoRepliesActive, autoRepliesOff } from "../autoReplies";
import { useSettingsDialog } from "../useSettingsDialog";

// Shown above the mail module, so an out of office message isn't left on unnoticed
const AutoRepliesBanner = () => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const location = useLocation();
  const setting = useTypeSelector(state => state.settings.mailboxSettings.automaticRepliesSetting);
  const { open } = useSettingsDialog();
  const [busy, setBusy] = useState(false);
  // A schedule starts and ends without anything else changing
  const [now, setNow] = useState(() => new Date());
  const scheduled = setting?.status === "scheduled";

  useEffect(() => {
    if (!scheduled) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, [scheduled]);

  if (!setting || !location.pathname.startsWith("/mail") || !autoRepliesActive(setting, now)) return null;

  const turnOff = async () => {
    setBusy(true);
    await dispatch(saveAutomaticReplies(autoRepliesOff(setting)));
    setBusy(false);
  };

  return (
    <Alert severity="info" className="gn-no-print" sx={{ borderRadius: 0, py: 0, alignItems: "center", flexShrink: 0 }}
      action={<>
        <Button color="inherit" size="small" onClick={turnOff} disabled={busy}>{t("Turn off")}</Button>
        <Button color="inherit" size="small" onClick={() => open("mail-autoreplies")}>{t("Edit")}</Button>
      </>}>
      {t("Automatic replies are on")}
    </Alert>
  );
};

export default AutoRepliesBanner;
