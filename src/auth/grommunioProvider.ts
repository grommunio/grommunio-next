// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { GROMMUNIO_AUTH_WINDOW_PREFIX, GROMMUNIO_PENDING_PREFIX } from "../azure/authFrame";
import { safeRedirectTarget } from "../components/UnauthenticatedRoute";
import type { AppConfig, GrommunioConfig } from "../config";
import { readItem, removeItem, writeItem } from "../safeStorage";
import {
  OidcError, RESPONSE_PARAMS, authorizationCode, authorizationUrl, discover, endSessionUrl, exchangeCode,
  parseAuthResponse, refreshTokens, validateIdToken,
} from "./oidc";
import type { AuthResponse, IdTokenClaims, OidcEndpoints, TokenSet } from "./oidc";
import { challengeFor, createVerifier, randomToken } from "./pkce";
import { SignInCancelledError, SignInRequiredError } from "./types";
import type { AuthAccount, AuthEvents, SessionProvider } from "./types";
import { SignInWaiter } from "./waiter";

// Per tab: the refresh token and what is needed to sign out after a reload
export const SESSION_KEY = "auth.grommunio.session";
// Per tab and sign-in attempt, followed by the state
export const PENDING_PREFIX = GROMMUNIO_PENDING_PREFIX;
// In localStorage, the only way to reach the other tabs
export const SIGN_OUT_KEY = "auth.grommunio.signout";
// In localStorage: the identity provider offers no sign-out, so its own session
// outlived the one of this app and the next sign-in has to ask for the user
export const ASK_LOGIN_KEY = "auth.grommunio.asklogin";
// Windows of one session hand each other the refresh token that replaced theirs
export const TOKEN_CHANNEL = "auth.grommunio.tokens";
const RENEW_LOCK = "auth.grommunio.renew";
// How long a renewal waits for a window that hangs in its own
const LOCK_WAIT = 15 * 1000;
// How long a refused renewal waits for the newer token of another window
const PEER_WAIT = 300;

const PENDING_MAX_AGE = 60 * 60 * 1000;
const EXPIRY_MARGIN = 30 * 1000;
const POPUP_POLL = 100;
const MAX_TIMEOUT = 0x7fffffff;

type Mode = "redirect" | "popup";

type Pending = {
  verifier: string;
  nonce: string;
  mode: Mode;
  // Path inside the app to go back to
  returnTo: string;
  created: number;
};

type Account = {
  sub: string;
  username?: string;
};

type StoredSession = Account & {
  issuer: string;
  clientId: string;
  refreshToken?: string;
  idToken?: string;
  released?: boolean;
};

type PopupWindow = Pick<Window, "closed" | "close"> & { location: Pick<Location, "assign" | "origin" | "search"> };

export type BrowserHooks = {
  navigate: (url: string) => void;
  // Null when the browser blocked the window
  openPopup: (name: string) => PopupWindow | null;
  // Reaches the other windows of this origin: hands back the way to send to them,
  // undefined where the browser has none
  openChannel: (name: string, receive: (data: unknown) => void) => ((data: unknown) => void) | undefined;
  // Runs one call at a time across the windows of this origin
  exclusive: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};

const browserHooks: BrowserHooks = {
  navigate: url => window.location.assign(url),
  openPopup: name => {
    const width = 480, height = 640;
    const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
    const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
    return window.open("", name, `popup,width=${width},height=${height},left=${left},top=${top}`);
  },
  openChannel: (name, receive) => {
    if (typeof BroadcastChannel === "undefined") return undefined;
    const channel = new BroadcastChannel(name);
    channel.onmessage = event => receive(event.data);
    return data => channel.postMessage(data);
  },
  exclusive: async (name, fn) => {
    // Only offered on secure origins
    if (!("locks" in navigator)) return fn();
    let entered = false;
    try {
      return await navigator.locks.request(name, { signal: AbortSignal.timeout(LOCK_WAIT) }, () => {
        entered = true;
        return fn();
      });
    } catch (err) {
      if (entered) throw err;
      // The window that holds the lock hangs, it must not keep this one out for good
      return fn();
    }
  },
};

// The session storage can be blocked or full like the local one
function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}

function writeSession(key: string, value: string): boolean {
  try {
    window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeSession(key: string) {
  try { window.sessionStorage.removeItem(key); } catch { /* not kept */ }
}

function sessionKeys(prefix: string): string[] {
  try {
    const storage = window.sessionStorage;
    return Array.from({ length: storage.length }, (_, i) => storage.key(i) || "").filter(key => key.startsWith(prefix));
  } catch {
    return [];
  }
}

function parseJson(text: string | null): Record<string, unknown> | undefined {
  try {
    const value: unknown = text ? JSON.parse(text) : undefined;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function readPending(state: string): Pending | undefined {
  const value = parseJson(readSession(PENDING_PREFIX + state));
  if (!value || typeof value.verifier !== "string" || typeof value.nonce !== "string" || typeof value.created !== "number") return undefined;
  return {
    verifier: value.verifier,
    nonce: value.nonce,
    mode: value.mode === "popup" ? "popup" : "redirect",
    returnTo: typeof value.returnTo === "string" ? value.returnTo : "/",
    created: value.created,
  };
}

const basePath = () => import.meta.env.BASE_URL.replace(/\/$/, "");

// Where the router is right now. The sign-in page itself is no place to come back to.
function returnPath(): string {
  const { pathname, search, hash } = window.location;
  const base = basePath();
  const path = base && pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
  if (path.startsWith("/login")) return new URLSearchParams(search).get("redirect") || "/";
  return path + search + hash;
}

function addressWithoutResponse(): string {
  const url = new URL(window.location.href);
  RESPONSE_PARAMS.forEach(name => url.searchParams.delete(name));
  return url.pathname + url.search + url.hash;
}

// Still at the identity provider while reading the address throws or shows another origin
function popupResponse(popup: PopupWindow): Promise<AuthResponse> {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      let response: AuthResponse | null = null;
      try {
        if (popup.closed) {
          clearInterval(timer);
          reject(new SignInCancelledError());
          return;
        }
        if (popup.location.origin === window.location.origin) response = parseAuthResponse(popup.location.search);
      } catch {
        return;
      }
      if (!response) return;
      clearInterval(timer);
      resolve(response);
    }, POPUP_POLL);
  });
}

// Signs in at the OpenID Connect provider of a grommunio server with authorization
// code and PKCE. The access token never leaves the memory of this tab.
export class GrommunioSession extends SignInWaiter implements SessionProvider {
  readonly kind = "grommunio";
  readonly graphBaseUrl: string;
  readonly graphVersion = "v1.0";
  readonly personal = false;
  readonly accountPageUrl = null;

  private settings: GrommunioConfig;
  private hooks: BrowserHooks;
  private discovery?: Promise<OidcEndpoints>;
  private account?: Account;
  private accessToken?: string;
  private expiresAt = 0;
  private margin = EXPIRY_MARGIN;
  private refreshToken?: string;
  private idToken?: string;
  private renewing?: Promise<string>;
  private renewTimer?: ReturnType<typeof setTimeout>;
  // Counts the sessions of this object, an answer for an earlier one is dropped
  private epoch = 0;
  private gone = false;
  // The server refused the account the identity provider signed in
  private refused = false;
  private failure?: Error;
  private ready?: Promise<void>;
  private listeners = new Set<() => void>();
  private tell?: (data: unknown) => void;
  // The refused refresh token another window is asked to replace
  private asking?: { stale: string; answered: () => void };

  constructor(private config: AppConfig, events: AuthEvents, hooks: Partial<BrowserHooks> = {}) {
    super(events);
    if (!config.grommunio) throw new Error("The grommunio backend is not configured");
    this.settings = config.grommunio;
    this.graphBaseUrl = config.grommunio.graphBaseUrl;
    this.hooks = { ...browserHooks, ...hooks };
  }

  get accountId(): string | undefined {
    return this.account && `grommunio:${new URL(this.graphBaseUrl).host}:${this.account.sub}`;
  }

  private get scopes(): string[] {
    return Array.from(new Set(["openid", ...this.settings.scopes]));
  }

  private endpoints(): Promise<OidcEndpoints> {
    if (!this.discovery) {
      // Not kept on failure, the next request asks again
      this.discovery = discover(this.settings.authority).catch(err => {
        this.discovery = undefined;
        throw err;
      });
    }
    return this.discovery;
  }

  // The identity provider only answers to an address registered there, so it is never derived from the page
  private redirectUri(mode: Mode): string {
    return mode === "popup" && this.config.silentRedirectUri || this.config.redirectUri;
  }

  init(): Promise<void> {
    if (!this.ready) this.ready = this.start();
    return this.ready;
  }

  private async start(): Promise<void> {
    this.restore();
    window.addEventListener("storage", this.onStorage);
    this.tell = this.hooks.openChannel(TOKEN_CHANNEL, data => this.onPeer(data));
    const response = parseAuthResponse(window.location.search);
    if (!response) return;
    const pending = readPending(response.state);
    // The window that opened this one reads the response from the address
    if (pending?.mode === "popup") return;
    let address: string | undefined;
    try {
      if (!pending) throw new OidcError("state_mismatch", "The sign-in response does not belong to a sign-in started in this window");
      await this.complete(response, pending);
      address = basePath() + safeRedirectTarget(pending.returnTo);
    } catch (err) {
      this.failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      // Neither the history nor a reload gets to see the code again
      window.history.replaceState(window.history.state, "", address || addressWithoutResponse());
    }
  }

  // Why the sign-in that led back to this page failed, handed out once
  takeSignInError(): Error | undefined {
    const failure = this.failure;
    this.failure = undefined;
    return failure;
  }

  hasSession(): boolean {
    return Boolean(this.account && (this.refreshToken || this.fresh));
  }

  // refused: the server has no use for the account. Its tokens go, the ID token
  // stays for the sign-out at the identity provider. A session that only ran
  // out, or a server that did not answer, leaves everything as it is.
  release(refused = false) {
    if (!this.account || !refused) return;
    this.epoch++;
    clearTimeout(this.renewTimer);
    this.accessToken = this.refreshToken = undefined;
    this.expiresAt = 0;
    this.refused = true;
    this.persist();
  }

  // An account is held that the server refused, only a sign-out ends it
  get released(): boolean {
    return this.refused && Boolean(this.account);
  }

  signIn(): Promise<void> {
    // Without it the identity provider answers from its own session, with the
    // account that was just refused
    // and after a sign-out it could not be told of, with the user who left
    const ask = this.released || readItem(ASK_LOGIN_KEY) !== null;
    return this.interact(this.config.interactionType === "popup", undefined, ask ? "login" : undefined);
  }

  async signInAgain(): Promise<void> {
    const previous = this.account;
    // A popup keeps the page and whatever is being edited on it
    await this.interact(true, previous?.username);
    if (previous && this.account?.sub !== previous.sub) {
      // Somebody else signed in, the loaded mailbox is not theirs
      this.notify();
      this.events.onAccountGone();
      return;
    }
    this.signedInAgain();
  }

  async signOut(clear: () => void): Promise<void> {
    // Fails while the identity provider is out of reach: its session would stay
    // and sign the next user of this browser in without asking
    const endpoints = await this.endpoints();
    const url = endSessionUrl(endpoints, {
      clientId: this.settings.clientId,
      postLogoutRedirectUri: this.config.redirectUri,
      idToken: this.idToken,
    });
    const accountId = this.accountId;
    this.drop();
    // Written and removed again, the other tabs see the change
    writeItem(SIGN_OUT_KEY, JSON.stringify({ id: accountId, at: Date.now() }));
    removeItem(SIGN_OUT_KEY);
    // The session at the identity provider stays, the next sign-in must not use it
    if (!url) writeItem(ASK_LOGIN_KEY, "1");
    clear();
    this.hooks.navigate(url || new URL(import.meta.env.BASE_URL, window.location.origin).href);
    // Navigates away
    return new Promise(() => undefined);
  }

  accounts(): AuthAccount[] {
    return [];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  protected async acquireSilently(): Promise<string> {
    if (this.gone) throw new SignInRequiredError("The account has been signed out");
    if (this.accessToken && this.fresh) return this.accessToken;
    if (!this.account) throw new SignInRequiredError("No signed-in account");
    return this.renew();
  }

  protected needsInteraction(err: unknown): boolean {
    return err instanceof OidcError && err.rejected;
  }

  private get fresh(): boolean {
    return Boolean(this.accessToken) && Date.now() < this.expiresAt - this.margin;
  }

  private notify() {
    this.listeners.forEach(listener => listener());
  }

  private onStorage = (event: StorageEvent) => {
    if (event.key !== SIGN_OUT_KEY || !event.newValue || !this.account) return;
    const id = parseJson(event.newValue)?.id;
    if (typeof id === "string" && id !== this.accountId) return;
    this.drop();
    this.gone = true;
    this.notify();
    this.events.onAccountGone();
  };

  private restore() {
    const stored = parseJson(readSession(SESSION_KEY));
    if (!stored) return;
    // Written for another identity provider or client, of no use here
    if (typeof stored.sub !== "string" || !stored.sub || stored.issuer !== this.settings.authority || stored.clientId !== this.settings.clientId) {
      removeSession(SESSION_KEY);
      return;
    }
    this.account = { sub: stored.sub, username: typeof stored.username === "string" ? stored.username : undefined };
    this.refreshToken = typeof stored.refreshToken === "string" ? stored.refreshToken : undefined;
    this.idToken = typeof stored.idToken === "string" ? stored.idToken : undefined;
    this.refused = stored.released === true;
  }

  private persist() {
    if (!this.account) return;
    const stored: StoredSession = {
      ...this.account,
      issuer: this.settings.authority,
      clientId: this.settings.clientId,
      refreshToken: this.refreshToken,
      idToken: this.idToken,
      released: this.refused || undefined,
    };
    writeSession(SESSION_KEY, JSON.stringify(stored));
  }

  private drop() {
    this.epoch++;
    clearTimeout(this.renewTimer);
    this.account = this.accessToken = this.refreshToken = this.idToken = undefined;
    this.expiresAt = 0;
    this.refused = false;
    removeSession(SESSION_KEY);
  }

  private adopt(tokens: TokenSet, claims?: IdTokenClaims) {
    const lifetime = tokens.expiresIn * 1000;
    this.accessToken = tokens.accessToken;
    this.expiresAt = Date.now() + lifetime;
    this.margin = Math.min(EXPIRY_MARGIN, lifetime / 4);
    // A provider that does not rotate the refresh token sends none, the old one stays valid
    if (tokens.refreshToken) this.refreshToken = tokens.refreshToken;
    if (tokens.idToken) this.idToken = tokens.idToken;
    if (claims) {
      if (this.account && this.account.sub !== claims.sub) this.epoch++;
      this.account = { sub: claims.sub, username: claims.username };
    }
    this.gone = false;
    this.persist();
    // Ahead of the expiry, so no request has to wait for the renewal
    clearTimeout(this.renewTimer);
    if (this.refreshToken) {
      const delay = Math.max(0, lifetime - 2 * this.margin);
      this.renewTimer = setTimeout(() => { this.renew().catch(() => undefined); }, Math.min(delay, MAX_TIMEOUT));
    }
  }

  // One renewal at a time: a rotating refresh token is good for a single use
  private renew(): Promise<string> {
    if (!this.renewing) {
      this.renewing = this.refresh().finally(() => { this.renewing = undefined; });
    }
    return this.renewing;
  }

  private refresh(): Promise<string> {
    // Popouts and duplicated tabs start with a copy of the refresh token
    return this.hooks.exclusive(RENEW_LOCK, () => this.redeem(true));
  }

  private get peerId() {
    return { issuer: this.settings.authority, clientId: this.settings.clientId, sub: this.account?.sub };
  }

  private onPeer(data: unknown) {
    const message = typeof data === "object" && data !== null ? data as Record<string, unknown> : {};
    const own = this.peerId;
    if (!own.sub || message.sub !== own.sub || message.issuer !== own.issuer || message.clientId !== own.clientId) return;
    if (this.gone || this.refused) return;
    if (message.type === "need") {
      if (this.refreshToken && this.refreshToken !== message.stale) this.announce({ answers: message.stale });
      return;
    }
    const refreshToken = message.refreshToken;
    if (message.type !== "token" || typeof refreshToken !== "string" || !refreshToken || refreshToken === this.refreshToken) return;
    const asking = this.asking;
    const answer = asking !== undefined && message.answers === asking.stale && refreshToken !== asking.stale;
    // Only the successor of the token held here, other sign-ins of the user keep their own
    if (!answer && (!this.refreshToken || message.replaces !== this.refreshToken)) return;
    this.refreshToken = refreshToken;
    if (typeof message.idToken === "string") this.idToken = message.idToken;
    this.persist();
    if (answer) asking.answered();
  }

  private announce(about: { replaces?: string; answers?: unknown }) {
    this.tell?.({ type: "token", ...this.peerId, refreshToken: this.refreshToken, idToken: this.idToken, ...about });
  }

  // True when another window handed over a refresh token newer than the refused one
  private askPeers(stale: string): Promise<boolean> {
    const tell = this.tell;
    if (!tell) return Promise.resolve(false);
    return new Promise(resolve => {
      const done = (found: boolean) => {
        clearTimeout(timer);
        this.asking = undefined;
        resolve(found);
      };
      const timer = setTimeout(() => done(false), PEER_WAIT);
      this.asking = { stale, answered: () => done(true) };
      tell({ type: "need", ...this.peerId, stale });
    });
  }

  private async redeem(retry: boolean): Promise<string> {
    const refreshToken = this.refreshToken;
    const account = this.account;
    if (!refreshToken || !account) throw new OidcError("login_required", "The session has expired", true);
    const epoch = this.epoch;
    const endpoints = await this.endpoints();
    try {
      const tokens = await refreshTokens(endpoints, { clientId: this.settings.clientId, refreshToken });
      if (tokens.idToken) {
        const claims = validateIdToken(tokens.idToken, { issuer: endpoints.issuer, clientId: this.settings.clientId });
        if (claims.sub !== account.sub) throw new OidcError("login_required", "The session belongs to another user", true);
      }
      if (epoch !== this.epoch) throw new SignInRequiredError("The account has been signed out");
      this.adopt(tokens);
      if (this.refreshToken !== refreshToken) this.announce({ replaces: refreshToken });
      return tokens.accessToken;
    } catch (err) {
      if (!this.needsInteraction(err) || epoch !== this.epoch) throw err;
      // A rotating token that another window redeemed first is refused here
      const replaced = retry && (this.refreshToken !== refreshToken || await this.askPeers(refreshToken));
      if (replaced && epoch === this.epoch && this.refreshToken) return this.redeem(false);
      if (epoch === this.epoch && this.refreshToken === refreshToken) {
        // Refused once, refused every time
        this.refreshToken = undefined;
        this.persist();
      }
      throw err;
    }
  }

  private async begin(mode: Mode, loginHint?: string, prompt?: string): Promise<{ state: string; url: string }> {
    const endpoints = await this.endpoints();
    const state = randomToken();
    const nonce = randomToken();
    const verifier = createVerifier();
    const now = Date.now();
    for (const key of sessionKeys(PENDING_PREFIX)) {
      const created = parseJson(readSession(key))?.created;
      if (typeof created !== "number" || now - created > PENDING_MAX_AGE) removeSession(key);
    }
    const pending: Pending = { verifier, nonce, mode, returnTo: returnPath(), created: now };
    if (!writeSession(PENDING_PREFIX + state, JSON.stringify(pending))) {
      throw new Error("Signing in needs the session storage of the browser, which is not available");
    }
    const url = authorizationUrl(endpoints, {
      clientId: this.settings.clientId,
      redirectUri: this.redirectUri(mode),
      scopes: this.scopes,
      state,
      nonce,
      challenge: await challengeFor(verifier),
      loginHint,
      prompt,
    });
    return { state, url };
  }

  // Takes the pending sign-in away first: a code and a state work once
  private async complete(response: AuthResponse, pending: Pending): Promise<void> {
    removeSession(PENDING_PREFIX + response.state);
    if (Date.now() - pending.created > PENDING_MAX_AGE) throw new OidcError("state_expired", "The sign-in took too long, please try again");
    const endpoints = await this.endpoints();
    const code = authorizationCode(endpoints, response);
    const tokens = await exchangeCode(endpoints, {
      clientId: this.settings.clientId,
      redirectUri: this.redirectUri(pending.mode),
      code,
      verifier: pending.verifier,
    });
    if (!tokens.idToken) throw new OidcError("invalid_response", "The identity provider sent no ID token");
    const claims = validateIdToken(tokens.idToken, { issuer: endpoints.issuer, clientId: this.settings.clientId, nonce: pending.nonce });
    // Tokens of an earlier session must not outlive this sign-in
    this.refreshToken = this.idToken = undefined;
    this.refused = false;
    this.adopt(tokens, claims);
    removeItem(ASK_LOGIN_KEY);
  }

  private async interact(popup: boolean, loginHint?: string, prompt?: string): Promise<void> {
    // Opened before anything is awaited, browsers block the window otherwise
    const win = popup ? this.hooks.openPopup(GROMMUNIO_AUTH_WINDOW_PREFIX + randomToken(8)) : null;
    if (!win) {
      const { url } = await this.begin("redirect", loginHint, prompt);
      this.hooks.navigate(url);
      // Navigates away
      return new Promise(() => undefined);
    }
    let state: string | undefined;
    try {
      const started = await this.begin("popup", loginHint, prompt);
      state = started.state;
      win.location.assign(started.url);
      const response = await popupResponse(win);
      const pending = response.state === state ? readPending(state) : undefined;
      if (!pending) throw new OidcError("state_mismatch", "The sign-in response does not belong to a sign-in started in this window");
      await this.complete(response, pending);
    } finally {
      if (state) removeSession(PENDING_PREFIX + state);
      win.close();
    }
  }
}
