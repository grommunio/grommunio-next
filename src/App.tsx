// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { useEffect, useState } from 'react';
import { MsalProvider } from '@azure/msal-react';
import { useTranslation } from 'react-i18next';
import { CssBaseline } from '@mui/material';
import ProvideAppContext, { useAppContext } from './azure/AppContext';
import { getMsalInstance } from './azure/msal';
import AppRoutes from './Routes';
import AppLayout from './components/layout/AppLayout';
import AppLoader from './components/AppLoader';
import AlertStack from './components/AlertStack';
import ErrorBoundary from './components/common/ErrorBoundary';
import { ApiError, isAborted, isNetworkError, setTruncationListener } from './api/graph';
import { pushAlert } from './features/alerts/alertsSlice';
import SessionExpiredDialog from './components/SessionExpiredDialog';
import { useTypeDispatch, useTypeSelector } from './store';
import { loadMailboxSettings, setLanguage } from './features/settings/settingsSlice';
import { setDayjsLocale } from './features/calendar/dates';
import { cachedLanguage, getExplicitLanguage, resolveLanguage } from './features/settings/language';

function AppFrame() {
  const { i18n } = useTranslation();
  const dispatch = useTypeDispatch();
  const { loading, unreachable, retry, cancelRestore } = useAppContext();
  const authenticated = useTypeSelector(state => state.session.authenticated);
  const [, setDayjsLocaleKey] = useState("en");

  useEffect(() => {
    const applyLanguage = async () => {
      // Mailbox language beats the cached one, unless picked at sign-in this session
      let lang = getExplicitLanguage() || cachedLanguage() || i18n.language;
      if (authenticated) {
        const result = await dispatch(loadMailboxSettings());
        const locale = loadMailboxSettings.fulfilled.match(result) ? result.payload.language?.locale : undefined;
        lang = resolveLanguage(getExplicitLanguage(), locale, lang) || lang;
      }
      if (lang) {
        // Load the dayjs locale first or dates render in the old language
        await setDayjsLocale(lang);
        i18n.changeLanguage(lang);
        dispatch(setLanguage(lang));
      }
    };
    applyLanguage();
  }, [authenticated]);

  useEffect(() => {
    document.documentElement.lang = i18n.language;
    document.documentElement.dir = i18n.dir(i18n.language);
    // Dates are formatted during render, so re-render once the locale is in
    setDayjsLocale(i18n.language).then(setDayjsLocaleKey);
  }, [i18n.language]);

  // Don't flash the sign-in page while the session is being restored
  if (loading) {
    return unreachable ? <AppLoader onRetry={retry} onSignIn={cancelRestore} /> : <AppLoader />;
  }

  if (!authenticated) {
    return <AppRoutes />;
  }

  return (
    <AppLayout>
      <AppRoutes />
    </AppLayout>
  );
}

// Failures nobody handled, so they do not just vanish in the console
function useGlobalErrors() {
  const dispatch = useTypeDispatch();

  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      if (isAborted(reason) || reason?.name === "AbortError") return;
      // The offline bar already says so
      if (isNetworkError(reason) && !navigator.onLine) return;
      // t("Something went wrong. Please try again.")
      dispatch(pushAlert({ message: reason instanceof ApiError ? reason.message : "Something went wrong. Please try again.", severity: "error" }));
    };
    window.addEventListener("unhandledrejection", onRejection);
    // t("Not all items could be loaded. Only the first {{count}} are shown.")
    setTruncationListener((_path, limit) => dispatch(pushAlert({
      message: "Not all items could be loaded. Only the first {{count}} are shown.", params: { count: limit }, severity: "warning",
    })));
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      setTruncationListener(undefined);
    };
  }, [dispatch]);
}

function Shell() {
  useGlobalErrors();
  return (
    <ErrorBoundary>
      <AppFrame />
      <AlertStack />
      <SessionExpiredDialog />
    </ErrorBoundary>
  );
}

export default function App() {
  return (
    <MsalProvider instance={getMsalInstance()}>
      <ProvideAppContext>
        <CssBaseline />
        <Shell />
      </ProvideAppContext>
    </MsalProvider>
  );
}
