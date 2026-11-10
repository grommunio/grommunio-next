// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box } from "@mui/material";
import React from "react";
import AppRail from "./AppRail";
import TopBar from "./TopBar";
import { SearchProvider } from "./SearchContext";
import ErrorBoundary from "../common/ErrorBoundary";
import OfflineBanner from "../OfflineBanner";
import useBackgroundMailSync from "../../features/mail/useBackgroundMailSync";
import AutoRepliesBanner from "../../features/settings/components/AutoRepliesBanner";

const BackgroundSync = () => {
  useBackgroundMailSync();
  return null;
};

const AppLayout = ({ children }: { children: React.ReactNode }) => (
  <SearchProvider>
    <BackgroundSync />
    <Box sx={{ display: "flex", flexDirection: "column", flex: 1, width: "100%", minWidth: 0, height: "100%", overflow: "hidden", bgcolor: "background.default" }}>
      <Box className="gn-no-print">
        {/* A broken menu or dialog must not take the open module with it */}
        <ErrorBoundary compact><TopBar /></ErrorBoundary>
        <OfflineBanner />
      </Box>
      <Box sx={{ display: "flex", flexDirection: { xs: "column-reverse", sm: "row" }, flex: 1, minHeight: 0 }}>
        <Box className="gn-no-print" sx={{ display: "flex", flexShrink: 0 }}><AppRail /></Box>
        <Box component="main" sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <ErrorBoundary compact><AutoRepliesBanner /></ErrorBoundary>
          {children}
        </Box>
      </Box>
    </Box>
  </SearchProvider>
);

export default AppLayout;
