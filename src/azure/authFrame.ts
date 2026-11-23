// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

type FrameWindow = { parent: unknown; name: string; location: Pick<Location, "hash" | "search"> };

// A popup or hidden iframe that MSAL opened, back from the sign-in service.
// The opening page reads the response from its URL, so the app must not start
// in there: it would load the mailbox a second time and route the response away.
// MSAL names its popups "msal.<clientId>...". An opener alone says nothing: popouts
// and tabs opened by a portal have one too and still sign in by redirect.
export function isAuthResponseFrame(win: FrameWindow = window): boolean {
  if (win.parent === win && !win.name.startsWith("msal.")) return false;
  const response = new URLSearchParams((win.location.hash || win.location.search).replace(/^[#?]/, ""));
  return response.has("state") && (response.has("code") || response.has("error"));
}
