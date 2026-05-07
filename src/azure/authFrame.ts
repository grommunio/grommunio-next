// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

type FrameWindow = { parent: unknown; name: string; location: Pick<Location, "hash" | "search"> };

// MSAL writes the kind of sign-in into the state it sends along
function msalRedirect(state: string): boolean {
  try {
    const library = state.split("|")[0].replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(library))?.meta?.interactionType === "redirect";
  } catch {
    return false;
  }
}

// A popup or hidden iframe that MSAL opened, back from the sign-in service.
// The opening page reads the response from its URL, so the app must not start
// in there: it would load the mailbox a second time and route the response away.
// MSAL names its popups "msal.<clientId>...". An opener alone says nothing: popouts
// and tabs opened by a portal have one too and still sign in by redirect. The name
// alone says nothing either: whoever opened the window chose it, and a redirect
// sign-in comes back under it.
export function isAuthResponseFrame(win: FrameWindow = window): boolean {
  if (win.parent === win && !win.name.startsWith("msal.")) return false;
  const response = new URLSearchParams((win.location.hash || win.location.search).replace(/^[#?]/, ""));
  if (!response.has("state") || !(response.has("code") || response.has("error"))) return false;
  if (win.parent !== win) return true;
  const state = response.get("state") || "";
  return !msalRedirect(state);
}
