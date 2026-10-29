// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Box, Button, CircularProgress, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import GrommunioLogo from "./logos/GrommunioLogo";

type AppLoaderProps = {
  // Set while the server cannot be reached
  onRetry?: () => void;
  onSignIn?: () => void;
};

export default function AppLoader({ onRetry, onSignIn }: AppLoaderProps) {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: "flex", flex: 1, height: "100%", flexDirection: "column", justifyContent: "center", alignItems: "center", gap: 3, p: 2, textAlign: "center" }}>
      <GrommunioLogo height={40} />
      {onRetry ? <>
        <Box role="alert">
          <Typography variant="subtitle1">{t("Could not reach the server")}</Typography>
          <Typography variant="body2" color="text.secondary">{t("Check your connection. Trying again automatically.")}</Typography>
        </Box>
        <Box sx={{ display: "flex", gap: 1 }}>
          <Button variant="contained" onClick={onRetry}>{t("Retry")}</Button>
          {onSignIn && <Button color="inherit" onClick={onSignIn}>{t("Sign in")}</Button>}
        </Box>
      </> : <CircularProgress size={28} />}
    </Box>
  );
}
