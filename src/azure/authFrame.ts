// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

type FrameWindow = {
  parent: unknown;
  name: string;
  location: Pick<Location, "hash" | "search">;
  sessionStorage?: Pick<Storage, "getItem">;
};

// Every popup the grommunio sign-in opens gets a name that starts with this
export const GROMMUNIO_AUTH_WINDOW_PREFIX = "grommunio.auth.";

// A grommunio sign-in that waits for its response is kept in the session
// storage of the window that started it, under this prefix plus its state
export const GROMMUNIO_PENDING_PREFIX = "auth.grommunio.pending.";

// MSAL names its popups "msal.<clientId>..."
const AUTH_WINDOW_PREFIXES = ["msal.", GROMMUNIO_AUTH_WINDOW_PREFIX];

// MSAL writes the kind of sign-in into the state it sends along
function msalRedirect(state: string): boolean {
  try {
    const library = state.split("|")[0].replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(library))?.meta?.interactionType === "redirect";
  } catch {
    return false;
  }
}

// The opener of a popup stores the pending sign-in after the popup exists, so
// only a window that left by redirect finds its own record
function grommunioRedirect(state: string, win: FrameWindow): boolean {
  try {
    const pending = JSON.parse(win.sessionStorage?.getItem(GROMMUNIO_PENDING_PREFIX + state) || "null");
    return typeof pending === "object" && pending !== null && pending.mode !== "popup";
  } catch {
    return false;
  }
}

// A popup or hidden iframe that a sign-in opened, back from the sign-in service.
// The opening page reads the response from its URL, so the app must not start
// in there: it would load the mailbox a second time and route the response away.
// An opener alone says nothing: popouts and tabs opened by a portal have one too
// and still sign in by redirect. The name alone says nothing either: whoever
// opened the window chose it, and a redirect sign-in comes back under it.
export function isAuthResponseFrame(win: FrameWindow = window): boolean {
  if (win.parent === win && !AUTH_WINDOW_PREFIXES.some(prefix => win.name.startsWith(prefix))) return false;
  const response = new URLSearchParams((win.location.hash || win.location.search).replace(/^[#?]/, ""));
  if (!response.has("state") || !(response.has("code") || response.has("error"))) return false;
  if (win.parent !== win) return true;
  const state = response.get("state") || "";
  return !msalRedirect(state) && !grommunioRedirect(state, win);
}
