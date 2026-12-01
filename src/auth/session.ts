// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { BACKEND_KINDS } from "../config";
import { readItem, removeItem, writeItem } from "../safeStorage";
import type { BackendKind, SessionProvider } from "./types";

// Device key: it has to be known before anyone is signed in and stays after sign-out.
// The same key in the session storage is the choice of this tab.
export const BACKEND_KEY = "auth.backend";

const isBackendKind = (value: unknown): value is BackendKind => BACKEND_KINDS.includes(value as BackendKind);

function tabBackend(): string | null {
  try { return window.sessionStorage.getItem(BACKEND_KEY); } catch { return null; }
}

// The backend chosen at the last sign-in. A choice the deployment no longer offers counts as none.
// A tab keeps its own choice: a sign-in to the other backend in another tab must not
// turn a reload of this one into the other mailbox.
export function storedBackend(enabled: readonly BackendKind[] = BACKEND_KINDS): BackendKind | null {
  const offered = (kind: string | null): kind is BackendKind => isBackendKind(kind) && enabled.includes(kind);
  const own = tabBackend();
  if (offered(own)) return own;
  const kind = readItem(BACKEND_KEY);
  return offered(kind) ? kind : null;
}

export function rememberBackend(kind: BackendKind) {
  writeItem(BACKEND_KEY, kind);
  try { window.sessionStorage.setItem(BACKEND_KEY, kind); } catch { /* not kept */ }
}

export function forgetBackend() {
  removeItem(BACKEND_KEY);
  try { window.sessionStorage.removeItem(BACKEND_KEY); } catch { /* not kept */ }
}

let session: SessionProvider | undefined;

// For code outside the React tree. Undefined until a backend has been chosen.
export function currentSession(): SessionProvider | undefined {
  return session;
}

export function setCurrentSession(provider?: SessionProvider) {
  session = provider;
}
