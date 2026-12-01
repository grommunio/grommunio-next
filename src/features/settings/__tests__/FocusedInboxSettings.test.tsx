// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import store from "../../../store";
import { FocusedInboxSettings } from "../components/FocusedInboxSettings";
import * as settingsApi from "../../../api/settings";
import { setCurrentSession } from "../../../auth/session";
import type { BackendKind, SessionProvider } from "../../../auth/types";

// Prints every action otherwise
vi.mock("redux-logger", () => ({ default: () => (next: (action: unknown) => unknown) => (action: unknown) => next(action) }));
vi.mock("../../../api/settings", async () => {
  const actual = await vi.importActual<typeof import("../../../api/settings")>("../../../api/settings");
  return { ...actual, getFocusedOverrides: vi.fn(async () => []) };
});
const api = vi.mocked(settingsApi);

const signIn = (kind: BackendKind) => setCurrentSession({ kind, personal: false } as unknown as SessionProvider);
const show = () => render(<Provider store={store}><FocusedInboxSettings /></Provider>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setCurrentSession(undefined);
});

describe("FocusedInboxSettings", () => {
  it("lists the senders with a fixed tab on Microsoft", async () => {
    signIn("microsoft");
    show();
    expect(screen.getByRole("heading", { name: "Senders" })).toBeTruthy();
    expect(await screen.findByText("No senders yet")).toBeTruthy();
    expect(api.getFocusedOverrides).toHaveBeenCalledTimes(1);
  });

  // The server keeps the list and delivers every message to Focused all the same
  it("offers only the tabs on a grommunio server", () => {
    signIn("grommunio");
    show();
    expect(screen.getByRole("checkbox", { name: "Sort messages into Focused and Other" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Senders" })).toBeNull();
    expect(screen.queryByText(/most important messages/)).toBeNull();
    expect(api.getFocusedOverrides).not.toHaveBeenCalled();
  });
});
