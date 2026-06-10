import { describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED, SignInCancelledError, isSignInCancelled } from "../types";
import { SignInWaiter } from "../waiter";

class Expired extends Error {}

class TestSession extends SignInWaiter {
  expired = true;
  failure?: Error;
  silent = vi.fn();

  protected async acquireSilently() {
    this.silent();
    if (this.failure) throw this.failure;
    if (this.expired) throw new Expired("expired");
    return "token";
  }

  protected needsInteraction(err: unknown) {
    return err instanceof Expired;
  }

  signInAgain() {
    this.expired = false;
    this.signedInAgain();
  }

  get isWaiting() {
    return this.waiting;
  }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(canAsk = true) {
  const events = { onInteractionRequired: vi.fn(() => canAsk), onAccountGone: vi.fn() };
  return { events, session: new TestSession(events) };
}

describe("SignInWaiter", () => {
  it("hands out the token without asking while the session is valid", async () => {
    const { events, session } = setup();
    session.expired = false;
    expect(await session.getAccessToken()).toBe("token");
    expect(events.onInteractionRequired).not.toHaveBeenCalled();
    expect(session.isWaiting).toBe(false);
  });

  it("asks once and lets every request wait for the sign-in", async () => {
    const { events, session } = setup();
    const tokens = Promise.all([session.getAccessToken(), session.getAccessToken(), session.getAccessToken()]);
    await tick();
    expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
    expect(session.isWaiting).toBe(true);
    session.signInAgain();
    expect(await tokens).toEqual(["token", "token", "token"]);
    expect(session.isWaiting).toBe(false);
  });

  it("lets a request that starts during the wait join it", async () => {
    const { events, session } = setup();
    const first = session.getAccessToken();
    await tick();
    const calls = session.silent.mock.calls.length;
    const second = session.getAccessToken();
    await tick();
    expect(session.silent).toHaveBeenCalledTimes(calls);
    session.signInAgain();
    expect(await Promise.all([first, second])).toEqual(["token", "token"]);
    expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
  });

  it("fails the request when nobody can be asked", async () => {
    const { session } = setup(false);
    await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED, message: "expired" });
    expect(session.isWaiting).toBe(false);
  });

  it("passes other errors to the request", async () => {
    const { events, session } = setup();
    session.failure = new Error("offline");
    await expect(session.getAccessToken()).rejects.toThrow("offline");
    expect(events.onInteractionRequired).not.toHaveBeenCalled();
  });

  it("asks again when the session expires a second time", async () => {
    const { events, session } = setup();
    const first = session.getAccessToken();
    await tick();
    session.signInAgain();
    await first;
    session.expired = true;
    const second = session.getAccessToken();
    await tick();
    expect(events.onInteractionRequired).toHaveBeenCalledTimes(2);
    session.signInAgain();
    expect(await second).toBe("token");
  });

  it("keeps waiting when the sign-in did not bring the session back", async () => {
    const { events, session } = setup();
    const token = session.getAccessToken();
    await tick();
    session.expired = true;
    (session as any).signedInAgain();
    await tick();
    expect(events.onInteractionRequired).toHaveBeenCalledTimes(2);
    session.signInAgain();
    expect(await token).toBe("token");
  });
});

describe("isSignInCancelled", () => {
  it("tells a cancelled sign-in from a failed one", () => {
    expect(isSignInCancelled(new SignInCancelledError())).toBe(true);
    expect(isSignInCancelled(new Error("failed"))).toBe(false);
    expect(isSignInCancelled(undefined)).toBe(false);
  });
});
