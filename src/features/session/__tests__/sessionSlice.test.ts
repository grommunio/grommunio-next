import { describe, expect, it } from "vitest";
import reducer, { setMe, setSessionExpired } from "../sessionSlice";

describe("sessionSlice", () => {
  it("marks the session expired until the user is set again", () => {
    let state = reducer(undefined, setMe({ id: "1" }));
    expect(state.authenticated).toBe(true);
    state = reducer(state, setSessionExpired(true));
    expect(state.expired).toBe(true);
    expect(state.authenticated).toBe(true);
    state = reducer(state, setMe({ id: "1" }));
    expect(state.expired).toBe(false);
  });
});
