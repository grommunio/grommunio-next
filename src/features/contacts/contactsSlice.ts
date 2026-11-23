// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSelector, createSlice, PayloadAction, ThunkAction, ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import type { Contact, ContactFolder } from "microsoft-graph";
import type { RootState } from "../../store";
import * as api from "../../api/contacts";
import { ApiError } from "../../api/graph";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import { folderWithDescendants, mergeContacts } from "./contactUtils";
import { preparePhoto } from "./photo";

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);
type ThunkApi = { state: RootState; rejectValue: string };
type AppThunk = ThunkAction<void, RootState, unknown, UnknownAction>;

export const ALL_CONTACTS = "all";
export const DEFAULT_CONTACTS = api.DEFAULT_CONTACTS;

export type ContactList = {
  key: string;
  folderId?: string;
  ids: string[];
  total?: number;
  loading: boolean;
  loaded: boolean;
  error?: string;
};

export type ContactsState = {
  folders: ContactFolder[];
  foldersLoaded: boolean;
  contacts: Record<string, Contact>;
  lists: Record<string, ContactList>;
  // null when the contact has no photo
  photos: Record<string, string | null>;
  selection: string[];
  // all contacts loaded, for recipient suggestions
  allLoaded: boolean;
  allLoading: boolean;
};

export const contactListKey = (folderId?: string) => folderId || ALL_CONTACTS;

export const loadContactFolders = createAsyncThunk<ContactFolder[], void, ThunkApi>(
  "contacts/loadFolders",
  async (_arg, { rejectWithValue }) => {
    try {
      return await api.getContactFolders();
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

async function allFolderIds(state: RootState): Promise<string[]> {
  const folders = state.contacts.foldersLoaded ? state.contacts.folders : await api.getContactFolders();
  return folders.map(f => f.id!).filter(Boolean);
}

export const loadContacts = createAsyncThunk<{ key: string; contacts: Contact[]; total?: number }, { folderId?: string; force?: boolean }, ThunkApi>(
  "contacts/loadContacts",
  async ({ folderId }, { getState, rejectWithValue }) => {
    const key = contactListKey(folderId);
    try {
      // "All contacts" aggregates the default folder and every contact folder
      if (key === ALL_CONTACTS) {
        const contacts = await api.getContactsOfFolders(await allFolderIds(getState()));
        return { key, contacts, total: contacts.length };
      }
      // Folders are read completely as well, the list is sorted on the client
      const contacts = await api.getContacts(folderId);
      return { key, contacts, total: contacts.length };
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  {
    condition: ({ folderId, force }, { getState }) => {
      const list = getState().contacts.lists[contactListKey(folderId)];
      return !list || (force && !list.loading) || (!list.loaded && !list.loading);
    },
  },
);

export const loadAllContacts = createAsyncThunk<Contact[], void, ThunkApi>(
  "contacts/loadAll",
  async (_arg, { getState, rejectWithValue }) => {
    try {
      return await api.getContactsOfFolders(await allFolderIds(getState()));
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
  { condition: (_arg, { getState }) => !getState().contacts.allLoaded && !getState().contacts.allLoading },
);

export const loadContact = createAsyncThunk<Contact, string, ThunkApi>(
  "contacts/loadContact",
  async (id, { rejectWithValue }) => {
    try {
      return await api.getContact(id);
    } catch (err) {
      return rejectWithValue(errorMessage(err));
    }
  },
);

// Blob URLs stay allocated until they are revoked
const setContactPhoto = (id: string, url: string | null): AppThunk => (dispatch, getState) => {
  const previous = getState().contacts.photos[id];
  if (previous && previous !== url) URL.revokeObjectURL(previous);
  dispatch(contactsSlice.actions.photoLoaded({ id, url }));
};

// The contact itself is saved at this point, so a failing photo must not fail the save
async function uploadPhoto(id: string, photo: File, dispatch: ThunkDispatch<RootState, unknown, UnknownAction>): Promise<boolean> {
  try {
    const image = await preparePhoto(photo);
    await api.putContactPhoto(id, image);
    dispatch(setContactPhoto(id, URL.createObjectURL(image)));
    return true;
  } catch {
    return false;
  }
}

// t("Contact saved")
const savedAlert = (photoOk: boolean) => photoOk
  ? pushAlertStack({ message: "Contact saved", severity: "success" })
  // t("Contact saved, but the photo could not be uploaded")
  : pushAlertStack({ message: "Contact saved, but the photo could not be uploaded", severity: "warning" });

export const createContact = createAsyncThunk<{ contact: Contact; folderId?: string }, { contact: Contact; folderId?: string; photo?: File }, ThunkApi>(
  "contacts/create",
  async ({ contact, folderId, photo }, { dispatch, rejectWithValue }) => {
    try {
      const target = !folderId || folderId === ALL_CONTACTS ? DEFAULT_CONTACTS : folderId;
      const created = await api.postContact(contact, target);
      dispatch(savedAlert(!photo || !created.id || await uploadPhoto(created.id, photo, dispatch)));
      return { contact: created, folderId: target };
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const updateContact = createAsyncThunk<Contact, { contact: Contact; photo?: File }, ThunkApi>(
  "contacts/update",
  async ({ contact, photo }, { dispatch, rejectWithValue }) => {
    try {
      // Nothing but the photo changed
      const updated = Object.keys(contact).length > 1 ? await api.patchContact(contact) : contact;
      dispatch(savedAlert(!photo || !contact.id || await uploadPhoto(contact.id, photo, dispatch)));
      return updated;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

const contactsOfFolders = (contacts: Record<string, Contact>, folderIds: Set<string>) =>
  Object.keys(contacts).filter(id => folderIds.has(contacts[id].parentFolderId || ""));

// Fulfils with the ids that are gone, so a partial failure still updates the list
export const deleteContacts = createAsyncThunk<string[], string[], ThunkApi>(
  "contacts/delete",
  async (ids, { dispatch, getState, rejectWithValue }) => {
    const { ok, failed, error } = await api.deleteContactsBulk(ids);
    if (ok.length === 0) {
      dispatch(pushAlertStack({ message: error || "Could not delete the contact", severity: "error" }));
      return rejectWithValue(error || "Could not delete the contact");
    }
    const { photos } = getState().contacts;
    ok.forEach(id => { if (photos[id]) URL.revokeObjectURL(photos[id]!); });
    // t("Could not delete the contact") t("Contact deleted") t("{{count}} contacts deleted") t("{{count}} contacts deleted, {{failed}} could not be deleted")
    if (failed) dispatch(pushAlertStack({ message: "{{count}} contacts deleted, {{failed}} could not be deleted", params: { count: ok.length, failed }, severity: "warning" }));
    else dispatch(pushAlertStack({ message: ok.length === 1 ? "Contact deleted" : "{{count}} contacts deleted", params: { count: ok.length }, severity: "success" }));
    return ok;
  },
);

const photoRequests = new Set<string>();
let photoSlots = 3;
const photoQueue: Array<() => void> = [];

// A missing photo is remembered as null. Other errors leave no trace, so a later attempt can retry.
export const loadContactPhoto = createAsyncThunk<{ id: string; url: string | null }, string, ThunkApi>(
  "contacts/loadPhoto",
  async (id) => {
    photoRequests.add(id);
    if (photoSlots > 0) photoSlots--;
    else await new Promise<void>(resolve => photoQueue.push(resolve));
    try {
      return { id, url: await api.getContactPhoto(id) };
    } finally {
      photoRequests.delete(id);
      const next = photoQueue.shift();
      if (next) next(); else photoSlots++;
    }
  },
  { condition: (id, { getState }) => getState().contacts.photos[id] === undefined && !photoRequests.has(id) },
);

export const setContactsFavorite = createAsyncThunk<{ ids: string[]; favorite: boolean }, { ids: string[]; favorite: boolean }, ThunkApi>(
  "contacts/setFavorite",
  async ({ ids, favorite }, { dispatch, rejectWithValue }) => {
    let error: string | undefined;
    const done = await api.runLimited(ids, api.MAILBOX_CONCURRENCY, id => api.patchContactFavorite(id, favorite).then(() => id, err => { error = errorMessage(err); return null; }));
    const ok = done.filter((id): id is string => id !== null);
    if (error) dispatch(pushAlertStack({ message: error, severity: "error" }));
    return ok.length ? { ids: ok, favorite } : rejectWithValue(error || "");
  },
);

// Adds the category to, or removes it from, every given contact
export const categorizeContacts = createAsyncThunk<Contact[], { ids: string[]; category: string; add: boolean }, ThunkApi>(
  "contacts/categorize",
  async ({ ids, category, add }, { dispatch, getState, rejectWithValue }) => {
    const { contacts } = getState().contacts;
    const patches = ids.map(id => contacts[id]).filter(Boolean)
      .filter(c => Boolean(c.categories?.includes(category)) !== add)
      .map(c => ({ id: c.id, categories: add ? [...(c.categories || []), category] : c.categories!.filter(x => x !== category) }));
    if (patches.length === 0) return [];
    const { ok, error } = await api.patchContactsBulk(patches);
    if (error) dispatch(pushAlertStack({ message: error, severity: "error" }));
    return ok.length ? ok : rejectWithValue(error || "");
  },
);

type Moved = { removed: string[]; created: Contact[]; folderId: string };

// Graph has no move for contacts: each one is created again in the target folder and, for a move, deleted afterwards
export const moveContacts = createAsyncThunk<Moved, { ids: string[]; folderId: string; copy?: boolean }, ThunkApi>(
  "contacts/move",
  async ({ ids, folderId, copy }, { dispatch, getState, rejectWithValue }) => {
    let error: string | undefined;
    const results = await api.runLimited(ids, api.MAILBOX_CONCURRENCY, id =>
      (copy ? api.copyContact(id, folderId) : api.moveContact(id, folderId)).then(contact => ({ id, contact }), err => { error = errorMessage(err); return null; }));
    const done = results.filter((r): r is { id: string; contact: Contact } => r !== null);
    const failed = ids.length - done.length;
    if (done.length === 0) {
      dispatch(pushAlertStack({ message: error || "Could not move the contact", severity: "error" }));
      return rejectWithValue(error || "Could not move the contact");
    }
    if (!copy) {
      const { photos } = getState().contacts;
      done.forEach(({ id }) => { if (photos[id]) URL.revokeObjectURL(photos[id]!); });
    }
    // t("Could not move the contact") t("Contact moved") t("Contact copied") t("{{count}} contacts moved") t("{{count}} contacts copied")
    // t("{{count}} contacts moved, {{failed}} failed") t("{{count}} contacts copied, {{failed}} failed")
    const message = !failed && done.length === 1 ? (copy ? "Contact copied" : "Contact moved")
      : (copy ? "{{count}} contacts copied" : "{{count}} contacts moved") + (failed ? ", {{failed}} failed" : "");
    dispatch(pushAlertStack({ message, params: { count: done.length, failed }, severity: failed ? "warning" : "success" }));
    return { removed: copy ? [] : done.map(r => r.id), created: done.map(r => r.contact), folderId };
  },
);

type Merged = { updated: Contact[]; removed: string[] };

// Each group keeps one contact, takes over what the others know and deletes those afterwards
export const mergeDuplicates = createAsyncThunk<Merged, Array<{ keep: string; remove: string[] }>, ThunkApi>(
  "contacts/mergeDuplicates",
  async (groups, { dispatch, getState, rejectWithValue }) => {
    const { contacts, photos } = getState().contacts;
    const merged: Merged = { updated: [], removed: [] };
    let failed = 0;
    let error: string | undefined;
    for (const group of groups) {
      const keep = contacts[group.keep];
      const others = group.remove.map(id => contacts[id]).filter(Boolean);
      if (!keep || others.length === 0) continue;
      try {
        const patch = mergeContacts(keep, others);
        if (Object.keys(patch).length) merged.updated.push({ ...await api.patchContact({ id: keep.id, ...patch }), ...patch, id: keep.id });
        if (!await api.getContactPhotoBlob(keep.id!).catch(() => true)) {
          for (const other of others) {
            const photo = await api.getContactPhotoBlob(other.id!).catch(() => null);
            if (!photo) continue;
            await api.putContactPhoto(keep.id!, photo).then(() => dispatch(setContactPhoto(keep.id!, URL.createObjectURL(photo))), () => undefined);
            break;
          }
        }
        const result = await api.deleteContactsBulk(others.map(o => o.id!));
        merged.removed.push(...result.ok);
        if (result.failed) { failed++; error = error || result.error; }
      } catch (err) {
        failed++;
        error = error || errorMessage(err);
      }
    }
    merged.removed.forEach(id => { if (photos[id]) URL.revokeObjectURL(photos[id]!); });
    if (merged.removed.length === 0 && failed) {
      dispatch(pushAlertStack({ message: error || "Could not merge the contacts", severity: "error" }));
      return rejectWithValue(error || "Could not merge the contacts");
    }
    // t("Could not merge the contacts") t("{{count}} duplicates merged") t("{{count}} duplicates merged, {{failed}} groups failed")
    dispatch(pushAlertStack({ message: "{{count}} duplicates merged" + (failed ? ", {{failed}} groups failed" : ""), params: { count: merged.removed.length, failed }, severity: failed ? "warning" : "success" }));
    return merged;
  },
);

export const createContactFolder = createAsyncThunk<ContactFolder, { displayName: string; parentFolderId?: string }, ThunkApi>(
  "contacts/createFolder",
  async ({ displayName, parentFolderId }, { dispatch, rejectWithValue }) => {
    try {
      return await api.postContactFolder(displayName, parentFolderId);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const renameContactFolder = createAsyncThunk<ContactFolder, { id: string; displayName: string }, ThunkApi>(
  "contacts/renameFolder",
  async ({ id, displayName }, { dispatch, rejectWithValue }) => {
    try {
      return await api.patchContactFolder(id, displayName);
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

export const deleteContactFolder = createAsyncThunk<string, string, ThunkApi>(
  "contacts/deleteFolder",
  async (id, { dispatch, getState, rejectWithValue }) => {
    try {
      await api.deleteContactFolder(id);
      const { folders, contacts, photos } = getState().contacts;
      contactsOfFolders(contacts, folderWithDescendants(folders, id)).forEach(c => { if (photos[c]) URL.revokeObjectURL(photos[c]!); });
      return id;
    } catch (err) {
      dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
      return rejectWithValue(errorMessage(err));
    }
  },
);

const initialState: ContactsState = {
  folders: [],
  foldersLoaded: false,
  contacts: {},
  lists: {},
  photos: {},
  selection: [],
  allLoaded: false,
  allLoading: false,
};

const byName = (a: Contact, b: Contact) => (a.displayName || "").localeCompare(b.displayName || "", undefined, { sensitivity: "base" });

function merge(state: ContactsState, contacts: Contact[]) {
  contacts.forEach(c => { if (c.id) state.contacts[c.id] = { ...state.contacts[c.id], ...c }; });
}

function removeContacts(state: ContactsState, ids: string[]) {
  const set = new Set(ids);
  Object.values(state.lists).forEach(list => {
    const before = list.ids.length;
    list.ids = list.ids.filter(id => !set.has(id));
    if (list.total !== undefined) list.total -= before - list.ids.length;
  });
  ids.forEach(id => { delete state.contacts[id]; delete state.photos[id]; });
  state.selection = state.selection.filter(id => !set.has(id));
}

// folderId is DEFAULT_CONTACTS for the default folder
function addContact(state: ContactsState, contact: Contact, folderId: string) {
  merge(state, [contact]);
  Object.values(state.lists).forEach(list => {
    if (contact.id && (list.key === ALL_CONTACTS || list.key === folderId) && !list.ids.includes(contact.id)) {
      list.ids = [...list.ids, contact.id].sort((a, b) => byName(state.contacts[a], state.contacts[b]));
      if (list.total !== undefined) list.total += 1;
    }
  });
}

const contactsSlice = createSlice({
  name: "contacts",
  initialState,
  reducers: {
    setContactSelection(state, action: PayloadAction<string[]>) { state.selection = action.payload; },
    toggleContactSelection(state, action: PayloadAction<string>) {
      const idx = state.selection.indexOf(action.payload);
      if (idx === -1) state.selection.push(action.payload); else state.selection.splice(idx, 1);
    },
    photoLoaded(state, action: PayloadAction<{ id: string; url: string | null }>) { state.photos[action.payload.id] = action.payload.url; },
  },
  extraReducers: builder => {
    builder
      .addCase(loadContactFolders.fulfilled, (state, action) => {
        state.folders = action.payload;
        state.foldersLoaded = true;
      })
      .addCase(loadContacts.pending, (state, action) => {
        const key = contactListKey(action.meta.arg.folderId);
        state.lists[key] = { ...(state.lists[key] || { key, folderId: action.meta.arg.folderId, ids: [], loaded: false }), loading: true, error: undefined };
      })
      .addCase(loadContacts.fulfilled, (state, action) => {
        const list = state.lists[action.payload.key];
        if (!list) return;
        merge(state, action.payload.contacts);
        list.ids = action.payload.contacts.map(c => c.id!).filter(Boolean);
        list.total = action.payload.total;
        list.loading = false;
        list.loaded = true;
        // The aggregated list is what recipient suggestions need as well
        if (list.key === ALL_CONTACTS) state.allLoaded = true;
      })
      .addCase(loadContacts.rejected, (state, action) => {
        const list = state.lists[contactListKey(action.meta.arg.folderId)];
        if (list) { list.loading = false; list.loaded = true; list.error = action.payload || action.error.message; }
      })
      .addCase(loadAllContacts.pending, state => { state.allLoading = true; })
      .addCase(loadAllContacts.rejected, state => { state.allLoading = false; })
      .addCase(loadAllContacts.fulfilled, (state, action) => {
        merge(state, action.payload);
        state.allLoaded = true;
        state.allLoading = false;
      })
      .addCase(loadContact.fulfilled, (state, action) => { merge(state, [action.payload]); })
      .addCase(createContact.fulfilled, (state, action) => {
        const { contact, folderId } = action.payload;
        addContact(state, contact, !folderId || folderId === ALL_CONTACTS ? DEFAULT_CONTACTS : folderId);
      })
      .addCase(updateContact.fulfilled, (state, action) => {
        merge(state, [action.payload]);
        Object.values(state.lists).forEach(list => { list.ids.sort((a, b) => byName(state.contacts[a], state.contacts[b])); });
      })
      .addCase(deleteContacts.fulfilled, (state, action) => { removeContacts(state, action.payload); })
      .addCase(moveContacts.fulfilled, (state, action) => {
        removeContacts(state, action.payload.removed);
        action.payload.created.forEach(c => addContact(state, c, action.payload.folderId));
      })
      .addCase(mergeDuplicates.fulfilled, (state, action) => {
        merge(state, action.payload.updated);
        removeContacts(state, action.payload.removed);
      })
      .addCase(setContactsFavorite.fulfilled, (state, action) => {
        action.payload.ids.forEach(id => {
          if (state.contacts[id]) state.contacts[id].singleValueExtendedProperties = [{ id: api.FAVORITE_PROPERTY, value: String(action.payload.favorite) }];
        });
      })
      .addCase(categorizeContacts.fulfilled, (state, action) => { merge(state, action.payload); })
      .addCase(loadContactPhoto.fulfilled, (state, action) => { state.photos[action.payload.id] = action.payload.url; })
      .addCase(createContactFolder.fulfilled, (state, action) => {
        state.folders = [...state.folders, { ...action.payload, parentFolderId: action.payload.parentFolderId || action.meta.arg.parentFolderId }];
      })
      .addCase(renameContactFolder.fulfilled, (state, action) => {
        state.folders = state.folders.map(f => f.id === action.payload.id ? { ...f, ...action.payload } : f);
      })
      .addCase(deleteContactFolder.fulfilled, (state, action) => {
        const removed = folderWithDescendants(state.folders, action.payload);
        state.folders = state.folders.filter(f => !removed.has(f.id!));
        Object.keys(state.lists).filter(k => removed.has(k)).forEach(k => delete state.lists[k]);
        // The server deletes the contacts along with their folder
        removeContacts(state, contactsOfFolders(state.contacts, removed));
      });
  },
});

export const { setContactSelection, toggleContactSelection } = contactsSlice.actions;
export default contactsSlice.reducer;

export const selectAllContacts = createSelector([(state: RootState) => state.contacts.contacts], contacts => Object.values(contacts).sort(byName));

// Lower case, to tell whether somebody is already a contact
export const selectContactAddresses = createSelector([(state: RootState) => state.contacts.contacts], contacts =>
  new Set(Object.values(contacts).flatMap(c => (c.emailAddresses || []).map(e => (e.address || "").toLowerCase()).filter(Boolean))));

export const makeSelectContactList = (key: string) => createSelector(
  [(state: RootState) => state.contacts.lists[key], (state: RootState) => state.contacts.contacts],
  (list, contacts): Contact[] => list ? list.ids.map(id => contacts[id]).filter(Boolean) : [],
);
