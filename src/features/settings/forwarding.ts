// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { MessageRule } from "microsoft-graph";

// Graph has no forwarding setting for the mailbox, an inbox rule without conditions does the same

const isSet = (v: unknown) => v !== undefined && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0);
const isEmpty = (obj?: object | null) => !Object.entries(obj || {}).some(([k, v]) => !k.startsWith("@") && isSet(v));

const OWN_ACTIONS = ["redirectTo", "forwardTo", "delete", "stopProcessingRules"];

// A rule that sends every message on and does nothing else
export function findForwardingRule(rules: MessageRule[]): MessageRule | undefined {
  return rules.find(rule => {
    const actions = rule.actions || {};
    return !rule.isReadOnly && isEmpty(rule.conditions) && isEmpty(rule.exceptions)
      && Boolean(actions.redirectTo?.length || actions.forwardTo?.length)
      && Object.entries(actions).every(([k, v]) => k.startsWith("@") || OWN_ACTIONS.includes(k) || !isSet(v));
  });
}

export type Forwarding = { enabled: boolean; address: string; keepCopy: boolean };

export function forwardingOf(rule?: MessageRule): Forwarding {
  const target = rule?.actions?.redirectTo?.[0] || rule?.actions?.forwardTo?.[0];
  return {
    enabled: Boolean(rule) && rule?.isEnabled !== false,
    address: target?.emailAddress?.address || "",
    keepCopy: !rule?.actions?.delete,
  };
}

export const isEmailAddress = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

// Runs first, later rules still apply to the copy that stays
export function forwardingRule(forwarding: Forwarding, displayName: string, original?: MessageRule): MessageRule {
  const address = forwarding.address.trim();
  return {
    displayName: original?.displayName || displayName,
    sequence: original?.sequence || 1,
    isEnabled: forwarding.enabled,
    conditions: {},
    actions: {
      redirectTo: [{ emailAddress: { address, name: address } }],
      ...(forwarding.keepCopy ? {} : { delete: true }),
      stopProcessingRules: !forwarding.keepCopy,
    },
  };
}
