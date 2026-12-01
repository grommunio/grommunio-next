// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { SignInRequiredError } from "./types";
import type { AuthEvents } from "./types";

// One dialog asks to sign in again, every request waits for it
export abstract class SignInWaiter {
  private signedIn?: Promise<void>;
  private resume?: () => void;

  constructor(protected events: AuthEvents) {}

  // A token without asking the user, from the cache or by renewal
  protected abstract acquireSilently(): Promise<string>;

  // True when only the user can get the session back, other errors go to the request
  protected abstract needsInteraction(err: unknown): boolean;

  async getAccessToken(): Promise<string> {
    for (;;) {
      // All requests wait for the one sign-in instead of starting their own
      if (this.signedIn) await this.signedIn;
      try {
        return await this.acquireSilently();
      } catch (err) {
        if (!this.needsInteraction(err)) throw err;
        if (!this.signedIn) {
          if (!this.events.onInteractionRequired()) throw new SignInRequiredError(err instanceof Error ? err.message : String(err));
          this.signedIn = new Promise(resolve => { this.resume = resolve; });
        }
      }
    }
  }

  protected get waiting() {
    return Boolean(this.signedIn);
  }

  // The session is back, the waiting requests ask for their token again
  protected signedInAgain() {
    this.resume?.();
    this.signedIn = this.resume = undefined;
  }
}
