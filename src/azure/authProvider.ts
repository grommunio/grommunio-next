// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { BrowserAuthError, InteractionRequiredAuthError, PublicClientApplication } from "@azure/msal-browser";
import type { AccountInfo } from "@azure/msal-browser";
import type { AuthenticationProvider } from "@microsoft/microsoft-graph-client";
import type { AppConfig } from "../config";

// Ends up as ApiError.code
export const SIGN_IN_REQUIRED = "SignInRequired";

export class SignInRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = SIGN_IN_REQUIRED;
  }
}

export type AuthEvents = {
  // Silent renewal failed. Return false when nobody can be asked to sign in
  // again, the request then fails instead of waiting.
  onInteractionRequired: () => boolean;
  // The account this tab works with was signed out elsewhere
  onAccountGone: () => void;
};

const POPUP_BLOCKED = ["popup_window_error", "empty_window_error"];

// Own provider instead of the Graph SDK one, so the IdP can be swapped later
export class MsalAuthenticationProvider implements AuthenticationProvider {
  private homeAccountId?: string;
  private signedIn?: Promise<void>;
  private resume?: () => void;

  constructor(private msal: PublicClientApplication, private config: AppConfig, private events: AuthEvents) {}

  // Tabs share the MSAL cache, so the active account can change under a
  // loaded mailbox. Tokens are only ever requested for the pinned account.
  pin(homeAccountId?: string) {
    this.homeAccountId = homeAccountId;
  }

  get pinnedAccountId() {
    return this.homeAccountId;
  }

  private account(): AccountInfo {
    if (this.homeAccountId) {
      const pinned = this.msal.getAccount({ homeAccountId: this.homeAccountId });
      if (!pinned) {
        this.events.onAccountGone();
        throw new SignInRequiredError("The account has been signed out");
      }
      return pinned;
    }
    const account = this.msal.getActiveAccount() || this.msal.getAllAccounts()[0];
    if (!account) {
      throw new SignInRequiredError("No signed-in account");
    }
    return account;
  }

  // Only when configured: an unregistered redirect URI is rejected by the sign-in service
  private get frameRedirect() {
    return this.config.silentRedirectUri ? { redirectUri: this.config.silentRedirectUri } : {};
  }

  async getAccessToken(): Promise<string> {
    for (;;) {
      // All requests wait for the one sign-in instead of starting their own
      if (this.signedIn) await this.signedIn;
      try {
        const result = await this.msal.acquireTokenSilent({ scopes: this.config.scopes, account: this.account(), ...this.frameRedirect });
        return result.accessToken;
      } catch (err) {
        if (!(err instanceof InteractionRequiredAuthError)) throw err;
        if (!this.signedIn) {
          if (!this.events.onInteractionRequired()) throw new SignInRequiredError(err.message);
          this.signedIn = new Promise(resolve => { this.resume = resolve; });
        }
      }
    }
  }

  // Call from a click handler, browsers block the popup otherwise
  async signInAgain(): Promise<void> {
    const request = { scopes: this.config.scopes, account: this.account() };
    try {
      // A popup keeps the page and whatever is being edited on it
      await this.msal.acquireTokenPopup({ ...request, ...this.frameRedirect });
    } catch (err) {
      if (!(err instanceof BrowserAuthError) || !POPUP_BLOCKED.includes(err.errorCode)) throw err;
      await this.msal.acquireTokenRedirect({ ...request, redirectStartPage: window.location.href });
      // Navigates away
      return new Promise(() => undefined);
    }
    this.resume?.();
    this.signedIn = this.resume = undefined;
  }
}
