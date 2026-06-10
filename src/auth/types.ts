// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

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
