// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { Contact, ContactFolder, Person } from "microsoft-graph";
import { batch, del, get, getAll, getBlobUrl, getPage, getNextPage, Page, patch, post, put, quoteSearch } from "./graph";

const CONTACT_SELECT = [
  "id", "displayName", "givenName", "surname", "middleName", "nickName", "initials", "title", "emailAddresses",
  "businessPhones", "homePhones", "mobilePhone", "jobTitle", "companyName", "department", "officeLocation",
  "businessAddress", "homeAddress", "otherAddress", "birthday", "personalNotes", "categories", "parentFolderId",
  "fileAs", "imAddresses", "businessHomePage", "assistantName", "manager", "spouseName", "children", "profession",
  "lastModifiedDateTime",
];

const contactsBase = (folderId?: string) => folderId ? `/me/contactFolders/${folderId}/contacts` : "/me/contacts";

export async function getContacts(folderId?: string): Promise<Contact[]> {
  return getAll<Contact>(contactsBase(folderId), { select: CONTACT_SELECT, orderby: "displayName", top: 500 });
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

export async function getContactsPage(folderId?: string, top = 100): Promise<Page<Contact>> {
  return getPage<Contact>(contactsBase(folderId), { select: CONTACT_SELECT, orderby: "displayName", top, count: true });
}

export async function getContactsNextPage(nextLink: string): Promise<Page<Contact>> {
  return getNextPage<Contact>(nextLink);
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

export type BulkResult<T> = { ok: T[]; failed: number; error?: string };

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
  const result: BulkResult<Contact> = { ok: [], failed: 0 };
  for (let i = 0; i < contacts.length; i += 20) {
    const chunk = contacts.slice(i, i + 20);
    try {
      const responses = await batch<Contact & { error?: { message?: string } }>(chunk.map((body, n) => ({ id: String(n), method: "POST" as const, url: contactsBase(folderId), body })));
      responses.forEach(r => {
        if (r.status >= 200 && r.status < 300 && r.body) result.ok.push(r.body);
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
  return get<Contact>('/me/contacts/' + contactId, { select: CONTACT_SELECT });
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
