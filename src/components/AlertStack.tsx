// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Alert, Button, IconButton, Slide, Stack } from "@mui/material";
import { Close } from "@mui/icons-material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertType } from "../types/misc";
import { useTypeDispatch, useTypeSelector } from "../store";
import { alertDuration, hasUndoHandler, pruneUndoHandlers, runUndoHandler, spliceAlertStack } from "../features/alerts/alertsSlice";
import { moveMessages } from "../features/mail/mailSlice";
import { BOTTOM_NAV_HEIGHT, RAIL_WIDTH } from "./layout/AppRail";

// Shorter once the pointer or the focus has left the alert
const LEAVE_DELAY = 3000;

const AlertStack = () => {
  const stack = useTypeSelector(state => state.alerts.stack);
  const authenticated = useTypeSelector(state => state.session.authenticated);

  useEffect(() => pruneUndoHandlers(stack.map(alert => alert.id)), [stack]);

  return <Stack
    className="gn-no-print"
    sx={{
      zIndex: 1400,
      maxWidth: 440,
      position: 'fixed',
      // Clear of the navigation, which is at the bottom on phones
      bottom: { xs: authenticated ? BOTTOM_NAV_HEIGHT + 16 : 16, sm: 16 },
      left: { xs: 16, sm: authenticated ? RAIL_WIDTH + 16 : 16 },
      right: { xs: 16, sm: "auto" },
    }}
    spacing={1}
  >
    {stack.map((alert: AlertType) =>
      <AutohideAlert
        alert={alert}
        key={alert.id}
      />
    )}
  </Stack>;
}

// Default message of pushAlert:
// t("Success")
const AutohideAlert = ({ alert }: { alert: AlertType }) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const held = useRef({ hover: false, focus: false });

  const remove = () => {
    clearTimeout(timer.current);
    setVisible(false);
    setTimeout(() => dispatch(spliceAlertStack(alert.id)), 200);
  }

  const arm = (delay: number) => {
    clearTimeout(timer.current);
    if (held.current.hover || held.current.focus) return;
    timer.current = setTimeout(remove, delay);
  };

  const hold = (key: "hover" | "focus", value: boolean) => {
    held.current[key] = value;
    arm(LEAVE_DELAY);
  };

  useEffect(() => {
    arm(alertDuration(alert));
    return () => clearTimeout(timer.current);
  }, []);

  const custom = hasUndoHandler(alert.id);

  const handleUndo = () => {
    if (custom) {
      runUndoHandler(alert.id);
    } else if (alert.undo?.destinationId && alert.undo.ids.length) {
      dispatch(moveMessages({ ids: alert.undo.ids, destinationId: alert.undo.destinationId, silent: true }));
    }
    remove();
  };

  return <Slide
    direction="right"
    in={visible}
    unmountOnExit
  >
    <Alert
      variant="filled"
      severity={alert.severity}
      role={alert.severity === "error" ? "alert" : "status"}
      onFocus={() => hold("focus", true)}
      onBlur={() => hold("focus", false)}
      onMouseEnter={() => hold("hover", true)}
      onMouseLeave={() => hold("hover", false)}
      action={<>
        {(custom || alert.undo) && <Button color="inherit" size="small" onClick={handleUndo}>{t("Undo")}</Button>}
        <IconButton
          aria-label={t("Close")}
          color="inherit"
          size="small"
          onClick={remove}
        >
          <Close fontSize="inherit" />
        </IconButton>
      </>}
    >
      {t(alert.message || "", alert.params)}
    </Alert>
  </Slide>
}

export default AlertStack;
