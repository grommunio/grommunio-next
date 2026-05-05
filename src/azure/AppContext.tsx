// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import React, { useContext, createContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useMsal } from '@azure/msal-react';
import { EventType, InteractionStatus, PublicClientApplication } from '@azure/msal-browser';
import type { AccountInfo } from '@azure/msal-browser';
import type { AuthenticationProvider } from '@microsoft/microsoft-graph-client';
import { useDispatch } from 'react-redux';
import store from '../store';
import i18n from '../i18n';
import { getUser } from '../api/user';
import { initGraphClient, resetGraphClient } from '../api/utils';
import { setDayjsLocale } from '../features/calendar/dates';
import { clearUserStorage, takeUserPrefs } from '../features/session/storage';
import { updatePrefs } from '../features/mail/mailSlice';
import { updateCalendarPrefs } from '../features/calendar/calendarSlice';
import { forgetLocations } from '../components/layout/lastLocation';
import { clearExplicitLanguage, getExplicitLanguage, resolveLanguage } from '../features/settings/language';
import { setLanguage } from '../features/settings/settingsSlice';
import { setMe, setSessionExpired } from '../features/session/sessionSlice';
import getConfig from '../config';
import { markSessionEnded } from '../auth/restored';
import { MsalAuthenticationProvider, SIGN_IN_REQUIRED } from './authProvider';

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
  signIn: () => Promise<void>;
  signInAgain: () => Promise<void>;
  signOut: () => Promise<void>;
  // Accounts signed in to in this browser, without the current one
  otherAccounts: AccountInfo[];
  // Without an id the sign-in service asks which account to use
  switchAccount: (homeAccountId?: string) => Promise<void>;
  displayError: (message: string, debug?: string) => void;
  clearError: () => void;
  authProvider?: AuthenticationProvider;
}

const appContext = createContext<AppContext>({
  user: undefined,
  error: undefined,
  loading: true,
  unreachable: false,
  retry: () => undefined,
  cancelRestore: () => undefined,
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

// Only these mean the cached session is of no use, anything else is worth a retry
export function needsSignIn(err: { status?: number; code?: string }): boolean {
  return err.status === 401 || err.status === 403 || err.code === SIGN_IN_REQUIRED;
}

const RETRY_DELAYS = [2000, 5000, 10000, 30000];

function useProvideAppContext(): AppContext {
  const { instance, inProgress, accounts } = useMsal();
  const dispatch = useDispatch();
  const [user, setUser] = useState<AppUser | undefined>(undefined);
  const [error, setError] = useState<AppError | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);
  const [unreachable, setUnreachable] = useState(false);
  const attempts = useRef(0);
  const config = getConfig();

  const displayError = useCallback((message: string, debug?: string) => {
    setError({ message, debug });
  }, []);

  const clearError = useCallback(() => setError(undefined), []);

  // Used by the Graph SDK to authenticate API calls
  const authProvider = useMemo(
    () => new MsalAuthenticationProvider(instance as PublicClientApplication, config, {
      // While signed in a dialog asks for it, requests wait for the answer
      onInteractionRequired: () => {
        if (!store.getState().session.authenticated) return false;
        dispatch(setSessionExpired(true));
        return true;
      },
      onAccountGone: () => {
        markSessionEnded();
        window.location.assign(import.meta.env.BASE_URL);
      },
    }),
    [instance, config, dispatch]
  );

  const loadUser = useCallback(async () => {
    authProvider.pin((instance.getActiveAccount() || instance.getAllAccounts()[0])?.homeAccountId);
    initGraphClient(authProvider);
    const graphUser = await getUser(authProvider);
    // Signing out cleared the settings of this account, bring them back
    const kept = takeUserPrefs(authProvider.pinnedAccountId);
    if (kept.mail) dispatch(updatePrefs(kept.mail));
    if (kept.calendar) dispatch(updateCalendarPrefs(kept.calendar));
    // Before the shell renders, so it does not switch language afterwards
    const lang = resolveLanguage(getExplicitLanguage(), graphUser.mailboxSettings?.language?.locale, null);
    if (lang && lang !== i18n.language) {
      await setDayjsLocale(lang);
      await i18n.changeLanguage(lang);
      dispatch(setLanguage(lang));
    }
    setUser({
      displayName: graphUser.displayName || '',
      email: graphUser.mail || graphUser.userPrincipalName || '',
      timeFormat: graphUser.mailboxSettings?.timeFormat || 'h:mm a',
      timeZone: graphUser.mailboxSettings?.timeZone || 'UTC'
    });
    dispatch(setMe(graphUser));
  }, [authProvider, instance, dispatch]);

  const restore = useCallback(() => {
    setUnreachable(false);
    loadUser()
      .then(() => {
        attempts.current = 0;
        setLoading(false);
      })
      .catch((err: any) => {
        if (needsSignIn(err)) {
          authProvider.pin(undefined);
          setLoading(false);
        } else {
          setUnreachable(true);
        }
      });
  }, [loadUser, authProvider]);

  const retry = useCallback(() => {
    attempts.current = 0;
    restore();
  }, [restore]);

  const cancelRestore = useCallback(() => {
    authProvider.pin(undefined);
    setUnreachable(false);
    setLoading(false);
  }, [authProvider]);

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

  // Another tab signed this account out
  useEffect(() => {
    const id = instance.addEventCallback(event => {
      if (event.eventType !== EventType.ACCOUNT_REMOVED) return;
      const removed = event.payload as AccountInfo | null;
      if (authProvider.pinnedAccountId && removed?.homeAccountId === authProvider.pinnedAccountId) {
        markSessionEnded();
        window.location.assign(import.meta.env.BASE_URL);
      }
    });
    return () => { if (id) instance.removeEventCallback(id); };
  }, [instance, authProvider]);

  // Wait for MSAL to handle a pending redirect first
  useEffect(() => {
    if (inProgress !== InteractionStatus.None) return;
    const account = instance.getActiveAccount() || accounts[0];
    if (!account) {
      setLoading(false);
      return;
    }
    if (!instance.getActiveAccount()) instance.setActiveAccount(account);
    if (user) {
      setLoading(false);
      return;
    }
    restore();
  }, [inProgress, accounts.length]);

  const signIn = useCallback(async () => {
    const request = { scopes: config.scopes, prompt: 'select_account' };
    if (config.interactionType === 'popup') {
      await instance.loginPopup(config.silentRedirectUri ? { ...request, redirectUri: config.silentRedirectUri } : request);
      await loadUser();
    } else {
      await instance.loginRedirect(request);
    }
  }, [instance, config, loadUser]);

  const signInAgain = useCallback(async () => {
    await authProvider.signInAgain();
    dispatch(setSessionExpired(false));
  }, [authProvider, dispatch]);

  const signOut = useCallback(async () => {
    const account = (authProvider.pinnedAccountId && instance.getAccount({ homeAccountId: authProvider.pinnedAccountId }))
      || instance.getActiveAccount() || undefined;
    // The next user of this browser must not see this mailbox's data
    const clearLocalData = () => {
      markSessionEnded();
      resetGraphClient();
      clearUserStorage(account?.homeAccountId || authProvider.pinnedAccountId);
      clearExplicitLanguage();
      forgetLocations();
    };
    try {
      if (config.interactionType === 'popup') {
        await instance.logoutPopup({ account });
        clearLocalData();
        // Reload like the redirect flow, to drop this user's data from memory
        window.location.assign(import.meta.env.BASE_URL);
      } else {
        // Only once the browser really leaves, the session stays usable until then
        await instance.logoutRedirect({ account, onRedirectNavigate: () => { clearLocalData(); } });
      }
    } catch (err) {
      const stillSignedIn = account && instance.getAccount({ homeAccountId: account.homeAccountId });
      if (stillSignedIn) throw err;
      // MSAL already dropped the account, there is no session left to keep
      clearLocalData();
      window.location.assign(import.meta.env.BASE_URL);
    }
  }, [instance, config, authProvider]);

  const switchAccount = useCallback(async (homeAccountId?: string) => {
    const current = authProvider.pinnedAccountId;
    // The other mailbox must not start with this one's folders and caches
    const leave = () => {
      markSessionEnded();
      clearUserStorage(current);
      forgetLocations();
    };
    const reload = () => {
      leave();
      window.location.assign(import.meta.env.BASE_URL);
    };
    const target = homeAccountId ? instance.getAccount({ homeAccountId }) : null;
    if (target) {
      instance.setActiveAccount(target);
      reload();
      return;
    }
    const request = { scopes: config.scopes, prompt: 'select_account' };
    if (config.interactionType === 'popup') {
      const result = await instance.loginPopup(config.silentRedirectUri ? { ...request, redirectUri: config.silentRedirectUri } : request);
      if (result.account.homeAccountId === current) return;
      instance.setActiveAccount(result.account);
      reload();
    } else {
      await instance.loginRedirect({ ...request, onRedirectNavigate: () => { leave(); } });
    }
  }, [instance, config, authProvider]);

  const otherAccounts = useMemo(
    () => accounts.filter(account => account.homeAccountId !== authProvider.pinnedAccountId),
    // The pinned account is set while the user loads
    [accounts, authProvider, user]
  );

  return {
    user,
    error,
    loading,
    unreachable,
    retry,
    cancelRestore,
    signIn,
    signInAgain,
    signOut,
    otherAccounts,
    switchAccount,
    displayError,
    clearError,
    authProvider,
  };
}
