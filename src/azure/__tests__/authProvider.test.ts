import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserAuthError, EventType, InteractionRequiredAuthError } from "@azure/msal-browser";
import { MicrosoftSession, SIGN_IN_REQUIRED } from "../authProvider";
import { CONSUMER_TENANT } from "../msal";
import { SIGN_IN_CANCELLED } from "../../auth/types";
import { needsSignIn } from "../AppContext";

const account = { homeAccountId: "home-1", username: "a@example.com", name: "A", tenantId: "tenant-1" };
const other = { homeAccountId: "home-2", username: "b@example.com", name: "B", tenantId: CONSUMER_TENANT };
const baseConfig = {
  scopes: ["Mail.Read"],
  interactionType: "redirect",
  authority: "https://login.microsoftonline.com/common",
  graphBaseUrl: "https://graph.microsoft.com/",
  graphVersion: "v1.0",
};

type Navigating = { onRedirectNavigate?: (url: string) => void };
type Options = { canAsk?: boolean; config?: Record<string, unknown>; accounts?: typeof account[]; redirect?: () => Promise<unknown> };

async function setup({ canAsk = true, config = {}, accounts = [account], redirect = async () => null }: Options = {}) {
  let expired = true;
  let active: typeof account | null = accounts[0] || null;
  const callbacks: ((event: any) => void)[] = [];
  const msal = {
    handleRedirectPromise: vi.fn(redirect),
    addEventCallback: vi.fn((callback: (event: any) => void) => { callbacks.push(callback); return "id"; }),
    getActiveAccount: vi.fn(() => active),
    setActiveAccount: vi.fn((next: typeof account | null) => { active = next; }),
    getAllAccounts: vi.fn(() => accounts),
    getAccount: vi.fn(({ homeAccountId }: { homeAccountId: string }) => accounts.find(a => a.homeAccountId === homeAccountId) || null),
    acquireTokenSilent: vi.fn<(request: { scopes: string[] }) => Promise<{ accessToken: string; scopes?: string[] }>>(async () => {
      if (expired) throw new InteractionRequiredAuthError("interaction_required", "expired");
      return { accessToken: "token" };
    }),
    acquireTokenPopup: vi.fn(async () => { expired = false; return { accessToken: "token" }; }),
    acquireTokenRedirect: vi.fn(async () => undefined),
    loginPopup: vi.fn<(request: unknown) => Promise<{ account: typeof account }>>(async () => ({ account: other })),
    loginRedirect: vi.fn<(request: Navigating) => Promise<void>>(async () => undefined),
    logoutPopup: vi.fn<(request: unknown) => Promise<void>>(async () => undefined),
    logoutRedirect: vi.fn<(request: Navigating) => Promise<void>>(async () => undefined),
  };
  const events = { onInteractionRequired: vi.fn(() => canAsk), onAccountGone: vi.fn() };
  const create = vi.fn(async () => msal as any);
  const provider = new MicrosoftSession({ ...baseConfig, ...config } as any, events, create);
  await provider.init();
  const emit = (eventType: string, payload: unknown = null) => callbacks.forEach(callback => callback({ eventType, payload }));
  const renew = () => { expired = false; };
  return { msal, events, provider, create, emit, renew };
}

const assign = vi.fn();

function watchNavigation() {
  assign.mockClear();
  vi.stubGlobal("location", { ...window.location, href: window.location.href, assign });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MicrosoftSession", () => {
  it("asks once and lets every request wait for the sign-in", async () => {
    const { msal, events, provider } = await setup();
    const tokens = Promise.all([provider.getAccessToken(), provider.getAccessToken(), provider.getAccessToken()]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
    expect(msal.acquireTokenPopup).not.toHaveBeenCalled();
    expect(msal.acquireTokenRedirect).not.toHaveBeenCalled();
    await provider.signInAgain();
    expect(await tokens).toEqual(["token", "token", "token"]);
    expect(msal.acquireTokenPopup).toHaveBeenCalledTimes(1);
  });

  it("fails the request when nobody can be asked", async () => {
    const { provider } = await setup({ canAsk: false });
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
  });

  it("hands other errors to the request without asking", async () => {
    const { msal, events, provider } = await setup();
    msal.acquireTokenSilent.mockRejectedValueOnce(new BrowserAuthError("no_network_connectivity"));
    await expect(provider.getAccessToken()).rejects.toMatchObject({ errorCode: "no_network_connectivity" });
    expect(events.onInteractionRequired).not.toHaveBeenCalled();
  });

  it("falls back to a redirect back to the current page when the popup is blocked", async () => {
    const { msal, provider } = await setup();
    msal.acquireTokenPopup.mockRejectedValueOnce(new BrowserAuthError("popup_window_error"));
    provider.signInAgain();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(msal.acquireTokenRedirect).toHaveBeenCalledWith(expect.objectContaining({ account, redirectStartPage: window.location.href }));
  });

  it("keeps the requests waiting when the sign-in window is closed", async () => {
    const { msal, provider } = await setup();
    const token = provider.getAccessToken();
    await new Promise(resolve => setTimeout(resolve, 0));
    msal.acquireTokenPopup.mockRejectedValueOnce(new BrowserAuthError("user_cancelled"));
    await expect(provider.signInAgain()).rejects.toMatchObject({ name: SIGN_IN_CANCELLED });
    expect(msal.acquireTokenRedirect).not.toHaveBeenCalled();
    await provider.signInAgain();
    expect(await token).toBe("token");
  });

  it("stops asking for scopes the account was not given", async () => {
    const scopes = ["openid", "offline_access", "Mail.Read", "Calendars.Read.Shared"];
    const { msal, provider } = await setup({ config: { scopes } });
    msal.acquireTokenSilent.mockImplementation(async () => ({ accessToken: "token", scopes: ["openid", "mail.read"] }));
    await provider.getAccessToken();
    await provider.getAccessToken();
    expect(msal.acquireTokenSilent.mock.calls.map(c => c[0].scopes)).toEqual([scopes, ["openid", "offline_access", "Mail.Read"]]);
  });

  it("only uses the pinned account", async () => {
    const { msal, events, provider } = await setup();
    provider.pin("home-3");
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
    expect(events.onAccountGone).toHaveBeenCalledTimes(1);
    expect(msal.acquireTokenSilent).not.toHaveBeenCalled();
  });

  it("lets the next sign-in decide the account once the kept one was released", async () => {
    const { msal, provider, emit } = await setup({ accounts: [account, other] });
    expect(provider.hasSession()).toBe(true);
    provider.release();
    expect(provider.hasSession()).toBe(false);
    expect(provider.accountId).toBeUndefined();
    msal.setActiveAccount(other);
    emit(EventType.ACTIVE_ACCOUNT_CHANGED);
    expect(provider.accountId).toBe("home-2");
    expect(provider.hasSession()).toBe(true);
  });

  it("keeps the account of the page when another tab changes the active one", async () => {
    const { msal, provider, emit, renew } = await setup({ accounts: [account, other] });
    renew();
    msal.setActiveAccount(other);
    emit(EventType.ACTIVE_ACCOUNT_CHANGED);
    await provider.getAccessToken();
    expect(msal.acquireTokenSilent).toHaveBeenCalledWith(expect.objectContaining({ account }));
    expect(provider.accountId).toBe("home-1");
  });
});

describe("MicrosoftSession start", () => {
  it("describes the Microsoft backend from the flat config", async () => {
    const { provider } = await setup({ config: { graphBaseUrl: "https://graph.example.com/", graphVersion: "beta" } });
    expect(provider.kind).toBe("microsoft");
    expect(provider.graphBaseUrl).toBe("https://graph.example.com/");
    expect(provider.graphVersion).toBe("beta");
    expect(provider.accountPageUrl).toBe("https://myaccount.microsoft.com/");
    const own = await setup({ config: { authority: "https://login.example.com/realm" } });
    expect(own.provider.accountPageUrl).toBeNull();
  });

  it("restores the kept account", async () => {
    const { msal, provider, create } = await setup({ accounts: [account, other] });
    await provider.init();
    expect(create).toHaveBeenCalledTimes(1);
    expect(msal.handleRedirectPromise).toHaveBeenCalledTimes(1);
    expect(provider.hasSession()).toBe(true);
    expect(provider.accountId).toBe("home-1");
    expect(provider.personal).toBe(false);
    expect(provider.accounts()).toEqual([{ id: "home-2", name: "B", username: "b@example.com" }]);
  });

  it("has no session without an account", async () => {
    const { provider } = await setup({ accounts: [] });
    expect(provider.hasSession()).toBe(false);
    expect(provider.accountId).toBeUndefined();
    expect(provider.accounts()).toEqual([]);
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
  });

  it("takes the account from the response of a sign-in redirect", async () => {
    const { provider } = await setup({ accounts: [account, other], redirect: async () => ({ account: other }) });
    expect(provider.accountId).toBe("home-2");
    expect(provider.personal).toBe(true);
  });

  it("starts without a session when the response of the redirect is an error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { provider } = await setup({ accounts: [], redirect: async () => { throw new Error("access_denied"); } });
    expect(provider.hasSession()).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("fails requests before it was started", async () => {
    const provider = new MicrosoftSession(baseConfig as any, { onInteractionRequired: () => true, onAccountGone: () => undefined }, async () => ({}) as any);
    expect(provider.hasSession()).toBe(false);
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
  });
});

describe("MicrosoftSession sign-in and sign-out", () => {
  it("signs in by redirect and leaves the choice of the account to the response", async () => {
    const { msal, provider } = await setup();
    await provider.signIn();
    expect(msal.loginRedirect).toHaveBeenCalledWith({ scopes: ["Mail.Read"], prompt: "select_account" });
    expect(msal.loginPopup).not.toHaveBeenCalled();
    expect(provider.hasSession()).toBe(false);
  });

  it("signs in by popup through the blank page and works with that account", async () => {
    const { msal, provider } = await setup({ accounts: [account, other], config: { interactionType: "popup", silentRedirectUri: "https://next.example.com/blank.html" } });
    await provider.signIn();
    expect(msal.loginPopup).toHaveBeenCalledWith({ scopes: ["Mail.Read"], prompt: "select_account", redirectUri: "https://next.example.com/blank.html" });
    expect(provider.accountId).toBe("home-2");
    expect(provider.hasSession()).toBe(true);
  });

  it("reports a closed sign-in window as cancelled", async () => {
    const { msal, provider } = await setup({ config: { interactionType: "popup" } });
    msal.loginPopup.mockRejectedValueOnce(new BrowserAuthError("user_cancelled"));
    await expect(provider.signIn()).rejects.toMatchObject({ name: SIGN_IN_CANCELLED });
    msal.loginPopup.mockRejectedValueOnce(new BrowserAuthError("popup_window_error"));
    await expect(provider.signIn()).rejects.toMatchObject({ errorCode: "popup_window_error" });
  });

  it("clears the local data only when the browser leaves for the sign-out", async () => {
    const { msal, provider } = await setup();
    const clear = vi.fn();
    await provider.signOut(clear);
    expect(clear).not.toHaveBeenCalled();
    const request = msal.logoutRedirect.mock.calls[0][0];
    expect(request).toMatchObject({ account });
    request.onRedirectNavigate?.("https://login.example.com/logout");
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("reloads after a sign-out in a popup", async () => {
    watchNavigation();
    const { msal, provider } = await setup({ config: { interactionType: "popup" } });
    const clear = vi.fn();
    await provider.signOut(clear);
    expect(msal.logoutPopup).toHaveBeenCalledWith({ account });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(import.meta.env.BASE_URL);
  });

  it("keeps the session when the sign-out fails and the account is still there", async () => {
    watchNavigation();
    const { msal, provider } = await setup();
    const clear = vi.fn();
    msal.logoutRedirect.mockRejectedValueOnce(new Error("offline"));
    await expect(provider.signOut(clear)).rejects.toThrow("offline");
    expect(clear).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("finishes the sign-out when the account is already gone", async () => {
    watchNavigation();
    const { msal, provider } = await setup();
    const clear = vi.fn();
    msal.logoutRedirect.mockRejectedValueOnce(new Error("offline"));
    msal.getAccount.mockImplementation(() => null);
    await provider.signOut(clear);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(import.meta.env.BASE_URL);
  });
});

describe("MicrosoftSession accounts", () => {
  it("switches to an account that is signed in already", async () => {
    watchNavigation();
    const { msal, provider } = await setup({ accounts: [account, other] });
    const leave = vi.fn();
    await provider.switchAccount("home-2", leave);
    expect(msal.setActiveAccount).toHaveBeenCalledWith(other);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(import.meta.env.BASE_URL);
    expect(msal.loginRedirect).not.toHaveBeenCalled();
  });

  it("asks the sign-in service for another account and leaves the mailbox when the browser does", async () => {
    const { msal, provider } = await setup();
    const leave = vi.fn();
    await provider.switchAccount(undefined, leave);
    const request = msal.loginRedirect.mock.calls[0][0];
    expect(request).toMatchObject({ scopes: ["Mail.Read"], prompt: "select_account" });
    expect(leave).not.toHaveBeenCalled();
    request.onRedirectNavigate?.("https://login.example.com/authorize");
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("stays in the mailbox when the popup returns the same account", async () => {
    watchNavigation();
    const { msal, provider } = await setup({ config: { interactionType: "popup" } });
    const leave = vi.fn();
    msal.loginPopup.mockResolvedValueOnce({ account });
    await provider.switchAccount(undefined, leave);
    expect(leave).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    await provider.switchAccount(undefined, leave);
    expect(msal.setActiveAccount).toHaveBeenCalledWith(other);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(import.meta.env.BASE_URL);
  });

  it("reports the account as gone when another tab signs it out", async () => {
    const { events, provider, emit } = await setup({ accounts: [account, other] });
    const listener = vi.fn();
    provider.subscribe(listener);
    emit(EventType.ACCOUNT_REMOVED, other);
    expect(events.onAccountGone).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
    emit(EventType.ACCOUNT_REMOVED, account);
    expect(events.onAccountGone).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("tells subscribers about a sign-in in another tab and takes that session", async () => {
    const accounts: typeof account[] = [];
    const { msal, provider, emit } = await setup({ accounts });
    const listener = vi.fn();
    const unsubscribe = provider.subscribe(listener);
    emit(EventType.ACQUIRE_TOKEN_SUCCESS);
    expect(listener).not.toHaveBeenCalled();
    accounts.push(account);
    msal.setActiveAccount(account);
    emit(EventType.ACCOUNT_ADDED, account);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(provider.hasSession()).toBe(true);
    expect(provider.accountId).toBe("home-1");
    unsubscribe();
    emit(EventType.ACCOUNT_ADDED, other);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("needsSignIn", () => {
  it("is false for network and server errors", () => {
    expect(needsSignIn({ status: 401 })).toBe(true);
    expect(needsSignIn({ status: -1, code: SIGN_IN_REQUIRED })).toBe(true);
    expect(needsSignIn({ status: -1, code: "TypeError" })).toBe(false);
    expect(needsSignIn({ status: 503 })).toBe(false);
  });
});
