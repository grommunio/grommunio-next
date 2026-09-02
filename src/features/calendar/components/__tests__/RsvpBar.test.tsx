// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import type { Event } from "microsoft-graph";
import store from "../../../../store";
import RsvpBar from "../RsvpBar";
import { backendOffers } from "../../account";
import { setCurrentSession } from "../../../../auth/session";
import type { BackendKind, SessionProvider } from "../../../../auth/types";

// Prints every action otherwise
vi.mock("redux-logger", () => ({ default: () => (next: (action: unknown) => unknown) => (action: unknown) => next(action) }));

const signIn = (kind: BackendKind) => setCurrentSession({ kind, personal: false } as unknown as SessionProvider);

const invitation: Event = { id: "e1", responseRequested: true, isAllDay: false, allowNewTimeProposals: true, responseStatus: { response: "notResponded" } };

function options(event: Event = invitation): string[] {
  render(<Provider store={store}><RsvpBar event={event} onDeclined={() => undefined} /></Provider>);
  fireEvent.click(screen.getByRole("button", { name: "Response options" }));
  return screen.getAllByRole("menuitem").map(item => item.textContent || "");
}

afterEach(() => {
  cleanup();
  setCurrentSession(undefined);
});

describe("RsvpBar", () => {
  it("offers a new time to an attendee on Microsoft", () => {
    signIn("microsoft");
    expect(options()).toContain("Propose new time");
  });

  // The server answers 202 and sends a plain response without the time
  it("does not offer a new time on a grommunio server", () => {
    signIn("grommunio");
    const items = options();
    expect(items).toContain("Add a message");
    expect(items).not.toContain("Propose new time");
  });

  it("follows the organizer where proposals work", () => {
    signIn("microsoft");
    expect(options({ ...invitation, allowNewTimeProposals: false })).not.toContain("Propose new time");
  });
});

describe("backendOffers", () => {
  it("offers everything on Microsoft and before a backend is chosen", () => {
    expect(backendOffers("hideAttendees")).toBe(true);
    signIn("microsoft");
    expect(backendOffers("hideAttendees")).toBe(true);
    expect(backendOffers("proposeNewTime")).toBe(true);
    expect(backendOffers("sharingInvitation")).toBe(true);
    expect(backendOffers("inferenceOverrides")).toBe(true);
    expect(backendOffers("occurrenceAttachments")).toBe(true);
  });

  it("leaves out what a grommunio server accepts and drops", () => {
    signIn("grommunio");
    expect(backendOffers("hideAttendees")).toBe(false);
    expect(backendOffers("proposeNewTime")).toBe(false);
    expect(backendOffers("sharingInvitation")).toBe(false);
    // The list of senders is stored, incoming mail is not sorted by it
    expect(backendOffers("inferenceOverrides")).toBe(false);
    expect(backendOffers("occurrenceAttachments")).toBe(false);
  });
});
