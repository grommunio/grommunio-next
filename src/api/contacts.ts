// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Contact, ContactFolder, Event, Message, Person } from "microsoft-graph";
import { batch, del, get, getAll, getBlob, getBlobUrl, patch, post, put, quoteSearch } from "./graph";

const CONTACT_SELECT = [
  "id", "displayName", "givenName", "surname", "middleName", "nickName", "initials", "title", "emailAddresses",
  "businessPhones", "homePhones", "mobilePhone", "jobTitle", "companyName", "department", "officeLocation",
  "businessAddress", "homeAddress", "otherAddress", "birthday", "personalNotes", "categories", "parentFolderId",
  "fileAs", "imAddresses", "businessHomePage", "assistantName", "manager", "spouseName", "children", "profession",
  "createdDateTime", "lastModifiedDateTime",
];

// Graph v1.0 has no favourite flag on contacts, so it lives in a named MAPI property
export const FAVORITE_PROPERTY = "Boolean {00020329-0000-0000-c000-000000000046} Name GrommunioFavorite";
const CONTACT_EXPAND = `singleValueExtendedProperties($filter=id eq '${FAVORITE_PROPERTY}')`;

// Stands for the default folder, which /me/contactFolders does not list
export const DEFAULT_CONTACTS = "contacts";

const contactsBase = (folderId?: string) => folderId && folderId !== DEFAULT_CONTACTS ? `/me/contactFolders/${folderId}/contacts` : "/me/contacts";

export async function getContacts(folderId?: string): Promise<Contact[]> {
  return getAll<Contact>(contactsBase(folderId), { select: CONTACT_SELECT, expand: CONTACT_EXPAND, orderby: "displayName", top: 500 });
}

const byDisplayName = (a: Contact, b: Contact) => (a.displayName || "").localeCompare(b.displayName || "", undefined, { sensitivity: "base" });

// Exchange allows four concurrent requests per mailbox
export const MAILBOX_CONCURRENCY = 4;

export async function runLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// /me/contacts only covers the default folder
export async function getContactsOfFolders(folderIds: string[]): Promise<Contact[]> {
  const results = await runLimited([undefined, ...folderIds], MAILBOX_CONCURRENCY, id => getContacts(id));
  const seen = new Map<string, Contact>();
  results.flat().forEach(c => { if (c.id && !seen.has(c.id)) seen.set(c.id, c); });
  return [...seen.values()].sort(byDisplayName);
}

// childFolders is only expanded one level, deeper levels are walked here
export async function getContactFolders(): Promise<ContactFolder[]> {
  const out: ContactFolder[] = [];
  const walk = async (folders: ContactFolder[]): Promise<void> => {
    for (const folder of folders) {
      const { childFolders, ...rest } = folder;
      out.push(rest);
      if (childFolders?.length) {
        const children = await getAll<ContactFolder>(`/me/contactFolders/${folder.id}/childFolders`, { expand: "childFolders" });
        children.forEach(c => { if (!c.parentFolderId) c.parentFolderId = folder.id; });
        await walk(children);
      }
    }
  };
  await walk(await getAll<ContactFolder>("/me/contactFolders", { expand: "childFolders" }));
  return out;
}

export async function postContactFolder(displayName: string, parentFolderId?: string): Promise<ContactFolder> {
  return post<ContactFolder>(parentFolderId ? `/me/contactFolders/${parentFolderId}/childFolders` : "/me/contactFolders", { displayName });
}

export async function patchContactFolder(id: string, displayName: string): Promise<ContactFolder> {
  return patch<ContactFolder>(`/me/contactFolders/${id}`, { displayName });
}

export async function deleteContactFolder(id: string): Promise<void> {
  return del(`/me/contactFolders/${id}`);
}

export async function postContact(contact: Contact, folderId?: string): Promise<Contact> {
  return post<Contact>(contactsBase(folderId), contact);
}

// indexes holds the input position of every entry in ok
export type BulkResult<T> = { ok: T[]; failed: number; error?: string; indexes?: number[] };

// One $batch item per contact. A contact that is already gone counts as deleted.
export async function deleteContactsBulk(ids: string[]): Promise<BulkResult<string>> {
  const result: BulkResult<string> = { ok: [], failed: 0 };
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20);
    try {
      const responses = await batch(chunk.map((id, n) => ({ id: String(n), method: "DELETE" as const, url: "/me/contacts/" + id })));
      responses.forEach((r, n) => {
        if ((r.status >= 200 && r.status < 300) || r.status === 404) result.ok.push(chunk[n]);
        else { result.failed++; result.error = result.error || r.body?.error?.message; }
      });
    } catch (err) {
      result.failed += chunk.length;
      result.error = result.error || (err instanceof Error ? err.message : String(err));
    }
  }
  return result;
}

export async function postContactsBulk(contacts: Contact[], folderId?: string, onProgress?: (done: number) => void): Promise<BulkResult<Contact>> {
  const result: BulkResult<Contact> = { ok: [], failed: 0, indexes: [] };
  for (let i = 0; i < contacts.length; i += 20) {
    const chunk = contacts.slice(i, i + 20);
    try {
      const responses = await batch<Contact & { error?: { message?: string } }>(chunk.map((body, n) => ({ id: String(n), method: "POST" as const, url: contactsBase(folderId), body })));
      responses.forEach((r, n) => {
        if (r.status >= 200 && r.status < 300 && r.body) { result.ok.push(r.body); result.indexes!.push(i + n); }
        else { result.failed++; result.error = result.error || r.body?.error?.message; }
      });
    } catch (err) {
      result.failed += chunk.length;
      result.error = result.error || (err instanceof Error ? err.message : String(err));
    }
    onProgress?.(Math.min(i + 20, contacts.length));
  }
  return result;
}

export async function getContact(contactId: string): Promise<Contact> {
  return get<Contact>('/me/contacts/' + contactId, { select: CONTACT_SELECT, expand: CONTACT_EXPAND });
}

export async function patchContactsBulk(patches: Contact[]): Promise<BulkResult<Contact>> {
  const result: BulkResult<Contact> = { ok: [], failed: 0 };
  for (let i = 0; i < patches.length; i += 20) {
    const chunk = patches.slice(i, i + 20);
    try {
      const responses = await batch<Contact & { error?: { message?: string } }>(chunk.map(({ id, ...body }, n) => ({ id: String(n), method: "PATCH" as const, url: "/me/contacts/" + id, body })));
      responses.forEach((r, n) => {
        if (r.status >= 200 && r.status < 300) result.ok.push(chunk[n]);
        else { result.failed++; result.error = result.error || r.body?.error?.message; }
      });
    } catch (err) {
      result.failed += chunk.length;
      result.error = result.error || (err instanceof Error ? err.message : String(err));
    }
  }
  return result;
}

export async function patchContactFavorite(contactId: string, favorite: boolean): Promise<void> {
  await patch<Contact>("/me/contacts/" + contactId, { singleValueExtendedProperties: [{ id: FAVORITE_PROPERTY, value: String(favorite) }] });
}

const READ_ONLY = ["id", "parentFolderId", "changeKey", "createdDateTime", "lastModifiedDateTime"];

// Graph cannot copy or move a contact, so it is read in full and created again
export async function copyContact(contactId: string, folderId?: string): Promise<Contact> {
  const source = await get<Record<string, unknown>>("/me/contacts/" + contactId, { expand: CONTACT_EXPAND });
  const body: Record<string, unknown> = {};
  Object.keys(source).forEach(k => { if (!k.startsWith("@") && !k.includes("@odata") && !READ_ONLY.includes(k)) body[k] = source[k]; });
  const created = await post<Contact>(contactsBase(folderId), body);
  const photo = created.id ? await getContactPhotoBlob(contactId).catch(() => null) : null;
  if (photo) await putContactPhoto(created.id!, photo).catch(() => undefined);
  return { ...created, singleValueExtendedProperties: (source as Contact).singleValueExtendedProperties };
}

export async function moveContact(contactId: string, folderId?: string): Promise<Contact> {
  const created = await copyContact(contactId, folderId);
  await del("/me/contacts/" + contactId);
  return created;
}

export async function patchContact(contact: Contact): Promise<Contact> {
  const { id, ...props } = contact;
  // Read-only properties must not be sent back
  delete (props as any).lastModifiedDateTime;
  delete (props as any).parentFolderId;
  delete (props as any)["@odata.etag"];
  delete (props as any).changeKey;
  delete (props as any).createdDateTime;
  return patch<Contact>('/me/contacts/' + id, props);
}

export async function getContactPhotoBlob(contactId: string): Promise<Blob | null> {
  try {
    return await getBlob(`/me/contacts/${contactId}/photo/$value`);
  } catch (err) {
    if ((err as { status?: number }).status === 404) return null;
    throw err;
  }
}

export async function getContactPhoto(contactId: string): Promise<string | null> {
  return getBlobUrl(`/me/contacts/${contactId}/photo/$value`);
}

export async function putContactPhoto(contactId: string, file: Blob): Promise<void> {
  await put(`/me/contacts/${contactId}/photo/$value`, file, { headers: { "Content-Type": file.type || "image/jpeg" } });
}

export async function searchPeople(search: string, top = 10): Promise<Person[]> {
  const response = await get<{ value: Person[] }>("/me/people", {
    search: quoteSearch(search),
    top,
    select: ["id", "displayName", "givenName", "surname", "scoredEmailAddresses", "personType", "jobTitle", "companyName"],
  });
  return response.value;
}

const sameAddress = (a?: string | null, b?: string | null) => Boolean(a && b) && a!.toLowerCase() === b!.toLowerCase();

// $search cannot be combined with $orderby, the newest messages are picked here
export async function getMessagesWith(address: string, top = 5): Promise<Message[]> {
  const response = await get<{ value: Message[] }>("/me/messages", {
    search: quoteSearch("participants:" + address),
    top: 25,
    select: ["id", "subject", "from", "receivedDateTime", "parentFolderId", "isDraft"],
  });
  return response.value.filter(m => !m.isDraft)
    .sort((a, b) => (b.receivedDateTime || "").localeCompare(a.receivedDateTime || "")).slice(0, top);
}

// Attendees cannot be filtered on the server
export async function getUpcomingEventsWith(address: string, days = 30, top = 5): Promise<Event[]> {
  const start = new Date();
  const end = new Date(start.getTime() + days * 24 * 3600 * 1000);
  const path = `/me/calendarView?startDateTime=${encodeURIComponent(start.toISOString())}&endDateTime=${encodeURIComponent(end.toISOString())}`;
  const events = await getAll<Event>(path, { select: ["id", "subject", "start", "end", "isAllDay", "attendees", "organizer", "isCancelled"], orderby: "start/dateTime", top: 250 }, 1000);
  return events.filter(e => !e.isCancelled && (sameAddress(e.organizer?.emailAddress?.address, address) || (e.attendees || []).some(a => sameAddress(a.emailAddress?.address, address)))).slice(0, top);
}
