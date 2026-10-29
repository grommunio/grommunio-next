// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { User } from "microsoft-graph";

export type SessionState = {
  authenticated: boolean;
  // Token renewal needs the user, requests wait until they signed in again
  expired: boolean;
  me: User;
};

const initialState: SessionState = {
  authenticated: false,
  expired: false,
  me: {},
};

const sessionSlice = createSlice({
  name: "session",
  initialState,
  reducers: {
    setMe(state, action: PayloadAction<User | null>) {
      state.me = action.payload || {};
      state.authenticated = Boolean(action.payload);
      state.expired = false;
    },
    setSessionExpired(state, action: PayloadAction<boolean>) {
      state.expired = action.payload;
    },
  },
});

export const { setMe, setSessionExpired } = sessionSlice.actions;
export default sessionSlice.reducer;
