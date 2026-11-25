// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useCallback, useEffect, useRef } from "react";

const PUSH_DELAY = 3000;
const RETRY_DELAY = 30000;
const MAX_RETRIES = 3;

type RoamingSync = {
  // What roams right now, changes exactly when something that roams does
  json: string;
  // The same, read at the time of the call
  current: () => string;
  // Reads the mailbox: undefined when it cannot be read right now, unsupported when it
  // never can, otherwise how to take over newer settings (if there are any) and
  // whether this side is ahead
  fetch: () => Promise<{ apply?: () => void; ahead: boolean } | { unsupported: true } | undefined>;
  push: () => Promise<boolean>;
  saveStamp: (stamp: number) => void;
};

// Keeps settings in step with the copy in the mailbox.
// Without one, or while offline, everything stays in the browser as before.
export default function useRoamingSync({ json, current, fetch, push, saveStamp }: RoamingSync) {
  // What the mailbox is known to hold
  const synced = useRef<string>();
  const previous = useRef(json);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // The mailbox does not take the settings, stop asking
  const unsupported = useRef(false);
  const retries = useRef(0);
  const mounted = useRef(true);

  const send = useCallback(async () => {
    timer.current = undefined;
    if (unsupported.current) return;
    const sent = current();
    if (await push()) {
      synced.current = sent;
      retries.current = 0;
      return;
    }
    // A newer change has its own timer. Offline, the next read sends it again.
    if (!mounted.current || timer.current || !navigator.onLine || retries.current >= MAX_RETRIES) return;
    retries.current++;
    timer.current = setTimeout(send, RETRY_DELAY * retries.current);
  }, []);

  const pull = useCallback(async () => {
    // Changes made here are on their way
    if (timer.current || unsupported.current) return;
    const result = await fetch();
    // Could not be read this time, the next occasion tries again
    if (!result) return;
    if ("unsupported" in result) {
      unsupported.current = true;
      return;
    }
    if (timer.current) return;
    result.apply?.();
    retries.current = 0;
    if (result.ahead) send();
    else synced.current = current();
  }, []);

  useEffect(() => {
    mounted.current = true;
    pull();
    const onVisibility = () => { if (document.visibilityState === "visible") pull(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", pull);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", pull);
      clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (json === previous.current) return;
    previous.current = json;
    if (json === synced.current) return;
    // Marks this side as newer even if the mailbox cannot be reached right now
    saveStamp(Date.now());
    retries.current = 0;
    clearTimeout(timer.current);
    timer.current = setTimeout(send, PUSH_DELAY);
  }, [json]);
}
