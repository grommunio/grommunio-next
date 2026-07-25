// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import store from "../../store";
import Login, { isMisconfigured } from "../Login";
import { SignInCancelledError } from "../../auth/types";
import type { AppConfig, BackendKind } from "../../config";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  app: {} as Record<string, unknown>,
}));

vi.mock("../../config", () => ({ default: () => mocks.config }));
vi.mock("../../azure/AppContext", () => ({ useAppContext: () => mocks.app }));

const grommunio = { authority: "https://mail.example.com/auth", clientId: "next", scopes: ["openid"], graphBaseUrl: "https://mail.example.com/" };

const signIn = vi.fn<(opts?: { kind: BackendKind }) => Promise<void>>(async () => undefined);

const setup = (config: Partial<AppConfig>, app: Record<string, unknown> = {}) => {
  mocks.config = { backends: ["microsoft"], appId: "app", ...config };
  mocks.app = { signIn, clearError: vi.fn(), ...app };
  return render(<Provider store={store}><Login /></Provider>);
};

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("Login", () => {
  beforeEach(() => {
    signIn.mockReset();
    signIn.mockResolvedValue(undefined);
  });

  it("offers grommunio and Microsoft in the configured order", () => {
    setup({ backends: ["grommunio", "microsoft"], grommunio });
    const labels = screen.getAllByRole("button", { name: /^Sign in with/ }).map(b => b.textContent);
    expect(labels).toEqual(["Sign in with grommunio", "Sign in with Microsoft"]);
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("signs in to the backend that was chosen", async () => {
    setup({ backends: ["grommunio", "microsoft"], grommunio });
    fireEvent.click(button("Sign in with grommunio"));
    await waitFor(() => expect(button("Sign in with grommunio").disabled).toBe(false));
    fireEvent.click(button("Sign in with Microsoft"));
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2));
    expect(signIn.mock.calls.map(call => call[0])).toEqual([{ kind: "grommunio" }, { kind: "microsoft" }]);
  });

  it("shows one plain button for a configuration with Microsoft only", async () => {
    setup({});
    expect(screen.queryByRole("button", { name: /^Sign in with/ })).toBeNull();
    fireEvent.click(button("Sign in"));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith({ kind: "microsoft" }));
  });

  it("shows one plain button when only grommunio is enabled", async () => {
    setup({ backends: ["grommunio"], appId: "", grommunio });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(button("Sign in"));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith({ kind: "grommunio" }));
  });

  it("blocks only the backend that is not configured", () => {
    setup({ backends: ["grommunio", "microsoft"], appId: "YOUR_APP_ID", grommunio });
    expect(screen.getByRole("alert").textContent).toContain("Microsoft sign-in is not configured");
    expect(button("Sign in with Microsoft").disabled).toBe(true);
    expect(button("Sign in with grommunio").disabled).toBe(false);
  });

  it("keeps the old warning for an unconfigured Microsoft-only deployment", () => {
    setup({ appId: "" });
    expect(screen.getByRole("alert").textContent).toBe("The application is not configured yet: set appId in config.json.");
    expect(button("Sign in").disabled).toBe(true);
  });

  it("checks each backend by its own client registration", () => {
    const config = { appId: "YOUR_APP_ID", grommunio } as AppConfig;
    expect(isMisconfigured(config, "microsoft")).toBe(true);
    expect(isMisconfigured(config, "grommunio")).toBe(false);
    expect(isMisconfigured({ appId: "app" } as AppConfig, "microsoft")).toBe(false);
    expect(isMisconfigured({ appId: "app" } as AppConfig, "grommunio")).toBe(true);
    expect(isMisconfigured({ appId: "app", grommunio: { ...grommunio, clientId: "" } } as AppConfig, "grommunio")).toBe(true);
  });

  it("stays quiet when the sign-in window was closed", async () => {
    signIn.mockRejectedValueOnce(new SignInCancelledError());
    setup({ backends: ["grommunio", "microsoft"], grommunio });
    fireEvent.click(button("Sign in with Microsoft"));
    await waitFor(() => expect(button("Sign in with Microsoft").disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports any other failure of either backend", async () => {
    signIn.mockRejectedValueOnce(new Error("The window was closed by the server"));
    setup({ backends: ["grommunio", "microsoft"], grommunio });
    fireEvent.click(button("Sign in with grommunio"));
    expect((await screen.findByRole("alert")).textContent).toContain("The window was closed by the server");
  });

  it("reports why the sign-in that led back to the page failed", async () => {
    const takeSignInError = vi.fn().mockReturnValueOnce(new Error("The server refused the sign-in")).mockReturnValue(undefined);
    setup({ backends: ["grommunio"], grommunio }, { authProvider: { takeSignInError } });
    expect((await screen.findByRole("alert")).textContent).toContain("The server refused the sign-in");
  });

  it("offers the sign-out only while an account is held that the server refused", async () => {
    const signOut = vi.fn(async () => undefined);
    const view = setup({ backends: ["grommunio"], grommunio }, { authProvider: { released: false }, signOut });
    expect(screen.queryByRole("button", { name: "Sign out and use another account" })).toBeNull();
    view.unmount();
    setup({ backends: ["grommunio"], grommunio }, { authProvider: { released: true }, signOut });
    fireEvent.click(button("Sign out and use another account"));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it("reports a sign-out the identity provider could not be reached for", async () => {
    const signOut = vi.fn(async () => { throw new Error("The identity provider is not reachable"); });
    setup({ backends: ["grommunio"], grommunio }, { authProvider: { released: true }, signOut });
    fireEvent.click(button("Sign out and use another account"));
    expect((await screen.findByRole("alert")).textContent).toContain("not reachable");
  });

  it("does not report a sign-in the user went back from", () => {
    const takeSignInError = vi.fn().mockReturnValueOnce(new SignInCancelledError()).mockReturnValue(undefined);
    setup({ backends: ["grommunio"], grommunio }, { authProvider: { takeSignInError } });
    expect(takeSignInError).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
