// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useCallback, useEffect, useRef } from "react";
import { useStore } from "react-redux";
import { RootState, useTypeDispatch, useTypeSelector } from "../../store";
import { fetchRoaming, pushRoaming, roamingApplied } from "./mailSlice";
import { selectRoamingJson } from "./selectors";
import { saveRoamingStamp } from "./prefs";

const PUSH_DELAY = 3000;

// Keeps preferences, favorites and pins in step with the copy in the mailbox.
// Without one, or while offline, everything stays in the browser as before.
export default function useMailRoaming() {
  const dispatch = useTypeDispatch();
  const store = useStore<RootState>();
  const json = useTypeSelector(selectRoamingJson);
  // What the mailbox is known to hold
  const synced = useRef<string>();
  const previous = useRef(json);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // The mailbox does not take the settings, stop asking
  const unsupported = useRef(false);

  const push = useCallback(async () => {
    timer.current = undefined;
    if (unsupported.current) return;
    const sent = selectRoamingJson(store.getState());
    const result = await dispatch(pushRoaming());
    if (pushRoaming.fulfilled.match(result)) synced.current = sent;
  }, []);

  const pull = useCallback(async () => {
    // Changes made here are on their way
    if (timer.current || unsupported.current) return;
    const result = await dispatch(fetchRoaming());
    if (!fetchRoaming.fulfilled.match(result)) {
      if (navigator.onLine) unsupported.current = true;
      return;
    }
    if (timer.current) return;
    const { remote, ahead } = result.payload;
    if (remote) dispatch(roamingApplied(remote));
    if (ahead) push();
    else synced.current = selectRoamingJson(store.getState());
  }, []);

  useEffect(() => {
    pull();
    const onVisibility = () => { if (document.visibilityState === "visible") pull(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (json === previous.current) return;
    previous.current = json;
    if (json === synced.current) return;
    // Marks this side as newer even if the mailbox cannot be reached right now
    saveRoamingStamp(Date.now());
    clearTimeout(timer.current);
    timer.current = setTimeout(push, PUSH_DELAY);
  }, [json]);
}
