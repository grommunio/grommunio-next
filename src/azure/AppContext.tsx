// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import React, { useContext, createContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useDispatch } from 'react-redux';
import store from '../store';
import i18n from '../i18n';
import { getUser } from '../api/user';
import { initGraphClient, resetGraphClient } from '../api/utils';
import { setDayjsLocale } from '../features/calendar/dates';
import { accountStorageId, claimUserStorage, clearUserStorage, takeUserPrefs } from '../features/session/storage';
import { updatePrefs } from '../features/mail/mailSlice';
import { updateCalendarPrefs } from '../features/calendar/calendarSlice';
import { forgetLocations } from '../components/layout/lastLocation';
import { clearExplicitLanguage, getExplicitLanguage, resolveLanguage } from '../features/settings/language';
import { setLanguage } from '../features/settings/settingsSlice';
import { setMe, setSessionExpired } from '../features/session/sessionSlice';
import getConfig from '../config';
import { currentSession, rememberBackend, setCurrentSession } from '../auth/session';
import { markSessionEnded } from '../auth/restored';
import { SIGN_IN_REQUIRED } from '../auth/types';
import type { AuthAccount, AuthEvents, BackendKind, SessionProvider, SignInOptions } from '../auth/types';
import { GrommunioSession } from '../auth/grommunioProvider';
import { MicrosoftSession } from './authProvider';

export interface AppUser {
  displayName?: string,
  email?: string,
  avatar?: string,
  timeZone?: string,
  timeFormat?: string
}

export interface AppError {
  message: string,
  debug?: string
}

export type AppContext = {
  user?: AppUser;
  error?: AppError;
  loading: boolean;
  // The session could not be restored because the server was not reachable
  unreachable: boolean;
  retry: () => void;
  // Give up restoring and show the sign-in page
  cancelRestore: () => void;
  // The backend the app works with, undefined until one has been chosen
  backend?: BackendKind;
  // Without a backend the current one is used, or the first one configured
  signIn: (opts?: SignInOptions) => Promise<void>;
  signInAgain: () => Promise<void>;
  signOut: () => Promise<void>;
  // Accounts signed in to in this browser, without the current one
  otherAccounts: AuthAccount[];
  // Without an id the sign-in service asks which account to use
  switchAccount: (accountId?: string) => Promise<void>;
  displayError: (message: string, debug?: string) => void;
  clearError: () => void;
  authProvider?: SessionProvider;
}

const appContext = createContext<AppContext>({
  user: undefined,
  error: undefined,
  loading: true,
  unreachable: false,
  retry: () => undefined,
  cancelRestore: () => undefined,
  backend: undefined,
  signIn: async () => undefined,
  signInAgain: async () => undefined,
  signOut: async () => undefined,
  otherAccounts: [],
  switchAccount: async () => undefined,
  displayError: () => undefined,
  clearError: () => undefined,
  authProvider: undefined,
});

export function useAppContext(): AppContext {
  return useContext(appContext);
}

interface ProvideAppContextProps {
  children: React.ReactNode;
}

export default function ProvideAppContext({ children }: ProvideAppContextProps) {
  const auth = useProvideAppContext();
  return (
    <appContext.Provider value={auth}>
      {children}
    </appContext.Provider>
  );
}

// Only these mean the cached session is of no use, anything else is worth a retry.
// Microsoft answers 403 to a token it no longer accepts, a grommunio server only
// to a request the account has no right to.
export function needsSignIn(err: { status?: number; code?: string }, backend: BackendKind = "microsoft"): boolean {
  return err.status === 401 || (err.status === 403 && backend === "microsoft") || err.code === SIGN_IN_REQUIRED;
}

// The identity provider signed the account in and the server turns its token
// down: no mailbox, or the server does not trust the sign-in service. Signing
// in again brings the same answer, so the sign-in page has to say why.
export function refusedAccount(err: { status?: number }, backend: BackendKind): boolean {
  return backend === "grommunio" && err.status === 401;
}

// t("The server did not accept this account. It may have no mailbox there. Sign in with another account or ask your administrator.")
const ACCOUNT_REFUSED = "The server did not accept this account. It may have no mailbox there. Sign in with another account or ask your administrator.";

const sessions = new Map<BackendKind, SessionProvider>();

function createSession(kind: BackendKind): SessionProvider {
  const config = getConfig();
  // A backend the app does not work with has nobody to ask and no page to leave
  const events: AuthEvents = {
    // While signed in a dialog asks for it, requests wait for the answer
    onInteractionRequired: () => {
      if (currentSession() !== session || !store.getState().session.authenticated) return false;
      store.dispatch(setSessionExpired(true));
      return true;
    },
    onAccountGone: () => {
      if (currentSession() !== session) return;
      markSessionEnded();
      window.location.assign(import.meta.env.BASE_URL);
    },
  };
  const session: SessionProvider = kind === "grommunio" ? new GrommunioSession(config, events) : new MicrosoftSession(config, events);
  return session;
}

// One per backend and page
export function sessionOf(kind: BackendKind): SessionProvider {
  let session = sessions.get(kind);
  if (!session) {
    session = createSession(kind);
    sessions.set(kind, session);
  }
  return session;
}

// Makes the backend the one the app works with. The Graph client of another
// backend does not survive it: its token must not reach this server.
export async function startSession(kind: BackendKind): Promise<SessionProvider> {
  const session = sessionOf(kind);
  await session.init();
  if (currentSession() !== session) {
    resetGraphClient();
    setCurrentSession(session);
  }
  return session;
}

const RETRY_DELAYS = [2000, 5000, 10000, 30000];

function useProvideAppContext(): AppContext {
  const dispatch = useDispatch();
  const [provider, setProvider] = useState<SessionProvider | undefined>(currentSession);
  const [user, setUser] = useState<AppUser | undefined>(undefined);
  const [error, setError] = useState<AppError | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(() => Boolean(currentSession()?.hasSession()));
  const [unreachable, setUnreachable] = useState(false);
  // Counts the account changes the session reports
  const [changes, setChanges] = useState(0);
  const attempts = useRef(0);
  const loaded = useRef(false);
  const restoring = useRef(false);
  const config = getConfig();

  const displayError = useCallback((message: string, debug?: string) => {
    setError({ message, debug });
  }, []);

  const clearError = useCallback(() => setError(undefined), []);

  const loadUser = useCallback(async (session: SessionProvider) => {
    const owner = accountStorageId(session.kind, session.accountId);
    if (claimUserStorage(owner, session.kind === "microsoft")) {
      // The store was filled from what another account left behind, start over without it
      forgetLocations();
      window.location.reload();
      return new Promise<void>(() => undefined);
    }
    initGraphClient(session);
    const graphUser = await getUser(session);
    // Signing out cleared the settings of this account, bring them back
    const kept = takeUserPrefs(owner);
    if (kept.mail) dispatch(updatePrefs(kept.mail));
    if (kept.calendar) dispatch(updateCalendarPrefs(kept.calendar));
    // Before the shell renders, so it does not switch language afterwards
    const lang = resolveLanguage(getExplicitLanguage(), graphUser.mailboxSettings?.language?.locale, null);
    if (lang && lang !== i18n.language) {
      await setDayjsLocale(lang);
      await i18n.changeLanguage(lang);
      dispatch(setLanguage(lang));
    }
    loaded.current = true;
    setUser({
      displayName: graphUser.displayName || '',
      email: graphUser.mail || graphUser.userPrincipalName || '',
      timeFormat: graphUser.mailboxSettings?.timeFormat || 'h:mm a',
      timeZone: graphUser.mailboxSettings?.timeZone || 'UTC'
    });
    dispatch(setMe(graphUser));
  }, [dispatch]);

  const restore = useCallback(() => {
    if (!provider || restoring.current) return;
    restoring.current = true;
    setUnreachable(false);
    loadUser(provider)
      .then(() => {
        attempts.current = 0;
        setLoading(false);
      })
      .catch((err: any) => {
        if (needsSignIn(err, provider.kind)) {
          const refused = refusedAccount(err, provider.kind);
          provider.release?.(refused);
          if (refused) setError({ message: i18n.t(ACCOUNT_REFUSED) });
          setLoading(false);
        } else {
          setUnreachable(true);
        }
      })
      .finally(() => { restoring.current = false; });
  }, [loadUser, provider]);

  const retry = useCallback(() => {
    attempts.current = 0;
    restore();
  }, [restore]);

  const cancelRestore = useCallback(() => {
    provider?.release?.();
    setUnreachable(false);
    setLoading(false);
  }, [provider]);

  // Try again by itself, and right away when the network is back
  useEffect(() => {
    if (!unreachable) return;
    const delay = RETRY_DELAYS[Math.min(attempts.current, RETRY_DELAYS.length - 1)];
    attempts.current++;
    const timer = setTimeout(restore, delay);
    window.addEventListener('online', restore);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', restore);
    };
  }, [unreachable, restore]);

  // The session was initialised before the app mounted, a kept one is restored
  useEffect(() => {
    if (provider?.hasSession() && !loaded.current) {
      restore();
    } else {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!provider) return;
    return provider.subscribe(() => {
      setChanges(count => count + 1);
      // Signed in from another tab while this one shows the sign-in page
      if (!loaded.current && provider.hasSession()) restore();
    });
  }, [provider, restore]);

  // A popup only opens while the click is fresh, nothing may be left to load by then
  useEffect(() => {
    if (loading || user || config.interactionType !== 'popup') return;
    config.backends.forEach(kind => {
      sessionOf(kind).init().catch(() => undefined);
    });
  }, [loading, user, config]);

  const signIn = useCallback(async (opts?: SignInOptions) => {
    const kind = opts?.kind || provider?.kind || config.backends[0];
    const session = await startSession(kind);
    setProvider(session);
    // The page that comes back from the sign-in service starts with this backend
    rememberBackend(kind);
    await session.signIn();
    // In redirect mode the browser is leaving by now
    if (!session.hasSession()) return;
    try {
      await loadUser(session);
    } catch (err: any) {
      if (!refusedAccount(err, session.kind)) throw err;
      // Kept, the next click would only find the same account again
      session.release?.(true);
      throw new Error(i18n.t(ACCOUNT_REFUSED));
    }
  }, [provider, config, loadUser]);

  const signInAgain = useCallback(async () => {
    if (!provider) return;
    await provider.signInAgain();
    dispatch(setSessionExpired(false));
  }, [provider, dispatch]);

  const signOut = useCallback(async () => {
    if (!provider) return;
    const owner = accountStorageId(provider.kind, provider.accountId);
    // The next user of this browser must not see this mailbox's data
    await provider.signOut(() => {
      markSessionEnded();
      resetGraphClient();
      clearUserStorage(owner);
      clearExplicitLanguage();
      forgetLocations();
    });
  }, [provider]);

  const switchAccount = useCallback(async (accountId?: string) => {
    if (!provider?.switchAccount) return;
    const owner = accountStorageId(provider.kind, provider.accountId);
    // The other mailbox must not start with this one's folders and caches
    const leave = () => {
      markSessionEnded();
      clearUserStorage(owner);
      forgetLocations();
    };
    await provider.switchAccount(accountId, leave);
  }, [provider]);

  const otherAccounts = useMemo(
    () => provider?.accounts() || [],
    // The current account is set while the user loads
    [provider, user, changes]
  );

  return {
    user,
    error,
    loading,
    unreachable,
    retry,
    cancelRestore,
    backend: provider?.kind,
    signIn,
    signInAgain,
    signOut,
    otherAccounts,
    switchAccount,
    displayError,
    clearError,
    authProvider: provider,
  };
}
