import { describe, expect, it, vi } from "vitest";
import { markSessionEnded, reloadWhenRestored } from "../restored";

describe("reloadWhenRestored", () => {
  it("reloads a page that comes back from the back/forward cache after sign-out", () => {
    const listeners: ((event: unknown) => void)[] = [];
    const reload = vi.fn();
    reloadWhenRestored({
      addEventListener: (type: string, listener: (event: unknown) => void) => { if (type === "pageshow") listeners.push(listener); },
      location: { reload },
    } as any);
    expect(listeners).toHaveLength(1);
    // Signed in: a restored page is still that of its user
    listeners[0]({ persisted: true });
    expect(reload).not.toHaveBeenCalled();
    markSessionEnded();
    // First display, not out of the cache
    listeners[0]({ persisted: false });
    expect(reload).not.toHaveBeenCalled();
    listeners[0]({ persisted: true });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
