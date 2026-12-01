import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import store from "../../store";
import ProvideAppContext, { needsSignIn, refusedAccount, sessionOf, startSession, useAppContext } from "../AppContext";
import { BACKEND_KEY, currentSession, setCurrentSession } from "../../auth/session";
import { SIGN_IN_REQUIRED } from "../../auth/types";
import type { AuthAccount, AuthEvents } from "../../auth/types";
import { graphBaseOrigin, graphClient, initGraphClient, resetGraphClient } from "../../api/utils";
import { getUser } from "../../api/user";
import { OWNER_KEY } from "../../features/session/storage";
import { setMe } from "../../features/session/sessionSlice";

const mocks = vi.hoisted(() => {
  class FakeSession {
    graphVersion = "v1.0";
    personal = false;
    accountPageUrl = null;
    accountId?: string;
    signedIn = false;
    // What a sign-in leads to. Nothing: the browser left for the sign-in service.
    signsIn?: string;
    others: { id: string; name?: string; username?: string }[] = [];
    listeners = new Set<() => void>();
    init = vi.fn(async () => undefined);
    signIn = vi.fn(async () => {
      if (!this.signsIn) return;
      this.accountId = this.signsIn;
      this.signedIn = true;
    });
    signInAgain = vi.fn(async () => undefined);
    signOut = vi.fn(async (clear: () => void) => { clear(); });
    getAccessToken = vi.fn(async () => "token");
    switchAccount?: (id?: string, leave?: () => void) => Promise<void>;
    release = vi.fn<(refused?: boolean) => void>();

    constructor(public kind: string, public graphBaseUrl: string, public events: { onInteractionRequired: () => boolean; onAccountGone: () => void }) {}

    hasSession() {
      return this.signedIn;
    }

    accounts() {
      return this.others;
    }

    subscribe(listener: () => void) {
      this.listeners.add(listener);
      return () => { this.listeners.delete(listener); };
    }

    notify() {
      this.listeners.forEach(listener => listener());
    }

    reset() {
      this.accountId = undefined;
      this.signedIn = false;
      this.signsIn = undefined;
      this.others = [];
      this.switchAccount = undefined;
      [this.init, this.signIn, this.signInAgain, this.signOut, this.release].forEach(mock => mock.mockClear());
    }
  }
  const config = { backends: ["microsoft"], interactionType: "redirect" };
  return { FakeSession, config };
});

// Prints every action otherwise
vi.mock("redux-logger", () => ({ default: () => (next: (action: unknown) => unknown) => (action: unknown) => next(action) }));

vi.mock("../authProvider", () => ({
  MicrosoftSession: class extends mocks.FakeSession {
    constructor(_config: unknown, events: AuthEvents) {
      super("microsoft", "https://graph.microsoft.com/", events);
    }
  },
}));

vi.mock("../../auth/grommunioProvider", () => ({
  GrommunioSession: class extends mocks.FakeSession {
    constructor(_config: unknown, events: AuthEvents) {
      super("grommunio", "https://mail.example.com/", events);
    }
  },
}));

vi.mock("../../config", async importOriginal => ({
  ...await importOriginal<typeof import("../../config")>(),
  default: () => mocks.config,
}));

vi.mock("../../api/user", async importOriginal => ({
  ...await importOriginal<typeof import("../../api/user")>(),
  getUser: vi.fn(),
}));

type Fake = InstanceType<typeof mocks.FakeSession>;
const fake = (kind: "microsoft" | "grommunio") => sessionOf(kind) as unknown as Fake;
const loadsUser = vi.mocked(getUser);
const assign = vi.fn();
const reload = vi.fn();

const wrapper = ({ children }: { children: ReactNode }) => (
  <Provider store={store}>
    <ProvideAppContext>{children}</ProvideAppContext>
  </Provider>
);

const mount = () => renderHook(() => useAppContext(), { wrapper });

async function signedIn(kind: "microsoft" | "grommunio", accountId: string) {
  const session = fake(kind);
  session.accountId = accountId;
  session.signedIn = true;
  await startSession(kind);
  return session;
}

beforeEach(() => {
  mocks.config.backends = ["microsoft"];
  mocks.config.interactionType = "redirect";
  fake("microsoft").reset();
  fake("grommunio").reset();
  setCurrentSession(undefined);
  resetGraphClient();
  window.localStorage.clear();
  window.sessionStorage.clear();
  store.dispatch(setMe(null));
  loadsUser.mockReset();
  loadsUser.mockResolvedValue({ displayName: "A", mail: "a@example.com" });
  assign.mockClear();
  reload.mockClear();
  vi.stubGlobal("location", { ...window.location, href: window.location.href, assign, reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("needsSignIn", () => {
  it("takes a 403 as an expired session only from Microsoft", () => {
    expect(needsSignIn({ status: 403 })).toBe(true);
    expect(needsSignIn({ status: 403 }, "microsoft")).toBe(true);
    expect(needsSignIn({ status: 403 }, "grommunio")).toBe(false);
  });

  it("takes a 401 and a missing session from every backend", () => {
    expect(needsSignIn({ status: 401 }, "grommunio")).toBe(true);
    expect(needsSignIn({ status: -1, code: SIGN_IN_REQUIRED }, "grommunio")).toBe(true);
    expect(needsSignIn({ status: 503 }, "grommunio")).toBe(false);
    expect(needsSignIn({ status: -1, code: "TypeError" }, "grommunio")).toBe(false);
  });
});

describe("startSession", () => {
  it("initialises the backend and makes it the current one", async () => {
    const session = await startSession("microsoft");
    expect(fake("microsoft").init).toHaveBeenCalledTimes(1);
    expect(currentSession()).toBe(session);
    expect(session.kind).toBe("microsoft");
  });

  it("does not make a backend current that could not be initialised", async () => {
    fake("grommunio").init.mockRejectedValueOnce(new Error("down"));
    await expect(startSession("grommunio")).rejects.toThrow("down");
    expect(currentSession()).toBeUndefined();
  });

  it("drops the Graph client of the other backend", async () => {
    const microsoft = await startSession("microsoft");
    const client = initGraphClient(microsoft);
    await startSession("microsoft");
    expect(graphClient).toBe(client);
    await startSession("grommunio");
    expect(graphClient).toBeUndefined();
    expect(graphBaseOrigin()).toBeUndefined();
  });

  it("lets only the current backend ask to sign in again or leave the page", async () => {
    await startSession("grommunio");
    store.dispatch(setMe({ id: "1" }));
    expect(fake("microsoft").events.onInteractionRequired()).toBe(false);
    expect(store.getState().session.expired).toBe(false);
    fake("microsoft").events.onAccountGone();
    expect(assign).not.toHaveBeenCalled();

    expect(fake("grommunio").events.onInteractionRequired()).toBe(true);
    expect(store.getState().session.expired).toBe(true);
    fake("grommunio").events.onAccountGone();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("asks nobody while signed out", async () => {
    await startSession("microsoft");
    expect(fake("microsoft").events.onInteractionRequired()).toBe(false);
  });
});

describe("ProvideAppContext", () => {
  it("shows the sign-in page when no backend has been chosen", async () => {
    mocks.config.backends = ["grommunio", "microsoft"];
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.backend).toBeUndefined();
    expect(result.current.otherAccounts).toEqual([]);
    expect(loadsUser).not.toHaveBeenCalled();
  });

  it("restores the session the backend kept", async () => {
    const session = await signedIn("microsoft", "home-1");
    const { result } = mount();
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.backend).toBe("microsoft");
    expect(result.current.authProvider).toBe(session);
    expect(result.current.user?.email).toBe("a@example.com");
    expect(store.getState().session.authenticated).toBe(true);
    expect(graphBaseOrigin()).toBe("https://graph.microsoft.com");
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("home-1");
  });

  it("signs in to the chosen backend and remembers it", async () => {
    mocks.config.backends = ["grommunio", "microsoft"];
    mocks.config.interactionType = "popup";
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    fake("grommunio").signsIn = "grommunio:mail.example.com:sub";
    await act(() => result.current.signIn({ kind: "grommunio" }));
    expect(fake("grommunio").signIn).toHaveBeenCalledTimes(1);
    expect(fake("microsoft").signIn).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(BACKEND_KEY)).toBe("grommunio");
    expect(currentSession()?.kind).toBe("grommunio");
    expect(result.current.backend).toBe("grommunio");
    expect(result.current.user?.displayName).toBe("A");
    expect(graphBaseOrigin()).toBe("https://mail.example.com");
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("grommunio:mail.example.com:sub");
  });

  it("loads nothing when the sign-in leaves the page", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.signIn());
    expect(fake("microsoft").signIn).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(BACKEND_KEY)).toBe("microsoft");
    expect(loadsUser).not.toHaveBeenCalled();
    expect(result.current.user).toBeUndefined();
  });

  it("prepares every backend when the sign-in opens a popup", async () => {
    mocks.config.backends = ["grommunio", "microsoft"];
    mocks.config.interactionType = "popup";
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(fake("microsoft").init).toHaveBeenCalled());
    expect(fake("grommunio").init).toHaveBeenCalled();
    expect(currentSession()).toBeUndefined();
  });

  it("shows the sign-in page after a 403 from Microsoft", async () => {
    await signedIn("microsoft", "home-1");
    loadsUser.mockRejectedValue({ status: 403 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.unreachable).toBe(false);
    expect(result.current.user).toBeUndefined();
    expect(fake("microsoft").release).toHaveBeenCalledTimes(1);
  });

  it("releases the kept account when the user gives up waiting for the server", async () => {
    const session = await signedIn("microsoft", "home-1");
    loadsUser.mockRejectedValue({ status: 503 });
    const { result } = mount();
    await waitFor(() => expect(result.current.unreachable).toBe(true));
    expect(session.release).not.toHaveBeenCalled();
    act(() => result.current.cancelRestore());
    expect(session.release).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);
  });

  it("keeps the session after a 403 from a grommunio server", async () => {
    await signedIn("grommunio", "grommunio:mail.example.com:sub");
    loadsUser.mockRejectedValue({ status: 403 });
    const { result, unmount } = mount();
    await waitFor(() => expect(result.current.unreachable).toBe(true));
    expect(result.current.loading).toBe(true);
    unmount();
  });

  it("shows the sign-in page after a 401 from a grommunio server", async () => {
    await signedIn("grommunio", "grommunio:mail.example.com:sub");
    loadsUser.mockRejectedValue({ status: 401 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.unreachable).toBe(false);
  });

  it("says why when a grommunio server refuses the account and lets it go", async () => {
    const session = await signedIn("grommunio", "grommunio:mail.example.com:sub");
    loadsUser.mockRejectedValue({ status: 401 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(session.release).toHaveBeenCalledTimes(1);
    expect(session.release).toHaveBeenCalledWith(true);
    expect(result.current.error?.message).toMatch(/did not accept this account/);
  });

  it("does not call a grommunio account refused when the user gives up waiting", async () => {
    const session = await signedIn("grommunio", "grommunio:mail.example.com:sub");
    loadsUser.mockRejectedValue({ status: 503 });
    const { result } = mount();
    await waitFor(() => expect(result.current.unreachable).toBe(true));
    act(() => result.current.cancelRestore());
    expect(result.current.loading).toBe(false);
    expect(session.release.mock.calls.every(args => args[0] !== true)).toBe(true);
  });

  it("gives no reason for a session that only ran out", async () => {
    const session = await signedIn("grommunio", "grommunio:mail.example.com:sub");
    loadsUser.mockRejectedValue({ code: SIGN_IN_REQUIRED });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(session.release.mock.calls.every(args => args[0] !== true)).toBe(true);
    expect(result.current.error).toBeUndefined();
    expect(refusedAccount({ status: 401 }, "microsoft")).toBe(false);
    expect(refusedAccount({ status: 403 }, "grommunio")).toBe(false);
  });

  it("lets an account go that the server refuses right after a popup sign-in", async () => {
    mocks.config.backends = ["grommunio"];
    mocks.config.interactionType = "popup";
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    fake("grommunio").signsIn = "grommunio:mail.example.com:sub";
    loadsUser.mockRejectedValue({ status: 401 });
    let failure: Error | undefined;
    await act(() => result.current.signIn({ kind: "grommunio" }).catch(err => { failure = err; }));
    expect(failure?.message).toMatch(/did not accept this account/);
    expect(fake("grommunio").release).toHaveBeenCalledTimes(1);
    expect(fake("grommunio").release).toHaveBeenCalledWith(true);
    expect(result.current.user).toBeUndefined();
  });

  it("starts over when the device still holds the data of another account", async () => {
    window.localStorage.setItem(OWNER_KEY, "home-1");
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    await signedIn("grommunio", "grommunio:mail.example.com:sub");
    mount();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBeNull();
    expect(window.localStorage.getItem(OWNER_KEY)).toBe("grommunio:mail.example.com:sub");
    expect(loadsUser).not.toHaveBeenCalled();
  });

  it("keeps what a Microsoft account stored before owners were recorded", async () => {
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    await signedIn("microsoft", "home-1");
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(reload).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBe("[\"a\"]");
  });

  it("clears the mailbox data and the Graph client at sign-out", async () => {
    const session = await signedIn("grommunio", "grommunio:mail.example.com:sub");
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    window.localStorage.setItem("mail.prefs", JSON.stringify({ density: "compact" }));
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    await act(() => result.current.signOut());
    expect(session.signOut).toHaveBeenCalledTimes(1);
    expect(graphClient).toBeUndefined();
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBeNull();
    expect(window.localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(window.localStorage.getItem("prefs.grommunio:mail.example.com:sub")).not.toBeNull();
    expect(window.localStorage.getItem(BACKEND_KEY)).toBeNull();
  });

  it("hands the cleanup to a backend that can switch accounts", async () => {
    const session = await signedIn("microsoft", "home-1");
    const switched = vi.fn(async (_id?: string, leave?: () => void) => { leave?.(); });
    session.switchAccount = switched;
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    window.localStorage.setItem("mail.favoriteFolders", "[\"a\"]");
    await act(() => result.current.switchAccount("home-2"));
    expect(switched.mock.calls[0][0]).toBe("home-2");
    expect(window.localStorage.getItem("mail.favoriteFolders")).toBeNull();
  });

  it("has no account to switch to on a backend with one session", async () => {
    await signedIn("grommunio", "grommunio:mail.example.com:sub");
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await expect(result.current.switchAccount()).resolves.toBeUndefined();
    expect(result.current.otherAccounts).toEqual([]);
  });

  it("follows the accounts the session reports", async () => {
    const session = await signedIn("microsoft", "home-1");
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const other: AuthAccount = { id: "home-2", name: "B", username: "b@example.com" };
    session.others = [other];
    act(() => session.notify());
    expect(result.current.otherAccounts).toEqual([other]);
  });

  it("restores a session another tab signed in to", async () => {
    await startSession("microsoft");
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeUndefined();
    const session = fake("microsoft");
    session.accountId = "home-1";
    session.signedIn = true;
    act(() => session.notify());
    await waitFor(() => expect(result.current.user?.email).toBe("a@example.com"));
  });
});
