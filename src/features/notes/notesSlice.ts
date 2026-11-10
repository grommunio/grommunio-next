// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { Message } from "microsoft-graph";
import type { RootState } from "../../store";
import * as api from "../../api/notes";
import { ApiError } from "../../api/graph";
import { pushAlertStack } from "../../features/alerts/alertsSlice";

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);
type ThunkApi = { state: RootState; rejectValue: string };

export type NoteColor = "yellow" | "green" | "pink" | "blue" | "purple" | "gray";
// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Yellow")
// t("Green")
// t("Pink")
// t("Blue")
// t("Purple")
// t("Gray")
export const NOTE_COLORS: Record<NoteColor, { light: string; dark: string; label: string }> = {
  yellow: { light: "#fff4b8", dark: "#5c4d12", label: "Yellow" },
  green: { light: "#d3f3c5", dark: "#2f4d24", label: "Green" },
  pink: { light: "#ffd6e7", dark: "#5a2a3c", label: "Pink" },
  blue: { light: "#cfe6ff", dark: "#1f3a57", label: "Blue" },
  purple: { light: "#e5d9ff", dark: "#3d2d5e", label: "Purple" },
  gray: { light: "#e6e8eb", dark: "#3a3d42", label: "Gray" },
};

// What Outlook stores for a color. It has no purple, which it shows as pink.
const MAPI_COLORS: Record<NoteColor, number> = { blue: 0, green: 1, pink: 2, yellow: 3, gray: 4, purple: 2 };
const FROM_MAPI: NoteColor[] = ["blue", "green", "pink", "yellow", "gray"];

// The color saved with the note wins. The browser's copy only tells apart what Outlook cannot store.
export function noteColor(note: Message, cache: Record<string, NoteColor>): NoteColor {
  const local = note.id ? cache[note.id] : undefined;
  const stored = api.noteColorValue(note);
  if (stored === undefined || !FROM_MAPI[stored]) return local || "yellow";
  return local && MAPI_COLORS[local] === stored ? local : FROM_MAPI[stored];
}

export type NotesState = {
  notes: Message[];
  loaded: boolean;
  loading: boolean;
  // Copy of the colors for servers that do not store them, and for purple
  colors: Record<string, NoteColor>;
  // Non-drafts get saved as new notes: old id -> new id
  replaced: Record<string, string>;
  error?: string;
};

const COLORS_KEY = "notes.colors";
const loadColors = (): Record<string, NoteColor> => { try { return JSON.parse(window.localStorage.getItem(COLORS_KEY) || "{}"); } catch { return {}; } };

export const loadNotes = createAsyncThunk<Message[], void, ThunkApi>("notes/load", async (_a, { rejectWithValue }) => {
  try { return await api.getNotes(); } catch (err) { return rejectWithValue(errorMessage(err)); }
});

// First line goes into the subject so other clients show a title
export function noteSubject(html: string): string {
  const doc = document.implementation.createHTMLDocument("");
  // Block ends become line breaks so the first paragraph is the title
  doc.body.innerHTML = html.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n");
  const text = (doc.body.textContent || "").trim();
  const first = text.split("\n").map(l => l.trim()).find(Boolean) || "";
  return first.length > 80 ? first.slice(0, 79) + "…" : first;
}

export const isEmptyNote = (html: string): boolean => !noteSubject(html) && !/<(img|table|hr|video|audio)\b/i.test(html);

// Title and the text after it. The title is the first line, so the preview would repeat it.
export function notePreview(note: Message): { title: string; preview: string } {
  const text = (note.bodyPreview || "").replace(/\s+/g, " ").trim();
  let title = (note.subject || "").replace(/\s+/g, " ").trim();
  // Empty notes used to be saved under this subject
  if (title === "Note" && !text) title = "";
  const cut = title.endsWith("…");
  const head = cut ? title.slice(0, -1) : title;
  if (!head || !text.startsWith(head)) return { title, preview: text };
  const rest = text.slice(head.length).trim();
  return { title, preview: cut && rest ? "…" + rest : rest };
}

export const createNote = createAsyncThunk<Message, { content: string }, ThunkApi>("notes/create", async ({ content }, { dispatch, rejectWithValue }) => {
  try {
    return await api.postNote({ subject: noteSubject(content), body: { contentType: "html", content } });
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export type NoteSaved = { note: Message; replacedId?: string };

export const updateNote = createAsyncThunk<NoteSaved, { id: string; content: string }, ThunkApi>("notes/update", async ({ id, content }, { dispatch, getState, rejectWithValue }) => {
  const props: Message = { subject: noteSubject(content), body: { contentType: "html", content } };
  const existing = getState().notes.notes.find(n => n.id === id);
  try {
    if (existing?.isDraft !== false) {
      try {
        return { note: await api.patchNote({ id, ...props }) };
      } catch (err) {
        if (!api.isNonDraftUpdateError(err)) throw err;
      }
    }
    // Not a draft (created in Outlook?), replace it with a new draft
    const color = existing ? MAPI_COLORS[noteColor(existing, getState().notes.colors)] : undefined;
    const note = await api.postNote({ ...props, categories: existing?.categories || undefined }, color);
    try {
      await api.deleteNote(id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) {
        // Keep the original rather than two copies of the note
        if (note.id) await api.deleteNote(note.id).catch(() => undefined);
        throw err;
      }
    }
    return { note, replacedId: id };
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const deleteNote = createAsyncThunk<string, string, ThunkApi>("notes/delete", async (id, { dispatch, rejectWithValue }) => {
  try { await api.deleteNote(id); return id; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const setNoteColor = createAsyncThunk<void, { id: string; color: NoteColor }, ThunkApi>("notes/setColor", async ({ id, color }, { dispatch }) => {
  dispatch(notesSlice.actions.colorSet({ id, color }));
  try {
    await api.patchNoteColor(id, MAPI_COLORS[color]);
  } catch {
    // Servers without extended properties keep the color in this browser only
  }
});

const initialState: NotesState = { notes: [], loaded: false, loading: false, colors: loadColors(), replaced: {} };

const notesSlice = createSlice({
  name: "notes",
  initialState,
  reducers: {
    colorSet(state, action: PayloadAction<{ id: string; color: NoteColor }>) {
      const { id, color } = action.payload;
      state.colors[id] = color;
      window.localStorage.setItem(COLORS_KEY, JSON.stringify(state.colors));
      const note = state.notes.find(n => n.id === id);
      if (note) note.singleValueExtendedProperties = [{ id: api.NOTE_COLOR, value: String(MAPI_COLORS[color]) }];
    },
  },
  extraReducers: builder => {
    builder
      .addCase(loadNotes.pending, state => { state.loading = true; state.error = undefined; })
      .addCase(loadNotes.fulfilled, (state, action) => { state.notes = action.payload; state.loaded = true; state.loading = false; })
      .addCase(loadNotes.rejected, (state, action) => { state.loading = false; state.error = action.payload || action.error.message || "Error"; })
      .addCase(createNote.fulfilled, (state, action) => { state.notes.unshift(action.payload); })
      .addCase(updateNote.fulfilled, (state, action) => {
        const { note, replacedId } = action.payload;
        if (replacedId && note.id) {
          state.replaced[replacedId] = note.id;
          state.notes = state.notes.map(n => n.id === replacedId ? { ...note, singleValueExtendedProperties: note.singleValueExtendedProperties || n.singleValueExtendedProperties } : n);
          if (state.colors[replacedId]) {
            state.colors[note.id] = state.colors[replacedId];
            delete state.colors[replacedId];
            window.localStorage.setItem(COLORS_KEY, JSON.stringify(state.colors));
          }
        } else {
          // The answer comes without the extended properties
          state.notes = state.notes.map(n => n.id === note.id ? { ...n, ...note, singleValueExtendedProperties: note.singleValueExtendedProperties || n.singleValueExtendedProperties } : n);
        }
        state.notes.sort((a, b) => (b.lastModifiedDateTime || "").localeCompare(a.lastModifiedDateTime || ""));
      })
      .addCase(deleteNote.fulfilled, (state, action) => {
        state.notes = state.notes.filter(n => n.id !== action.payload);
        delete state.colors[action.payload];
        window.localStorage.setItem(COLORS_KEY, JSON.stringify(state.colors));
      });
  },
});

export default notesSlice.reducer;
