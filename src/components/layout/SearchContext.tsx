// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";

// The top bar search box searches whatever module is shown. Modules register a
// handler with useGlobalSearch() and the box only renders while one exists.
export type SearchHandler = {
  placeholder: string;
  onSearch: (query: string) => void;
  onClear?: () => void;
};

type SearchContextValue = {
  handler: SearchHandler | null;
  setHandler: (handler: SearchHandler | null) => void;
  // Text in the box
  query: string;
  setQuery: (query: string) => void;
  // Runs the search and keeps it in the URL as ?q=
  submit: (query: string) => void;
  clear: () => void;
};

const SearchContext = createContext<SearchContextValue>({
  handler: null,
  setHandler: () => undefined,
  query: "",
  setQuery: () => undefined,
  submit: () => undefined,
  clear: () => undefined,
});

const QUERY_PARAM = "q";

export function withQuery(search: string, query: string): string {
  const params = new URLSearchParams(search);
  if (query) params.set(QUERY_PARAM, query);
  else params.delete(QUERY_PARAM);
  const result = params.toString();
  return result ? "?" + result : "";
}

export function SearchProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [handler, setHandlerState] = useState<SearchHandler | null>(null);
  const [query, setQueryState] = useState("");
  const urlQuery = new URLSearchParams(location.search).get(QUERY_PARAM) || "";
  // What the module shows results for
  const applied = useRef("");
  // Modules may redirect on load and drop the query string
  const initial = useRef(urlQuery);
  // History entry the search was started from, going back to it ends the search
  const origin = useRef<string | null>(null);
  const dropUrlQuery = useRef(false);

  const setHandler = useCallback((next: SearchHandler | null) => {
    if (!next) {
      applied.current = "";
      setQueryState("");
    }
    setHandlerState(next);
  }, []);

  // Modules call this with "" when they leave their search by themselves
  const setQuery = useCallback((value: string) => {
    if (!value && applied.current) {
      applied.current = "";
      dropUrlQuery.current = true;
    }
    setQueryState(value);
  }, []);

  const clear = useCallback(() => {
    applied.current = "";
    setQueryState("");
    handler?.onClear?.();
    if (urlQuery) navigate({ pathname: location.pathname, search: withQuery(location.search, "") }, { replace: true });
  }, [handler, urlQuery, location.pathname, location.search, navigate]);

  const submit = useCallback((value: string) => {
    const q = value.trim();
    if (!handler) return;
    if (!q) {
      clear();
      return;
    }
    applied.current = q;
    setQueryState(q);
    handler.onSearch(q);
    if (q !== urlQuery) {
      // A new history entry, so Back leaves the results
      const from = urlQuery ? origin.current : location.key;
      navigate({ pathname: location.pathname, search: withQuery(location.search, q) }, { state: { searchOrigin: from } });
    }
  }, [handler, clear, urlQuery, location.key, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!dropUrlQuery.current) return;
    dropUrlQuery.current = false;
    if (urlQuery) navigate({ pathname: location.pathname, search: withQuery(location.search, "") }, { replace: true });
  }, [query]);

  // Reload, bookmark, back and forward: the URL decides
  const registered = Boolean(handler);
  useEffect(() => {
    if (urlQuery && location.state?.searchOrigin) origin.current = location.state.searchOrigin;
    if (!handler) return;
    const q = urlQuery || initial.current;
    initial.current = "";
    if (q && q !== applied.current) {
      applied.current = q;
      setQueryState(q);
      handler.onSearch(q);
    } else if (!q && applied.current && navigationType === "POP" && location.key === origin.current) {
      applied.current = "";
      setQueryState("");
      handler.onClear?.();
    }
  }, [registered, location.key]);

  const value = useMemo(() => ({ handler, setHandler, query, setQuery, submit, clear }), [handler, setHandler, query, setQuery, submit, clear]);
  return <SearchContext.Provider value={value}>{children}</SearchContext.Provider>;
}

export const useSearchContext = () => useContext(SearchContext);

export function useGlobalSearch(placeholder: string, onSearch: (query: string) => void, onClear?: () => void) {
  const { setHandler } = useSearchContext();
  const onSearchRef = useRef(onSearch);
  const onClearRef = useRef(onClear);
  onSearchRef.current = onSearch;
  onClearRef.current = onClear;

  const stableSearch = useCallback((q: string) => onSearchRef.current(q), []);
  const stableClear = useCallback(() => onClearRef.current?.(), []);

  // A new placeholder (language change) must not reset what was typed
  useEffect(() => {
    setHandler({ placeholder, onSearch: stableSearch, onClear: stableClear });
  }, [placeholder, stableSearch, stableClear]);

  useEffect(() => () => setHandler(null), []);
}
