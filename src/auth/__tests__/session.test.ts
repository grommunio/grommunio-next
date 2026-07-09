import { afterEach, describe, expect, it, vi } from "vitest";
import { clearUserStorage, isUserStorageKey } from "../../features/session/storage";
import { BACKEND_KEY, currentSession, forgetBackend, rememberBackend, setCurrentSession, storedBackend } from "../session";
import type { SessionProvider } from "../types";

describe("stored backend", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("is empty before the first sign-in", () => {
    expect(storedBackend()).toBeNull();
  });

  it("remembers and forgets the choice", () => {
    rememberBackend("grommunio");
    expect(window.localStorage.getItem("auth.backend")).toBe("grommunio");
    expect(storedBackend()).toBe("grommunio");
    rememberBackend("microsoft");
    expect(storedBackend()).toBe("microsoft");
    forgetBackend();
    expect(storedBackend()).toBeNull();
  });

  it("ignores a value that names no backend", () => {
    for (const value of ["", "google", "Microsoft", "{\"kind\":\"grommunio\"}", "__proto__"]) {
      window.localStorage.setItem(BACKEND_KEY, value);
      expect(storedBackend()).toBeNull();
    }
  });

  it("ignores a backend the deployment does not offer", () => {
    rememberBackend("grommunio");
    expect(storedBackend(["microsoft"])).toBeNull();
    expect(storedBackend(["grommunio", "microsoft"])).toBe("grommunio");
  });

  it("keeps the choice of the tab when another tab signs in to the other backend", () => {
    rememberBackend("grommunio");
    window.localStorage.setItem(BACKEND_KEY, "microsoft");
    expect(storedBackend()).toBe("grommunio");
    expect(storedBackend(["microsoft"])).toBe("microsoft");
  });

  it("starts a new tab with the last choice on the device", () => {
    rememberBackend("grommunio");
    window.sessionStorage.clear();
    expect(storedBackend()).toBe("grommunio");
    window.sessionStorage.setItem(BACKEND_KEY, "google");
    expect(storedBackend()).toBe("grommunio");
  });

  it("survives clearing the data of the account", () => {
    rememberBackend("grommunio");
    window.localStorage.setItem("mail.prefs", "{}");
    expect(isUserStorageKey(BACKEND_KEY)).toBe(false);
    clearUserStorage("account-1");
    expect(window.localStorage.getItem("mail.prefs")).toBeNull();
    expect(storedBackend()).toBe("grommunio");
  });

  it("works without a usable browser storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => rememberBackend("grommunio")).not.toThrow();
    expect(storedBackend()).toBeNull();
    expect(() => forgetBackend()).not.toThrow();
  });
});

describe("currentSession", () => {
  afterEach(() => setCurrentSession());

  it("is undefined until a provider is set and after it is dropped", () => {
    expect(currentSession()).toBeUndefined();
    const provider = { kind: "grommunio", personal: false } as SessionProvider;
    setCurrentSession(provider);
    expect(currentSession()).toBe(provider);
    setCurrentSession();
    expect(currentSession()).toBeUndefined();
  });
});
