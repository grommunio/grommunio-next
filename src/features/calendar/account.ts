// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { CONSUMER_TENANT, getMsalInstance } from "../../azure/msal";
import { isConsumerAddress } from "./eventUtils";

// Personal mailboxes have no organization, no delegates and cannot open the mailbox of someone else
export function isPersonalAccount(address?: string | null): boolean {
  try {
    const tenant = getMsalInstance().getActiveAccount()?.tenantId;
    if (tenant) return tenant === CONSUMER_TENANT;
  } catch {
    // Not signed in through MSAL, the address decides
  }
  return isConsumerAddress(address);
}
