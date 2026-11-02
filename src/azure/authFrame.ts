// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

type FrameWindow = { parent: unknown; opener: unknown; location: Pick<Location, "hash" | "search"> };

// A popup or hidden iframe that MSAL opened, back from the sign-in service.
// The opening page reads the response from its URL, so the app must not start
// in there: it would load the mailbox a second time and route the response away.
export function isAuthResponseFrame(win: FrameWindow = window): boolean {
  if (win.parent === win && !win.opener) return false;
  const response = new URLSearchParams((win.location.hash || win.location.search).replace(/^[#?]/, ""));
  return response.has("state") && (response.has("code") || response.has("error"));
}
