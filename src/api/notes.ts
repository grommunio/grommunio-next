// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { MailFolder, Message } from "microsoft-graph";
import { ApiError, del, get, getAll, odataString, patch, post } from "./graph";

// Exchange has no "notes" well-known folder, only grommunio does. Fall back to a
// Notes folder by localized name, else create a hidden one.
export const NOTES_FOLDER_NAMES = [
  "Notes", "Notizen", "Notas", "Note", "Notities", "Notatki", "Poznámky", "Beležke", "Jegyzetek", "Anteckningar", "Noter",
  "Notater", "Muistiinpanot", "Notlar", "Σημειώσεις", "Заметки", "Нотатки", "メモ", "便笺", "便箋", "ملاحظات", "Minnisblöð",
];

let notesFolder: Promise<string> | null = null;

async function resolveNotesFolder(): Promise<string> {
  try {
    const folder = await get<MailFolder>("/me/mailFolders/notes", { select: ["id"] });
    if (folder?.id) return folder.id;
  } catch {
    // Not well-known on this server
  }
  const filter = NOTES_FOLDER_NAMES.map(n => `displayName eq ${odataString(n)}`).join(" or ");
  const found = await getAll<MailFolder>("/me/mailFolders?includeHiddenFolders=true", { select: ["id", "displayName"], filter });
  const match = NOTES_FOLDER_NAMES.map(name => found.find(f => f.displayName === name)).find(Boolean);
  if (match?.id) return match.id;
  const created = await post<MailFolder>("/me/mailFolders", { displayName: "Notes", isHidden: true });
  return created.id!;
}

// Failed lookups aren't cached
export function getNotesFolderId(): Promise<string> {
  if (!notesFolder) {
    notesFolder = resolveNotesFolder().catch(err => { notesFolder = null; throw err; });
  }
  return notesFolder;
}

export function resetNotesFolderCache() {
  notesFolder = null;
}

const notesPath = async () => `/me/mailFolders/${await getNotesFolderId()}/messages`;

// PidLidNoteColor, the color Outlook shows a note in: 0 blue, 1 green, 2 pink, 3 yellow, 4 white
export const NOTE_COLOR = "Integer {0006200E-0000-0000-C000-000000000046} Id 0x8B00";
let colorRefused = false;

export function resetNoteColorSupport() {
  colorRefused = false;
}

export function noteColorValue(note: Message): number | undefined {
  const value = note.singleValueExtendedProperties?.find(p => p.id?.toLowerCase() === NOTE_COLOR.toLowerCase())?.value;
  const color = value === undefined || value === null || value === "" ? NaN : Number(value);
  return Number.isInteger(color) ? color : undefined;
}

export async function getNotes(): Promise<Message[]> {
  const path = await notesPath();
  const options = {
    select: ["id", "subject", "body", "bodyPreview", "lastModifiedDateTime", "createdDateTime", "categories", "isDraft"],
    orderby: "lastModifiedDateTime desc",
    top: 200,
  };
  if (!colorRefused) {
    try {
      return await getAll<Message>(path, { ...options, expand: `singleValueExtendedProperties($filter=id eq '${NOTE_COLOR}')` });
    } catch (err) {
      if (!(err instanceof ApiError) || ![400, 501].includes(err.status)) throw err;
    }
  }
  // Without extended properties the colors only come from this browser
  const notes = await getAll<Message>(path, options);
  colorRefused = true;
  return notes;
}

export async function patchNoteColor(noteId: string, color: number): Promise<void> {
  await patch(`${await notesPath()}/${noteId}`, { singleValueExtendedProperties: [{ id: NOTE_COLOR, value: String(color) }] });
}

// Unlike subject and body, categories can be changed on notes that are no drafts
export async function patchNoteCategories(noteId: string, categories: string[]): Promise<void> {
  await patch(`${await notesPath()}/${noteId}`, { categories });
}

// PidTagMessageClass. Outlook only treats IPM.StickyNote items as notes,
// a plain message in the Notes folder shows up there as a draft mail.
const MESSAGE_CLASS = "String 0x001A";
export const NOTE_CLASS = "IPM.StickyNote";
let classRefused = false;

export function resetNoteClassSupport() {
  classRefused = false;
}

export async function postNote(note: Message, color?: number): Promise<Message> {
  const path = await notesPath();
  if (!classRefused) {
    const properties = [{ id: MESSAGE_CLASS, value: NOTE_CLASS }, ...(color === undefined ? [] : [{ id: NOTE_COLOR, value: String(color) }])];
    try {
      return await post<Message>(path, { ...note, singleValueExtendedProperties: properties });
    } catch (err) {
      if (!(err instanceof ApiError) || ![400, 403, 501].includes(err.status)) throw err;
    }
  }
  // Not every server lets a client pick the class, the note is then a plain message
  const created = await post<Message>(path, note);
  classRefused = true;
  return created;
}

export async function deleteNote(noteId: string): Promise<void> {
  return del(`${await notesPath()}/${noteId}`);
}

// Into Deleted Items. Returns the id the note has there, which restoreNote() takes.
export async function trashNote(noteId: string): Promise<string | undefined> {
  const moved = await post<Message>(`${await notesPath()}/${noteId}/move`, { destinationId: "deleteditems" });
  return moved?.id;
}

export async function restoreNote(trashedId: string): Promise<Message> {
  return post<Message>(`/me/messages/${trashedId}/move`, { destinationId: await getNotesFolderId() });
}

export async function patchNote(note: Message): Promise<Message> {
  const { id, ...props } = note;
  return patch<Message>(`${await notesPath()}/${id}`, props);
}

// Graph only updates body/subject of drafts, and Outlook notes aren't drafts
export function isNonDraftUpdateError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return /InvalidPropertyUpdateSentMessage|ErrorInvalidPropertySet/i.test(err.code || "")
    || /isDraft|sent message|only.*draft/i.test(err.message);
}

