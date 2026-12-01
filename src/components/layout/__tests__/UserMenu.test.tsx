// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import store from "../../../store";
import UserMenu from "../UserMenu";
import { SignInCancelledError } from "../../../auth/types";

const mocks = vi.hoisted(() => ({ app: {} as Record<string, unknown> }));

vi.mock("../../../azure/AppContext", () => ({ useAppContext: () => mocks.app }));
vi.mock("../../../api/user", () => ({ getMyPhoto: vi.fn(async () => null) }));

const switchAccount = vi.fn<(id?: string) => Promise<void>>(async () => undefined);
const others = [{ id: "home.other", name: "Other Person", username: "other@example.com" }];

const open = (authProvider: Record<string, unknown>) => {
  mocks.app = { authProvider, otherAccounts: others, switchAccount, signOut: vi.fn(async () => undefined) };
  render(<Provider store={store}><UserMenu onSettings={() => undefined} /></Provider>);
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
};

describe("UserMenu", () => {
  beforeEach(() => {
    switchAccount.mockReset();
    switchAccount.mockResolvedValue(undefined);
  });

  it("offers the account page and the other accounts of a Microsoft session", async () => {
    open({ accountPageUrl: "https://myaccount.microsoft.com/", switchAccount: vi.fn() });
    expect(screen.getByRole("menuitem", { name: "My Microsoft account" }).getAttribute("href")).toBe("https://myaccount.microsoft.com/");
    expect(screen.getByText("Sign in with another account")).toBeTruthy();
    fireEvent.click(screen.getByText("Other Person"));
    await waitFor(() => expect(switchAccount).toHaveBeenCalledWith("home.other"));
  });

  it("has neither for a session that cannot switch accounts", () => {
    open({ accountPageUrl: null });
    expect(screen.queryByText("My Microsoft account")).toBeNull();
    expect(screen.queryByText("Sign in with another account")).toBeNull();
    expect(screen.queryByText("Other Person")).toBeNull();
    expect(screen.getByText("Sign out")).toBeTruthy();
  });

  it("does not report a closed sign-in window as a failure", async () => {
    switchAccount.mockRejectedValueOnce(new SignInCancelledError());
    const before = store.getState().alerts;
    open({ accountPageUrl: null, switchAccount: vi.fn() });
    fireEvent.click(screen.getByText("Sign in with another account"));
    await waitFor(() => expect(switchAccount).toHaveBeenCalled());
    await Promise.resolve();
    expect(store.getState().alerts).toEqual(before);
  });
});
