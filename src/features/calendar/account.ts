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
