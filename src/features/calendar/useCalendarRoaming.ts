// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useMemo } from "react";
import { useStore } from "react-redux";
import { RootState, useTypeDispatch, useTypeSelector } from "../../store";
import { fetchRoaming, pushRoaming, roamingApplied } from "./calendarSlice";
import { saveRoamingStamp } from "./prefs";
import { roamingPrefs } from "./roaming";
import useRoamingSync from "../../hooks/useRoamingSync";

// Calendar preferences follow the user to every browser
export default function useCalendarRoaming() {
  const dispatch = useTypeDispatch();
  const store = useStore<RootState>();
  const prefs = useTypeSelector(state => state.calendar.prefs);
  const json = useMemo(() => JSON.stringify(roamingPrefs(prefs)), [prefs]);

  useRoamingSync({
    json,
    current: () => JSON.stringify(roamingPrefs(store.getState().calendar.prefs)),
    fetch: async () => {
      const result = await dispatch(fetchRoaming());
      if (!fetchRoaming.fulfilled.match(result)) return undefined;
      const { remote, ahead, unsupported } = result.payload;
      if (unsupported) return { unsupported: true };
      return { apply: remote ? () => dispatch(roamingApplied(remote)) : undefined, ahead };
    },
    push: async () => pushRoaming.fulfilled.match(await dispatch(pushRoaming())),
    saveStamp: saveRoamingStamp,
  });
}
