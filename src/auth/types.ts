// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import type { AuthenticationProvider } from "@microsoft/microsoft-graph-client";
import type { BackendKind } from "../config";

export type { BackendKind };

// Ends up as ApiError.code
export const SIGN_IN_REQUIRED = "SignInRequired";

export class SignInRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = SIGN_IN_REQUIRED;
  }
}

export const SIGN_IN_CANCELLED = "SignInCancelled";

// The user closed the sign-in window or went back, nothing to report
export class SignInCancelledError extends Error {
  constructor(message = "Sign-in was cancelled") {
    super(message);
    this.name = SIGN_IN_CANCELLED;
  }
}

export const isSignInCancelled = (err: unknown) => err instanceof Error && err.name === SIGN_IN_CANCELLED;

export type AuthEvents = {
  // Silent renewal failed. Return false when nobody can be asked to sign in
  // again, the request then fails instead of waiting.
  onInteractionRequired: () => boolean;
  // The account this tab works with was signed out elsewhere
  onAccountGone: () => void;
};

export type AuthAccount = {
  id: string;
  name?: string;
  username?: string;
};

export type SignInOptions = {
  kind: BackendKind;
};

// One signed-in backend. The Graph client takes its tokens and its server from here.
export interface SessionProvider extends AuthenticationProvider {
  readonly kind: BackendKind;
  // with trailing slash
  readonly graphBaseUrl: string;
  readonly graphVersion: string;
  // Stable per backend and account, keys the data kept on the device
  readonly accountId?: string;
  // Consumer mailbox without an organisation behind it
  readonly personal: boolean;
  readonly accountPageUrl: string | null;
  // Takes the response of a sign-in redirect and restores a kept session
  init(): Promise<void>;
  hasSession(): boolean;
  // May navigate away
  signIn(): Promise<void>;
  // Call from a click handler, browsers block the popup otherwise
  signInAgain(): Promise<void>;
  // clear runs once the local session is gone and before the page is left
  signOut(clear: () => void): Promise<void>;
  // Other accounts that can be switched to, empty for a single session
  accounts(): AuthAccount[];
  // leave runs once it is certain that this mailbox is left, before the page is
  switchAccount?(id?: string, leave?: () => void): Promise<void>;
  // The kept account was of no use: the next sign-in, here or in another tab, decides who it is
  // refused: the server turned the account itself down
  release?(refused?: boolean): void;
  // Sign-out in another tab and account changes. Returns the unsubscribe.
  subscribe(listener: () => void): () => void;
}
