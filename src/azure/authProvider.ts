// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { AccountInfo, PublicClientApplication } from "@azure/msal-browser";
import type { AppConfig } from "../config";
import { SIGN_IN_REQUIRED, SignInCancelledError, SignInRequiredError } from "../auth/types";
import type { AuthAccount, AuthEvents, SessionProvider } from "../auth/types";
import { SignInWaiter } from "../auth/waiter";
import { CONSUMER_TENANT, createMsalInstance, loadMsal } from "./msal";
import type { MsalLibrary } from "./msal";

export { SIGN_IN_REQUIRED, SignInRequiredError };
export type { AuthEvents };

const OIDC_SCOPES = ["openid", "profile", "offline_access", "email"];
const POPUP_BLOCKED = ["popup_window_error", "empty_window_error"];
const USER_CANCELLED = "user_cancelled";
const MICROSOFT_HOSTS = ["login.microsoftonline.com", "login.live.com"];

// Only Microsoft accounts have this page, other sign-in services get no link
function accountPageOf(authority: string): string | null {
  try {
    return MICROSOFT_HOSTS.includes(new URL(authority).hostname.toLowerCase()) ? "https://myaccount.microsoft.com/" : null;
  } catch {
    return null;
  }
}

const leavePage = () => window.location.assign(import.meta.env.BASE_URL);

// Own provider instead of the Graph SDK one, so the IdP can be swapped
export class MicrosoftSession extends SignInWaiter implements SessionProvider {
  readonly kind = "microsoft";
  readonly graphBaseUrl: string;
  readonly graphVersion: string;
  readonly accountPageUrl: string | null;
  private lib?: MsalLibrary;
  private msal?: PublicClientApplication;
  private ready?: Promise<void>;
  private homeAccountId?: string;
  private granted?: string[];
  private listeners = new Set<() => void>();

  constructor(
    private config: AppConfig,
    events: AuthEvents,
    private create: (config: AppConfig) => Promise<PublicClientApplication> = createMsalInstance,
  ) {
    super(events);
    this.graphBaseUrl = config.graphBaseUrl;
    this.graphVersion = config.graphVersion;
    this.accountPageUrl = accountPageOf(config.authority);
  }

  init(): Promise<void> {
    if (!this.ready) {
      const starting = this.start();
      starting.catch(() => { if (this.ready === starting) this.ready = undefined; });
      this.ready = starting;
    }
    return this.ready;
  }

  private async start() {
    const lib = await loadMsal();
    const msal = await this.create(this.config);
    try {
      const result = await msal.handleRedirectPromise();
      if (result?.account) msal.setActiveAccount(result.account);
    } catch (err) {
      // A sign-in that was cancelled or went wrong leaves the sign-in page, as without a response
      console.error(err);
    }
    this.lib = lib;
    this.msal = msal;
    this.pin(this.preferred()?.homeAccountId);
    const { ACCOUNT_ADDED, ACCOUNT_REMOVED, ACTIVE_ACCOUNT_CHANGED, LOGIN_SUCCESS } = lib.EventType;
    msal.addEventCallback(event => {
      if (event.eventType === ACCOUNT_REMOVED) {
        const removed = event.payload as AccountInfo | null;
        if (this.homeAccountId && removed?.homeAccountId === this.homeAccountId) {
          this.events.onAccountGone();
          return;
        }
      } else if (event.eventType !== ACCOUNT_ADDED && event.eventType !== ACTIVE_ACCOUNT_CHANGED && event.eventType !== LOGIN_SUCCESS) {
        return;
      }
      // Signed in from another tab while this one shows the sign-in page
      if (!this.homeAccountId) this.pin(this.preferred()?.homeAccountId);
      this.listeners.forEach(listener => listener());
    });
  }

  private get client(): PublicClientApplication {
    if (!this.msal) throw new SignInRequiredError("The sign-in service has not been initialised");
    return this.msal;
  }

  private preferred(): AccountInfo | null {
    return this.msal?.getActiveAccount() || this.msal?.getAllAccounts()[0] || null;
  }

  // Tabs share the MSAL cache, so the active account can change under a
  // loaded mailbox. Tokens are only ever requested for the pinned account.
  pin(homeAccountId?: string) {
    if (homeAccountId !== this.homeAccountId) this.granted = undefined;
    this.homeAccountId = homeAccountId;
  }

  get accountId() {
    return this.homeAccountId;
  }

  release() {
    this.pin(undefined);
  }

  private pinned(): AccountInfo | null {
    return this.homeAccountId && this.msal ? this.msal.getAccount({ homeAccountId: this.homeAccountId }) : null;
  }

  get personal() {
    return (this.pinned() || this.preferred())?.tenantId === CONSUMER_TENANT;
  }

  hasSession() {
    return Boolean(this.pinned());
  }

  // A scope the account never gets (shared calendars on a personal mailbox)
  // matches no cached token, every call would go to the sign-in service.
  private remember(scopes: string[]) {
    const got = new Set(scopes.map(s => s.toLowerCase()));
    const kept = this.config.scopes.filter(s => OIDC_SCOPES.includes(s.toLowerCase()) || got.has(s.toLowerCase()));
    if (kept.length < this.config.scopes.length && kept.some(s => !OIDC_SCOPES.includes(s.toLowerCase()))) this.granted = kept;
  }

  private account(): AccountInfo {
    if (this.homeAccountId) {
      const pinned = this.pinned();
      if (!pinned) {
        this.events.onAccountGone();
        throw new SignInRequiredError("The account has been signed out");
      }
      return pinned;
    }
    const account = this.preferred();
    if (!account) {
      throw new SignInRequiredError("No signed-in account");
    }
    return account;
  }

  // Only when configured: an unregistered redirect URI is rejected by the sign-in service
  private get frameRedirect() {
    return this.config.silentRedirectUri ? { redirectUri: this.config.silentRedirectUri } : {};
  }

  private errorCode(err: unknown): string | undefined {
    return this.lib && err instanceof this.lib.BrowserAuthError ? err.errorCode : undefined;
  }

  // Closing the sign-in window is no failure
  private async interactive<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      throw this.errorCode(err) === USER_CANCELLED ? new SignInCancelledError() : err;
    }
  }

  protected async acquireSilently(): Promise<string> {
    const result = await this.client.acquireTokenSilent({ scopes: this.granted || this.config.scopes, account: this.account(), ...this.frameRedirect });
    if (!this.granted) this.remember(result.scopes || []);
    return result.accessToken;
  }

  protected needsInteraction(err: unknown): boolean {
    return this.lib !== undefined && err instanceof this.lib.InteractionRequiredAuthError;
  }

  private get loginRequest() {
    return { scopes: this.config.scopes, prompt: "select_account" };
  }

  async signIn(): Promise<void> {
    const msal = this.client;
    if (this.config.interactionType === "popup") {
      const result = await this.interactive(() => msal.loginPopup({ ...this.loginRequest, ...this.frameRedirect }));
      this.pin(result.account.homeAccountId);
    } else {
      // The response decides who is signed in when the page is back
      this.pin(undefined);
      await msal.loginRedirect(this.loginRequest);
    }
  }

  async signInAgain(): Promise<void> {
    const msal = this.client;
    const request = { scopes: this.config.scopes, account: this.account() };
    try {
      // A popup keeps the page and whatever is being edited on it
      await this.interactive(() => msal.acquireTokenPopup({ ...request, ...this.frameRedirect }));
    } catch (err) {
      if (!POPUP_BLOCKED.includes(this.errorCode(err) || "")) throw err;
      await msal.acquireTokenRedirect({ ...request, redirectStartPage: window.location.href });
      // Navigates away
      return new Promise(() => undefined);
    }
    this.signedInAgain();
  }

  async signOut(clear: () => void): Promise<void> {
    const msal = this.client;
    const account = this.pinned() || msal.getActiveAccount() || undefined;
    try {
      if (this.config.interactionType === "popup") {
        await msal.logoutPopup({ account });
        clear();
        // Reload like the redirect flow, to drop this user's data from memory
        leavePage();
      } else {
        // Only once the browser really leaves, the session stays usable until then
        await msal.logoutRedirect({ account, onRedirectNavigate: () => { clear(); } });
      }
    } catch (err) {
      const stillSignedIn = account && msal.getAccount({ homeAccountId: account.homeAccountId });
      if (stillSignedIn) throw err;
      // MSAL already dropped the account, there is no session left to keep
      clear();
      leavePage();
    }
  }

  // Accounts signed in to in this browser, without the current one
  accounts(): AuthAccount[] {
    return (this.msal?.getAllAccounts() || [])
      .filter(account => account.homeAccountId !== this.homeAccountId)
      .map(account => ({ id: account.homeAccountId, name: account.name, username: account.username }));
  }

  // Without an id the sign-in service asks which account to use.
  // leave runs once it is certain that this mailbox is left, before the page is.
  async switchAccount(id?: string, leave: () => void = () => undefined): Promise<void> {
    const msal = this.client;
    const target = id ? msal.getAccount({ homeAccountId: id }) : null;
    if (target) {
      msal.setActiveAccount(target);
      leave();
      leavePage();
      return;
    }
    if (this.config.interactionType === "popup") {
      const result = await this.interactive(() => msal.loginPopup({ ...this.loginRequest, ...this.frameRedirect }));
      if (result.account.homeAccountId === this.homeAccountId) return;
      msal.setActiveAccount(result.account);
      leave();
      leavePage();
    } else {
      await msal.loginRedirect({ ...this.loginRequest, onRedirectNavigate: () => { leave(); } });
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
