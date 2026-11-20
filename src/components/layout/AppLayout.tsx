// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box } from "@mui/material";
import React, { useEffect } from "react";
import { useLocation } from "react-router-dom";
import AppRail from "./AppRail";
import TopBar from "./TopBar";
import { SearchProvider } from "./SearchContext";
import ErrorBoundary from "../common/ErrorBoundary";
import OfflineBanner from "../OfflineBanner";
import useBackgroundMailSync from "../../features/mail/useBackgroundMailSync";
import useCalendarRoaming from "../../features/calendar/useCalendarRoaming";
import { popoutKind } from "../../features/mail/utils";
import AutoRepliesBanner from "../../features/settings/components/AutoRepliesBanner";
import TaskReminders from "../../features/tasks/components/TaskReminders";
import { useTypeSelector } from "../../store";

const BackgroundSync = () => {
  useBackgroundMailSync();
  return null;
};

const CalendarRoaming = () => {
  useCalendarRoaming();
  return null;
};

// Compose warns itself while it is on screen, this covers a draft still being saved or uploaded from another module
const UnloadWarning = () => {
  const pending = useTypeSelector(state => state.mail.compose?.status === "saving" || Boolean(state.mail.compose?.uploads.some(upload => !upload.error)));

  useEffect(() => {
    if (!pending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  return null;
};

const AppLayout = ({ children }: { children: React.ReactNode }) => {
  // A window for one message or draft: no chrome to tab into, no shortcuts, no reminders
  const popout = Boolean(popoutKind(useLocation().search));

  return (
    <SearchProvider>
      <BackgroundSync />
      <UnloadWarning />
      {popout ? children : (
        <Box sx={{ display: "flex", flexDirection: "column", flex: 1, width: "100%", minWidth: 0, height: "100%", overflow: "hidden", bgcolor: "background.default" }}>
          <CalendarRoaming />
          <Box className="gn-no-print">
            {/* A broken menu or dialog must not take the open module with it */}
            <ErrorBoundary compact><TopBar /></ErrorBoundary>
            <OfflineBanner />
            <ErrorBoundary compact><TaskReminders /></ErrorBoundary>
          </Box>
          <Box sx={{ display: "flex", flexDirection: { xs: "column-reverse", sm: "row" }, flex: 1, minHeight: 0 }}>
            <Box className="gn-no-print" sx={{ display: "flex", flexShrink: 0 }}><AppRail /></Box>
            <Box component="main" sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
              <ErrorBoundary compact><AutoRepliesBanner /></ErrorBoundary>
              {children}
            </Box>
          </Box>
        </Box>
      )}
    </SearchProvider>
  );
};

export default AppLayout;
