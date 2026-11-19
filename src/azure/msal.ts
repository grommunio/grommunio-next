// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { EventType, PublicClientApplication } from "@azure/msal-browser";
import type { AuthenticationResult, EventMessage } from "@azure/msal-browser";
import type { AppConfig } from "../config";

let instance: PublicClientApplication | undefined;

// Call once before rendering
export async function createMsalInstance(config: AppConfig): Promise<PublicClientApplication> {
  const app = new PublicClientApplication({
    auth: {
      clientId: config.appId,
      authority: config.authority,
      redirectUri: config.redirectUri,
      postLogoutRedirectUri: config.redirectUri,
      navigateToLoginRequestUrl: true,
    },
    cache: {
      // localStorage keeps the session across tabs and browser restarts
      cacheLocation: "localStorage",
      storeAuthStateInCookie: false,
    },
  });

  // msal-browser 3 requires explicit initialisation before any other call
  await app.initialize();

  // Keep the persisted choice, it is shared with the other tabs
  const accounts = app.getAllAccounts();
  if (!app.getActiveAccount() && accounts.length > 0) {
    app.setActiveAccount(accounts[0]);
  }

  // Raises ACCOUNT_ADDED / ACCOUNT_REMOVED when another tab signs in or out
  app.enableAccountStorageEvents();

  app.addEventCallback((event: EventMessage) => {
    if (event.eventType === EventType.LOGIN_SUCCESS && event.payload) {
      const result = event.payload as AuthenticationResult;
      app.setActiveAccount(result.account);
    }
  });

  instance = app;
  return app;
}

// The tenant every personal Microsoft account signs in to
export const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

// Personal mailboxes belong to no organization
export function isPersonalAccount(): boolean {
  return instance?.getActiveAccount()?.tenantId === CONSUMER_TENANT;
}

export function getMsalInstance(): PublicClientApplication {
  if (!instance) {
    throw new Error("MSAL has not been initialised");
  }
  return instance;
}
