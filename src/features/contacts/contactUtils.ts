// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Contact, EmailAddress, PhysicalAddress } from "microsoft-graph";
import { DEFAULT_CONTACTS, FAVORITE_PROPERTY } from "../../api/contacts";
import { storedBackend } from "../../auth/session";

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
const COLLECTIONS = ["emailAddresses", "businessPhones", "homePhones", "imAddresses", "children", "categories"] as const;
const ADDRESSES = ["businessAddress", "homeAddress", "otherAddress"] as const;
const ADDRESS_KEYS: Array<keyof PhysicalAddress> = ["street", "city", "state", "postalCode", "countryOrRegion"];

export type ContactDraft = Contact & { businessPhones: string[]; homePhones: string[]; emailAddresses: EmailAddress[] };

const cleanList = (list?: string[] | null) => (list || []).map(v => v.trim()).filter(Boolean);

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
  values.businessPhones = cleanList(draft.businessPhones);
  values.homePhones = cleanList(draft.homePhones);
  values.imAddresses = cleanList(draft.imAddresses);
  values.children = cleanList(draft.children);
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

const FAVORITE_ID = FAVORITE_PROPERTY.toLowerCase();

export const isFavorite = (contact: Contact) =>
  Boolean(contact.singleValueExtendedProperties?.some(p => p.id?.toLowerCase() === FAVORITE_ID && p.value === "true"));

export type ContactSort = "firstName" | "lastName" | "company" | "recent";
export type NameOrder = "firstLast" | "lastFirst";

// The name a list row shows
export function listName(contact: Contact, order: NameOrder): string {
  if (order === "lastFirst" && contact.surname && contact.givenName) return `${contact.surname}, ${contact.givenName}`;
  return contact.displayName || contact.emailAddresses?.[0]?.address || "";
}

function sortName(contact: Contact, sort: ContactSort): string {
  const parts = sort === "lastName" ? [contact.surname, contact.givenName] : [contact.givenName, contact.surname];
  return parts.filter(Boolean).join(" ") || contact.displayName || contact.emailAddresses?.[0]?.address || "";
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function sortContacts(contacts: Contact[], sort: ContactSort): Contact[] {
  const keyed = contacts.map(contact => ({ contact, name: sortName(contact, sort) }));
  if (sort === "recent") keyed.sort((a, b) => (b.contact.createdDateTime || "").localeCompare(a.contact.createdDateTime || "") || collator.compare(a.name, b.name));
  // Contacts without a company go last
  else if (sort === "company") keyed.sort((a, b) => Number(!a.contact.companyName) - Number(!b.contact.companyName)
    || collator.compare(a.contact.companyName || "", b.contact.companyName || "") || collator.compare(a.name, b.name));
  else keyed.sort((a, b) => collator.compare(a.name, b.name));
  return keyed.map(k => k.contact);
}

// Heading a contact is listed under: a letter, "#" for anything else, a dash for no company, nothing when sorted by date
export function sectionOf(contact: Contact, sort: ContactSort): string {
  if (sort === "recent") return "";
  if (sort === "company" && !contact.companyName) return "–";
  const text = sort === "company" ? contact.companyName! : sortName(contact, sort);
  const ch = text.trim().normalize("NFD").charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : "#";
}

// Everything between the anchor and the target, in list order
export function rangeBetween(ids: string[], anchor: string | undefined, target: string): string[] {
  const to = ids.indexOf(target);
  if (to === -1) return [];
  const from = anchor ? ids.indexOf(anchor) : -1;
  if (from === -1) return [target];
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export type ContactView =
  | { kind: "all" | "default" | "favorites" }
  | { kind: "category"; category: string }
  | { kind: "folder"; folderId: string };

export const FAVORITES_VIEW = "favorites";
const CATEGORY_PREFIX = "category:";

export const categoryView = (category: string) => CATEGORY_PREFIX + category;

// The folder part of the route also names the views that are no folders
export function parseView(slug?: string): ContactView {
  if (!slug || slug === "all") return { kind: "all" };
  if (slug === DEFAULT_CONTACTS) return { kind: "default" };
  if (slug === FAVORITES_VIEW) return { kind: "favorites" };
  if (slug.startsWith(CATEGORY_PREFIX)) return { kind: "category", category: slug.slice(CATEGORY_PREFIX.length) };
  return { kind: "folder", folderId: slug };
}

// A new contact for a sender or attendee. "Last, First" is how directories often name people.
export function contactFromAddress(name: string | null | undefined, address: string): Contact {
  const text = (name || "").trim();
  const contact: Contact = { emailAddresses: [{ address, name: text || address }] };
  if (!text || text.includes("@")) return contact;
  const comma = text.match(/^([^,]+),\s*([^,]+)$/);
  const cut = text.lastIndexOf(" ");
  if (comma) return { ...contact, givenName: comma[2].trim(), surname: comma[1].trim(), displayName: text };
  if (cut === -1) return { ...contact, givenName: text, displayName: text };
  return { ...contact, givenName: text.slice(0, cut).trim(), surname: text.slice(cut + 1), displayName: text };
}

// Distinct addresses of the contacts, first address of each
export function recipientsOf(contacts: Contact[]): EmailAddress[] {
  const seen = new Set<string>();
  const out: EmailAddress[] = [];
  contacts.forEach(c => {
    const address = c.emailAddresses?.find(e => e.address)?.address;
    if (!address || seen.has(address.toLowerCase())) return;
    seen.add(address.toLowerCase());
    out.push({ address, name: c.displayName || address });
  });
  return out;
}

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
    ...(contact.children || []), ...(contact.categories || []), ...phones,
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

export type DuplicateGroup = {
  contacts: Contact[];
  // Every contact shares an address with another one, a name alone may be two people
  certain: boolean;
};

const addressKeys = (c: Contact) => (c.emailAddresses || []).map(e => (e.address || "").trim().toLowerCase()).filter(Boolean);

// Contacts that share a name or an email address, the most complete one first
export function findDuplicates(contacts: Contact[]): DuplicateGroup[] {
  const parent = contacts.map((_c, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const owner = new Map<string, number>();
  contacts.forEach((c, i) => {
    const name = fold(c.displayName || "").trim();
    [...(name ? ["name:" + name] : []), ...addressKeys(c).map(a => "mail:" + a)].forEach(key => {
      const other = owner.get(key);
      if (other === undefined) owner.set(key, i);
      else parent[find(i)] = find(other);
    });
  });
  const groups = new Map<number, Contact[]>();
  contacts.forEach((c, i) => groups.set(find(i), [...(groups.get(find(i)) || []), c]));
  const filled = (c: Contact) => [...SCALARS, ...COLLECTIONS, ...ADDRESSES].filter(k => Array.isArray(c[k]) ? (c[k] as unknown[]).length : c[k]).length;
  return [...groups.values()].filter(g => g.length > 1).map(g => {
    const counts = new Map<string, number>();
    g.forEach(c => new Set(addressKeys(c)).forEach(a => counts.set(a, (counts.get(a) || 0) + 1)));
    return {
      contacts: [...g].sort((a, b) => filled(b) - filled(a) || (a.createdDateTime || "").localeCompare(b.createdDateTime || "")),
      certain: g.every(c => addressKeys(c).some(a => counts.get(a)! > 1)),
    };
  }).sort((a, b) => collator.compare(a.contacts[0].displayName || "", b.contacts[0].displayName || ""));
}

// Exchange stores three addresses and two phone numbers of each kind
export const MAX_EMAILS = 3;
export const MAX_PHONES = 2;
// Chat addresses: Exchange stores three, gromox one. A longer list is refused as a whole.
export const maxIm = () => storedBackend() === "grommunio" ? 1 : 3;

function union<T>(lists: Array<T[] | null | undefined>, key: (value: T) => string, max: number, overflow: (value: T) => void): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  lists.forEach(list => (list || []).forEach(value => {
    const k = key(value);
    if (!k || seen.has(k)) return;
    seen.add(k);
    if (out.length < max) out.push(value); else overflow(value);
  }));
  return out;
}

const phoneKey = (phone: string) => digits(phone) || phone.trim();

// What has to change on the kept contact so that nothing of the others is lost. Values that do not fit go to the notes.
export function mergeContacts(keep: Contact, others: Contact[]): Contact {
  const all = [keep, ...others];
  const patch: Record<string, unknown> = {};
  const extra: string[] = [];
  SCALARS.forEach(k => {
    if (k === "personalNotes" || keep[k]) return;
    const value = others.map(o => o[k]).find(Boolean);
    if (value) patch[k] = value;
  });
  ADDRESSES.forEach(k => {
    if (cleanAddress(keep[k])) return;
    const value = others.map(o => cleanAddress(o[k])).find(Boolean);
    if (value) patch[k] = value;
  });
  const lists: Record<string, unknown[]> = {
    emailAddresses: union(all.map(c => c.emailAddresses), e => (e.address || "").trim().toLowerCase(), MAX_EMAILS, e => extra.push(e.address!)),
    businessPhones: union(all.map(c => c.businessPhones), phoneKey, MAX_PHONES, p => extra.push(p)),
    homePhones: union(all.map(c => c.homePhones), phoneKey, MAX_PHONES, p => extra.push(p)),
    imAddresses: union(all.map(c => c.imAddresses), v => v.trim().toLowerCase(), maxIm(), v => extra.push(v)),
    children: union(all.map(c => c.children), v => fold(v).trim(), Infinity, () => undefined),
    categories: union(all.map(c => c.categories), v => v.trim().toLowerCase(), Infinity, () => undefined),
  };
  Object.keys(lists).forEach(k => { if (lists[k].length > (keep[k as keyof Contact] as unknown[] || []).length) patch[k] = lists[k]; });
  const mobile = keep.mobilePhone || (patch.mobilePhone as string | undefined);
  const known = new Set([mobile || "", ...lists.businessPhones as string[], ...lists.homePhones as string[]].map(phoneKey));
  others.forEach(o => { if (o.mobilePhone && !known.has(phoneKey(o.mobilePhone))) extra.push(o.mobilePhone); });
  const notes = union([all.map(c => (c.personalNotes || "").trim()), [...new Set(extra)].filter(line => !all.some(c => c.personalNotes?.includes(line)))], v => v, Infinity, () => undefined).join("\n\n");
  if (notes !== (keep.personalNotes || "").trim()) patch.personalNotes = notes;
  if (!isFavorite(keep) && others.some(isFavorite)) patch.singleValueExtendedProperties = [{ id: FAVORITE_PROPERTY, value: "true" }];
  return patch as Contact;
}
