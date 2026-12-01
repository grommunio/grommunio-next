// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { currentSession } from "../../auth/session";
import { isConsumerAddress } from "./eventUtils";

// Personal mailboxes have no organization, no delegates and cannot open the mailbox of someone else
export function isPersonalAccount(address?: string | null): boolean {
  const session = currentSession();
  // Without a session the address decides
  if (session) return session.personal;
  return isConsumerAddress(address);
}

// What the Graph of a grommunio server accepts without doing it: the request
// succeeds, so the app must not offer it there
// occurrenceAttachments is refused there: one occurrence has the files of its series
const GROMMUNIO_LACKS = ["proposeNewTime", "hideAttendees", "sharingInvitation", "inferenceOverrides", "occurrenceAttachments"] as const;

export type BackendFeature = typeof GROMMUNIO_LACKS[number];

export function backendOffers(feature: BackendFeature): boolean {
  return currentSession()?.kind !== "grommunio" || !GROMMUNIO_LACKS.includes(feature);
}
