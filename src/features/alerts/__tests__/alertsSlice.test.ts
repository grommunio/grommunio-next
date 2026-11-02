import { describe, expect, it, vi } from "vitest";
import reducer, { alertDuration, hasUndoHandler, pruneUndoHandlers, pushAlert, pushUndoAlert, removeAlert, runUndoHandler } from "../alertsSlice";

describe("alertsSlice", () => {
  it("does not stack repeats and keeps at most five", () => {
    let state = reducer(undefined, pushAlert({ message: "Saved" }));
    state = reducer(state, pushAlert({ message: "Saved" }));
    expect(state.stack).toHaveLength(1);
    for (let i = 0; i < 6; i++) state = reducer(state, pushAlert({ message: `Message ${i}` }));
    expect(state.stack).toHaveLength(5);
    state = reducer(state, removeAlert(state.stack[0].id));
    expect(state.stack).toHaveLength(4);
  });

  it("keeps failures longer than confirmations", () => {
    expect(alertDuration({ severity: "success" })).toBe(5000);
    expect(alertDuration({ severity: "success", undo: { ids: ["1"] } })).toBe(8000);
    expect(alertDuration({ severity: "error" })).toBeGreaterThanOrEqual(10000);
    expect(alertDuration({ severity: "error", duration: 3000 })).toBe(3000);
  });

  it("runs an undo callback once", () => {
    const undo = vi.fn();
    const first = pushUndoAlert({ message: "Note deleted" }, undo);
    const second = pushUndoAlert({ message: "Note deleted" }, vi.fn());
    let state = reducer(undefined, first);
    // Each one undoes something else, so the repeat is kept
    state = reducer(state, second);
    expect(state.stack).toHaveLength(2);
    expect(hasUndoHandler(first.payload.id)).toBe(true);
    runUndoHandler(first.payload.id);
    runUndoHandler(first.payload.id);
    expect(undo).toHaveBeenCalledTimes(1);
    pruneUndoHandlers([]);
    expect(hasUndoHandler(second.payload.id)).toBe(false);
  });
});
