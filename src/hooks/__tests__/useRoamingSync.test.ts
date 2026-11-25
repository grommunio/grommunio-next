import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import useRoamingSync from "../useRoamingSync";

type Fetched = { apply?: () => void; ahead: boolean } | { unsupported: true } | undefined;

const setup = (results: Fetched[], pushes: boolean[] = []) => {
  const fetch = vi.fn(async () => results.length > 1 ? results.shift() : results[0]);
  const push = vi.fn(async () => pushes.length > 1 ? pushes.shift()! : pushes[0] ?? true);
  const saveStamp = vi.fn();
  let json = "a";
  const hook = renderHook(() => useRoamingSync({ json, current: () => json, fetch, push, saveStamp }));
  const change = (next: string) => { json = next; hook.rerender(); };
  return { fetch, push, saveStamp, change, hook };
};

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });

describe("useRoamingSync", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("reads again after a read that failed", async () => {
    const { fetch, push, change } = setup([undefined, { ahead: false }]);
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    await show();
    expect(fetch).toHaveBeenCalledTimes(2);
    change("b");
    await wait(3000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("stops asking a mailbox that cannot keep the settings", async () => {
    const { fetch, push, change } = setup([{ unsupported: true }]);
    await flush();
    await show();
    expect(fetch).toHaveBeenCalledTimes(1);
    change("b");
    await wait(3000);
    expect(push).not.toHaveBeenCalled();
  });

  it("sends a change again when it could not be written", async () => {
    const { push, change, saveStamp } = setup([{ ahead: false }], [false, false, true]);
    await flush();
    change("b");
    await wait(3000);
    expect(saveStamp).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
    await wait(30000);
    expect(push).toHaveBeenCalledTimes(2);
    await wait(60000);
    expect(push).toHaveBeenCalledTimes(3);
    await wait(600000);
    expect(push).toHaveBeenCalledTimes(3);
  });

  it("gives up after a few attempts until the mailbox is read again", async () => {
    const { push, change } = setup([{ ahead: false }, { ahead: true }], [false]);
    await flush();
    change("b");
    await wait(3000 + 30000 + 60000 + 90000);
    expect(push).toHaveBeenCalledTimes(4);
    await wait(600000);
    expect(push).toHaveBeenCalledTimes(4);
    await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(0); });
    expect(push).toHaveBeenCalledTimes(5);
  });

  it("sends what is ahead of the mailbox and takes over what is newer there", async () => {
    const apply = vi.fn();
    const { push } = setup([{ apply, ahead: true }]);
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
  });
});
