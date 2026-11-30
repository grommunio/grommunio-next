import { describe, expect, it, vi } from "vitest";
import { BrowserAuthError, InteractionRequiredAuthError } from "@azure/msal-browser";
import { MsalAuthenticationProvider, SIGN_IN_REQUIRED } from "../authProvider";
import { needsSignIn } from "../AppContext";

const account = { homeAccountId: "home-1", username: "a@example.com" };
const config = { scopes: ["Mail.Read"], interactionType: "redirect" } as any;

function setup(canAsk = true) {
  let expired = true;
  const msal = {
    getActiveAccount: vi.fn(() => account),
    getAllAccounts: vi.fn(() => [account]),
    getAccount: vi.fn(({ homeAccountId }: { homeAccountId: string }) => homeAccountId === account.homeAccountId ? account : null),
    acquireTokenSilent: vi.fn(async () => {
      if (expired) throw new InteractionRequiredAuthError("interaction_required", "expired");
      return { accessToken: "token" };
    }),
    acquireTokenPopup: vi.fn(async () => { expired = false; return { accessToken: "token" }; }),
    acquireTokenRedirect: vi.fn(async () => undefined),
  };
  const events = { onInteractionRequired: vi.fn(() => canAsk), onAccountGone: vi.fn() };
  return { msal, events, provider: new MsalAuthenticationProvider(msal as any, config, events) };
}

describe("MsalAuthenticationProvider", () => {
  it("asks once and lets every request wait for the sign-in", async () => {
    const { msal, events, provider } = setup();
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
    const { provider } = setup(false);
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
  });

  it("falls back to a redirect back to the current page when the popup is blocked", async () => {
    const { msal, provider } = setup();
    msal.acquireTokenPopup.mockRejectedValueOnce(new BrowserAuthError("popup_window_error"));
    provider.signInAgain();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(msal.acquireTokenRedirect).toHaveBeenCalledWith(expect.objectContaining({ account, redirectStartPage: window.location.href }));
  });

  it("stops asking for scopes the account was not given", async () => {
    const msal = {
      getActiveAccount: vi.fn(() => account),
      getAllAccounts: vi.fn(() => [account]),
      acquireTokenSilent: vi.fn(async (request: { scopes: string[] }) => ({ accessToken: "token", scopes: ["openid", "mail.read"], asked: request.scopes.length })),
    };
    const scopes = ["openid", "offline_access", "Mail.Read", "Calendars.Read.Shared"];
    const provider = new MsalAuthenticationProvider(msal as any, { scopes } as any, { onInteractionRequired: () => true, onAccountGone: () => undefined });
    await provider.getAccessToken();
    await provider.getAccessToken();
    expect(msal.acquireTokenSilent.mock.calls.map(c => c[0].scopes)).toEqual([scopes, ["openid", "offline_access", "Mail.Read"]]);
  });

  it("only uses the pinned account", async () => {
    const { msal, events, provider } = setup();
    provider.pin("home-2");
    await expect(provider.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
    expect(events.onAccountGone).toHaveBeenCalledTimes(1);
    expect(msal.acquireTokenSilent).not.toHaveBeenCalled();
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
