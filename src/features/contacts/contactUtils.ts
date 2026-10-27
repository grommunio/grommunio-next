// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Contact, EmailAddress, PhysicalAddress } from "microsoft-graph";

const NO_YEAR = "1604";

// Outlook stores local midnight, outlook.com 11:59 UTC. Half a day on top lands on the intended date for both.
export function birthdayDate(birthday?: string | null): string | null {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}/.test(birthday)) return null;
  const date = new Date(birthday.length > 10 ? birthday : birthday + "T00:00:00Z");
  if (isNaN(date.getTime())) return null;
  return new Date(date.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10);
}

// Clients write the year 1604 when only day and month are known
export const birthdayHasYear = (birthday?: string | null) => !birthdayDate(birthday)?.startsWith(NO_YEAR);

export function formatBirthday(birthday: string | null | undefined, locale?: string): string {
  const day = birthdayDate(birthday);
  if (!day) return "";
  const options: Intl.DateTimeFormatOptions = day.startsWith(NO_YEAR) ? { day: "numeric", month: "long", timeZone: "UTC" } : { dateStyle: "long", timeZone: "UTC" };
  return new Intl.DateTimeFormat(locale, options).format(new Date(day + "T00:00:00Z"));
}

// Late morning UTC stays on the same day in every time zone a client may render it in
export const birthdayValue = (date: string | null): string | null => date ? date + "T11:59:00Z" : null;

const SCALARS = [
  "givenName", "middleName", "surname", "displayName", "nickName", "title", "companyName", "jobTitle", "department",
  "officeLocation", "manager", "assistantName", "businessHomePage", "mobilePhone", "personalNotes", "spouseName", "profession", "birthday",
] as const;
const COLLECTIONS = ["emailAddresses", "businessPhones", "homePhones", "categories"] as const;
const ADDRESSES = ["businessAddress", "homeAddress"] as const;
const ADDRESS_KEYS: Array<keyof PhysicalAddress> = ["street", "city", "state", "postalCode", "countryOrRegion"];

export type ContactDraft = Contact & { businessPhones: string[]; homePhones: string[]; emailAddresses: EmailAddress[] };

const cleanAddress = (a?: PhysicalAddress | null): PhysicalAddress | null => {
  if (!a) return null;
  const out: PhysicalAddress = {};
  ADDRESS_KEYS.forEach(k => { out[k] = (a[k] || "").trim(); });
  return ADDRESS_KEYS.some(k => out[k]) ? out : null;
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const FILE_AS: Array<(c: Contact) => string> = [
  c => c.displayName || "",
  c => [c.surname, c.givenName].filter(Boolean).join(", "),
  c => [c.givenName, c.surname].filter(Boolean).join(" "),
];

// Keeps fileAs, which other clients sort by, in the layout it had before the rename
function renamedFileAs(original: Contact, values: Contact): string | undefined {
  const format = original.fileAs ? FILE_AS.find(f => f(original) === original.fileAs) : FILE_AS[0];
  const next = format?.(values);
  return format && next && next !== format(original) ? next : undefined;
}

export const composeName = (c: Pick<Contact, "givenName" | "middleName" | "surname">) => [c.givenName, c.middleName, c.surname].map(s => s?.trim()).filter(Boolean).join(" ");

// Create leaves blanks out. Update sends only changes, cleared values as null or [].
export function buildContactPayload(draft: ContactDraft, original?: Contact): Contact {
  const values: Record<string, unknown> = {};
  SCALARS.forEach(k => {
    const v = draft[k];
    values[k] = typeof v === "string" ? (v.trim() ? (k === "personalNotes" ? v : v.trim()) : null) : v ?? null;
  });
  values.displayName = values.displayName || [draft.givenName, draft.surname].map(s => s?.trim()).filter(Boolean).join(" ")
    || draft.emailAddresses[0]?.address?.trim() || null;
  const displayName = (values.displayName as string) || "";
  // The address label follows a rename unless it was set to something else
  values.emailAddresses = draft.emailAddresses.filter(e => e.address?.trim())
    .map(e => ({ address: e.address!.trim(), name: !e.name || e.name === original?.displayName ? displayName : e.name }));
  values.businessPhones = draft.businessPhones.map(p => p.trim()).filter(Boolean);
  values.homePhones = draft.homePhones.map(p => p.trim()).filter(Boolean);
  values.categories = draft.categories || [];
  ADDRESSES.forEach(k => { values[k] = cleanAddress(draft[k]); });

  const payload: Record<string, unknown> = {};
  const keys = [...SCALARS, ...COLLECTIONS, ...ADDRESSES];
  if (!original) {
    keys.forEach(k => {
      const v = values[k];
      if (v !== null && !(Array.isArray(v) && v.length === 0)) payload[k] = v;
    });
    return payload as Contact;
  }
  keys.forEach(k => {
    const before = (COLLECTIONS as readonly string[]).includes(k) ? (original[k as keyof Contact] || []) :
      (ADDRESSES as readonly string[]).includes(k) ? cleanAddress(original[k as keyof Contact] as PhysicalAddress) :
        original[k as keyof Contact] || null;
    if (k === "birthday" ? birthdayDate(before as string) !== birthdayDate(values[k] as string) : !same(before, values[k])) payload[k] = values[k];
  });
  const fileAs = renamedFileAs(original, values as Contact);
  if (fileAs) payload.fileAs = fileAs;
  return payload as Contact;
}

// Siblings by name, children right after their parent
export function orderFolders<F extends { id?: string; displayName?: string | null; parentFolderId?: string | null }>(folders: F[]): Array<{ folder: F; depth: number }> {
  const ids = new Set(folders.map(f => f.id));
  const children = new Map<string | undefined, F[]>();
  folders.forEach(f => {
    const parent = f.parentFolderId && ids.has(f.parentFolderId) ? f.parentFolderId : undefined;
    children.set(parent, [...(children.get(parent) || []), f]);
  });
  const out: Array<{ folder: F; depth: number }> = [];
  const visit = (parent: string | undefined, depth: number) => {
    [...(children.get(parent) || [])].sort((a, b) => (a.displayName || "").localeCompare(b.displayName || "")).forEach(f => {
      out.push({ folder: f, depth });
      if (f.id) visit(f.id, depth + 1);
    });
  };
  visit(undefined, 0);
  return out;
}

export function folderWithDescendants<F extends { id?: string; parentFolderId?: string | null }>(folders: F[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    folders.forEach(f => { if (f.id && f.parentFolderId && out.has(f.parentFolderId) && !out.has(f.id)) { out.add(f.id); grew = true; } });
  }
  return out;
}

export { runLimited } from "../../api/contacts";

const DIACRITICS = /[\u0300-\u036f]/g;
const fold = (s: string) => s.normalize("NFD").replace(DIACRITICS, "").replace(/ß/g, "ss").toLowerCase();
const digits = (s: string) => s.replace(/\D/g, "");

// Every word of the query has to occur somewhere in the contact
export function matchesContact(contact: Contact, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const phones = [contact.mobilePhone, ...(contact.businessPhones || []), ...(contact.homePhones || [])].filter(Boolean) as string[];
  const text = fold([
    contact.displayName, contact.givenName, contact.middleName, contact.surname, contact.nickName, contact.companyName, contact.department,
    contact.jobTitle, contact.personalNotes, ...(contact.emailAddresses || []).map(e => e.address), ...(contact.imAddresses || []),
    ...(contact.categories || []), ...phones,
  ].filter(Boolean).join("\n"));
  const numbers = phones.map(digits);
  return words.every(word => {
    if (text.includes(word)) return true;
    const number = digits(word);
    return number.length >= 3 && /^[\d\s()+./-]+$/.test(word) && numbers.some(n => n.includes(number.replace(/^0+/, "")));
  });
}

const duplicateKey = (c: Contact) => `${fold(c.displayName || "").trim()}|${(c.emailAddresses?.[0]?.address || "").trim().toLowerCase()}`;

// Same name and same first address counts as the same contact, also within the file itself
export function splitDuplicates(incoming: Contact[], existing: Contact[]): { fresh: Contact[]; duplicates: Contact[] } {
  const seen = new Set(existing.map(duplicateKey));
  const fresh: Contact[] = [];
  const duplicates: Contact[] = [];
  incoming.forEach(c => {
    const key = duplicateKey(c);
    if (seen.has(key)) duplicates.push(c);
    else { seen.add(key); fresh.push(c); }
  });
  return { fresh, duplicates };
}
