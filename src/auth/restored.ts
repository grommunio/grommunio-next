// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

let ended = false;

// The page is about to be left because its account signed out or changed
export function markSessionEnded() {
  ended = true;
}

type Page = Pick<Window, "addEventListener"> & { location: Pick<Location, "reload"> };

// The Back button can bring a left page back from the back/forward cache as
// it was, with the mailbox of the signed-out account on it. Load it anew.
export function reloadWhenRestored(page: Page = window) {
  page.addEventListener("pageshow", event => {
    if ((event as PageTransitionEvent).persisted && ended) page.location.reload();
  });
}
