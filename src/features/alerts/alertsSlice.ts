// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { AlertType } from "../../types/misc";

type AlertsState = { stack: AlertType[] };

const initialState: AlertsState = { stack: [] };

let counter = 0;

// Functions cannot live in the store, so they are kept here by alert id
const undoHandlers = new Map<number, () => void>();

export const hasUndoHandler = (id: number) => undoHandlers.has(id);

// Runs at most once
export function runUndoHandler(id: number) {
  const handler = undoHandlers.get(id);
  undoHandlers.delete(id);
  handler?.();
}

// Forget the handlers of alerts that are gone
export function pruneUndoHandlers(shown: number[]) {
  undoHandlers.forEach((_handler, id) => { if (!shown.includes(id)) undoHandlers.delete(id); });
}

// How long an alert stays without interaction, failures need time to be read
export function alertDuration(alert: Pick<AlertType, "duration" | "severity" | "undo">): number {
  if (alert.duration) return alert.duration;
  if (alert.severity === "error") return 15000;
  return alert.undo ? 8000 : 5000;
}

const alertsSlice = createSlice({
  name: "alerts",
  initialState,
  reducers: {
    pushAlert: {
      reducer(state, action: PayloadAction<AlertType>) {
        // Don't stack repeats
        const last = state.stack[state.stack.length - 1];
        const same = last && last.message === action.payload.message && last.severity === action.payload.severity
          && JSON.stringify(last.params || {}) === JSON.stringify(action.payload.params || {});
        if (same && !action.payload.undo) return;
        state.stack.push(action.payload);
        if (state.stack.length > 5) state.stack.shift();
      },
      prepare(alert?: Partial<AlertType>) {
        return { payload: { severity: "success" as const, ...(alert || {}), message: alert?.message || "Success", id: Date.now() * 100 + (counter++ % 100) } };
      },
    },
    removeAlert(state, action: PayloadAction<number>) {
      state.stack = state.stack.filter(alert => alert.id !== action.payload);
    },
  },
});

export const { pushAlert, removeAlert } = alertsSlice.actions;

// An alert with an Undo button for any action, dispatch the result
export function pushUndoAlert(alert: Partial<AlertType>, undo: () => void) {
  // The marker keeps it from being dropped as a repeat
  const action = pushAlert({ ...alert, undo: alert.undo || { ids: [] } });
  undoHandlers.set(action.payload.id, undo);
  return action;
}
// Old name, still used everywhere
export const pushAlertStack = pushAlert;
export const spliceAlertStack = removeAlert;
export default alertsSlice.reducer;
