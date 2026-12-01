// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Alert, Box, Button, CircularProgress, IconButton, Menu, MenuItem, Paper, Stack, Tooltip, Typography } from "@mui/material";
import { Login as LoginIcon, Microsoft as MicrosoftIcon, Translate } from "@mui/icons-material";
import { MouseEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import GrommunioLogo from "../components/logos/GrommunioLogo";
import { getLangs } from "../utils";
import { useAppContext } from "../azure/AppContext";
import { useTypeDispatch, useTypeSelector } from "../store";
import { setLanguage } from "../features/settings/settingsSlice";
import { setExplicitLanguage } from "../features/settings/language";
import { useThemeSettings } from "../components/ThemeContext";
import getConfig from "../config";
import type { AppConfig, BackendKind } from "../config";
import { isSignInCancelled } from "../auth/types";

// An enabled backend whose client registration was never filled in
export function isMisconfigured(config: AppConfig, kind: BackendKind): boolean {
  if (kind === "grommunio") return !config.grommunio?.clientId;
  return !config.appId || config.appId === "YOUR_APP_ID";
}

// The redirect sign-in of a provider that reports its failure after the page is back
type SignInErrorSource = {
  takeSignInError?: () => Error | undefined;
  // Holds an account the server refused. The identity provider would sign it
  // in again, only a sign-out there lets somebody else in.
  released?: boolean;
};

const Login = () => {
  const { t, i18n } = useTranslation();
  const app = useAppContext();
  const dispatch = useTypeDispatch();
  const language = useTypeSelector(state => state.settings.language);
  const { mode } = useThemeSettings();
  const [langsAnchor, setLangsAnchor] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState<BackendKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const config = getConfig();
  const backends = config.backends;
  const choice = backends.length > 1;

  useEffect(() => {
    const failure = (app.authProvider as SignInErrorSource | undefined)?.takeSignInError?.();
    if (failure && !isSignInCancelled(failure)) setError(failure.message);
  }, [app.authProvider]);

  const handleLogin = (kind: BackendKind) => async () => {
    setError(null);
    setBusy(kind);
    try {
      await app.signIn({ kind });
    } catch (err: any) {
      // Closing the sign-in window is not worth an error message
      if (!isSignInCancelled(err)) setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  };

  const held = Boolean((app.authProvider as SignInErrorSource | undefined)?.released);

  const handleSignOut = async () => {
    setError(null);
    try {
      await app.signOut();
    } catch (err: any) {
      setError(err?.message || String(err));
    }
  };

  const handleLangChange = (lang: string) => () => {
    i18n.changeLanguage(lang);
    dispatch(setLanguage(lang));
    setExplicitLanguage(lang);
    setLangsAnchor(null);
  };

  const warning = (kind: BackendKind) => {
    if (kind === "grommunio") return t("The grommunio sign-in is not configured yet: set grommunio.clientId in config.json.");
    return choice
      ? t("The Microsoft sign-in is not configured yet: set appId in config.json.")
      : t("The application is not configured yet: set appId in config.json.");
  };

  const label = (kind: BackendKind) => {
    if (!choice) return t("Sign in");
    return kind === "grommunio" ? t("Sign in with grommunio") : t("Sign in with Microsoft");
  };

  const icon = (kind: BackendKind) => {
    if (busy === kind) return <CircularProgress size={18} color="inherit" />;
    return choice && kind === "microsoft" ? <MicrosoftIcon /> : <LoginIcon />;
  };

  return (
    <Box
      sx={{
        flex: 1, display: "flex", alignItems: "center", justifyContent: "center", p: 2, position: "relative",
        background: mode === "dark"
          ? "radial-gradient(circle at 20% 20%, rgba(79,120,199,0.18), transparent 50%), radial-gradient(circle at 80% 80%, rgba(29,75,153,0.25), transparent 50%), #101214"
          : "radial-gradient(circle at 20% 20%, rgba(29,75,153,0.12), transparent 50%), radial-gradient(circle at 80% 80%, rgba(79,120,199,0.16), transparent 50%), #f3f5f8",
      }}
    >
      <Tooltip title={t("Language")}>
        <IconButton onClick={(e: MouseEvent<HTMLElement>) => setLangsAnchor(e.currentTarget)} sx={{ position: "absolute", top: 12, right: 12 }} aria-label={t("Language")}>
          <Translate />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={langsAnchor} open={Boolean(langsAnchor)} onClose={() => setLangsAnchor(null)}>
        {getLangs().map(({ key, value }) => (
          <MenuItem key={key} selected={language === key} onClick={handleLangChange(key)}>{value}</MenuItem>
        ))}
      </Menu>
      <Paper variant="outlined" sx={{ width: "100%", maxWidth: 420, p: { xs: 3, sm: 5 }, borderRadius: 3, textAlign: "center" }}>
        <Box sx={{ display: "flex", justifyContent: "center", mb: 3 }}>
          <GrommunioLogo height={44} />
        </Box>
        <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>{t("Welcome")}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 4 }}>
          {t("Sign in with your account to access mail, calendar, contacts and tasks.")}
        </Typography>
        {backends.filter(kind => isMisconfigured(config, kind)).map(kind => (
          <Alert key={kind} severity="warning" sx={{ mb: 2, textAlign: "left" }}>
            {warning(kind)}
          </Alert>
        ))}
        {(error || app.error) && (
          <Alert severity="error" sx={{ mb: 2, textAlign: "left" }} onClose={() => { setError(null); app.clearError(); }}>
            {error || app.error?.message}
          </Alert>
        )}
        <Stack spacing={1.5}>
          {backends.map((kind, index) => (
            <Button
              key={kind}
              fullWidth
              size="large"
              variant={index === 0 ? "contained" : "outlined"}
              startIcon={icon(kind)}
              onClick={handleLogin(kind)}
              disabled={busy !== null || isMisconfigured(config, kind)}
              sx={{ py: 1.25 }}
            >
              {label(kind)}
            </Button>
          ))}
        </Stack>
        {held && (
          <Button size="small" color="inherit" onClick={handleSignOut} disabled={busy !== null} sx={{ mt: 1.5 }}>
            {t("Sign out and use another account")}
          </Button>
        )}
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 3 }}>
          {t("You will be redirected to your identity provider.")}
        </Typography>
      </Paper>
    </Box>
  );
};

export default Login;
