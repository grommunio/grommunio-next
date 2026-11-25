// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useStore } from "react-redux";
import { RootState, useTypeDispatch, useTypeSelector } from "../../store";
import { fetchRoaming, pushRoaming, roamingApplied } from "./mailSlice";
import { selectRoamingJson } from "./selectors";
import { saveRoamingStamp } from "./prefs";
import useRoamingSync from "../../hooks/useRoamingSync";

// Preferences, favorites and pins follow the user to every browser
export default function useMailRoaming() {
  const dispatch = useTypeDispatch();
  const store = useStore<RootState>();
  const json = useTypeSelector(selectRoamingJson);

  useRoamingSync({
    json,
    current: () => selectRoamingJson(store.getState()),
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
