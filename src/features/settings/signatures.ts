// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { ownsUserStorage } from "../session/storage";

export type Signature = { id: string; name: string; html: string };

export type SignatureStore = {
  signatures: Signature[];
  // Ids of the signatures added automatically, null for none
  defaultNew: string | null;
  defaultReply: string | null;
};

type LegacyPrefs = { signature: string; signatureOnNew: boolean; signatureOnReply: boolean };

export const SIGNATURES_KEY = "mail.signatures";

export const newSignatureId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const isSignature = (value: any): value is Signature =>
  Boolean(value) && typeof value.id === "string" && typeof value.name === "string" && typeof value.html === "string";

export function normalizeSignatures(value: any): SignatureStore {
  const signatures: Signature[] = Array.isArray(value?.signatures) ? value.signatures.filter(isSignature).map(({ id, name, html }: Signature) => ({ id, name, html })) : [];
  const known = (id: unknown) => typeof id === "string" && signatures.some(s => s.id === id) ? id : null;
  return { signatures, defaultNew: known(value?.defaultNew), defaultReply: known(value?.defaultReply) };
}

// Older versions kept one signature in the mail preferences
export function loadSignatures(legacy: LegacyPrefs, name: string, storage?: Storage): SignatureStore {
  try {
    // Those of another account once it took the per-mailbox keys over
    const raw = storage || ownsUserStorage() ? (storage || window.localStorage).getItem(SIGNATURES_KEY) : null;
    if (raw) return normalizeSignatures(JSON.parse(raw));
  } catch {
    // Damaged or unreadable, fall back to the old signature
  }
  if (!legacy.signature) return { signatures: [], defaultNew: null, defaultReply: null };
  const id = newSignatureId();
  return {
    signatures: [{ id, name, html: legacy.signature }],
    defaultNew: legacy.signatureOnNew ? id : null,
    defaultReply: legacy.signatureOnReply ? id : null,
  };
}

export const saveSignatures = (settings: SignatureStore, storage?: Storage) => {
  if (!storage && !ownsUserStorage()) return;
  (storage || window.localStorage).setItem(SIGNATURES_KEY, JSON.stringify(settings));
};

export function signatureFor(settings: SignatureStore, kind: "new" | "reply"): Signature | undefined {
  const id = kind === "new" ? settings.defaultNew : settings.defaultReply;
  return settings.signatures.find(s => s.id === id);
}

export function removeSignature(settings: SignatureStore, id: string): SignatureStore {
  return {
    signatures: settings.signatures.filter(s => s.id !== id),
    defaultNew: settings.defaultNew === id ? null : settings.defaultNew,
    defaultReply: settings.defaultReply === id ? null : settings.defaultReply,
  };
}

// Adds the signature, or replaces the one with the same id
export function putSignature(settings: SignatureStore, signature: Signature): SignatureStore {
  const exists = settings.signatures.some(s => s.id === signature.id);
  return {
    ...settings,
    signatures: exists ? settings.signatures.map(s => s.id === signature.id ? signature : s) : [...settings.signatures, signature],
    // The first one is used right away, like the single signature before
    defaultNew: settings.signatures.length === 0 ? signature.id : settings.defaultNew,
  };
}

// The mail preferences hold a single signature, the one for new messages wins
export function toMailPrefs(settings: SignatureStore): LegacyPrefs {
  const forNew = signatureFor(settings, "new");
  const forReply = signatureFor(settings, "reply");
  return {
    signature: (forNew || forReply)?.html || "",
    signatureOnNew: Boolean(forNew),
    signatureOnReply: Boolean(forReply) && (!forNew || forNew.id === forReply?.id),
  };
}
