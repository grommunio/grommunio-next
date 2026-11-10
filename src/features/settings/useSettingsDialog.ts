// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTypeDispatch, useTypeSelector } from "../../store";
import { browseSettings, showSettings } from "./settingsSlice";
import { lastSettingsPage, rememberSettingsPage, SettingsPage, settingsPageOf, withSettingsPage } from "./pages";

// Opens the settings from anywhere in the app
export function useSettingsDialog() {
  const dispatch = useTypeDispatch();
  const page = useTypeSelector(state => state.settings.dialogPage);
  const open = useCallback((next?: SettingsPage) => { dispatch(next ? showSettings(next) : browseSettings(lastSettingsPage())); }, [dispatch]);
  const close = useCallback(() => { dispatch(showSettings(null)); }, [dispatch]);
  return { page, open, close };
}

// Mirrors the open page in the URL, so a page can be linked and survives a reload.
// Used once, next to the dialog.
export function useSettingsUrl() {
  const dispatch = useTypeDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const page = useTypeSelector(state => state.settings.dialogPage);
  const urlPage = settingsPageOf(location.search);
  // What this hook last put into the URL
  const written = useRef<SettingsPage | null>(null);

  useEffect(() => {
    const write = () => navigate({ pathname: location.pathname, search: withSettingsPage(location.search, page), hash: location.hash }, { replace: true, state: location.state });
    if (urlPage === written.current) {
      if (page !== urlPage) {
        written.current = page;
        write();
      }
    } else if (urlPage) {
      // A link or a reload asks for a page
      written.current = urlPage;
      if (page !== urlPage) dispatch(showSettings(urlPage));
    } else if (page) {
      // Another navigation dropped the parameter
      write();
    } else {
      written.current = null;
    }
  }, [page, urlPage, location.pathname]);

  useEffect(() => { if (page) rememberSettingsPage(page); }, [page]);
}
