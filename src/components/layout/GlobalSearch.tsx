// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Autocomplete, Box, IconButton, InputAdornment, TextField, Typography } from "@mui/material";
import { Close, History, PersonOutline, Search } from "@mui/icons-material";
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { searchPeople } from "../../api/user";
import useKeyboardShortcuts from "../../hooks/useKeyboardShortcuts";
import { addRecent, loadRecent, saveRecent } from "./recentSearches";
import { useSearchContext } from "./SearchContext";

type Suggestion = {
  kind: "recent" | "person";
  // What gets searched for
  text: string;
  name?: string;
};

const SUGGEST_DELAY = 300;
const SUGGEST_MIN_LENGTH = 2;

const GlobalSearch = () => {
  const { t } = useTranslation();
  const { handler, query, setQuery, submit, clear } = useSearchContext();
  const { pathname } = useLocation();
  const module = pathname.split("/")[1] || "mail";
  const inputRef = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [people, setPeople] = useState<Suggestion[]>([]);

  // "/" focuses the search box, like in Outlook
  const focus = () => inputRef.current?.focus();
  // Without a box to focus the keys stay with the page
  useKeyboardShortcuts([
    { key: "/", anyShift: true, handler: focus },
    { key: "q", code: "KeyQ", alt: true, allowInInput: true, handler: focus },
  ], Boolean(handler));

  useEffect(() => { setRecent(loadRecent(module)); }, [module]);

  // Only mail is searched by person
  const term = module === "mail" ? query.trim() : "";
  useEffect(() => {
    setPeople([]);
    if (term.length < SUGGEST_MIN_LENGTH) return;
    // Typing on cancels the lookup for the previous text
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchPeople(term, undefined, controller.signal).then(found => {
        if (controller.signal.aborted) return;
        setPeople(found.flatMap(person => {
          const address = person.scoredEmailAddresses?.[0]?.address;
          return address ? [{ kind: "person" as const, text: address, name: person.displayName || address }] : [];
        }));
      }).catch(() => undefined);
    }, SUGGEST_DELAY);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [term]);

  const options = useMemo<Suggestion[]>(() => {
    const lower = query.trim().toLowerCase();
    const matching = recent.filter(q => q.toLowerCase().includes(lower) && q.toLowerCase() !== lower);
    return [...matching.map(text => ({ kind: "recent" as const, text })), ...people];
  }, [recent, people, query]);

  if (!handler) return <div style={{ flex: 1 }} />;

  const search = (text: string) => {
    const q = text.trim();
    if (q) {
      const next = addRecent(recent, q);
      setRecent(next);
      saveRecent(module, next);
    }
    submit(q);
  };

  const reset = () => {
    clear();
    focus();
  };

  // Escape clears first, in the empty box it gives the keyboard back to the page
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    if (query) reset();
    else inputRef.current?.blur();
  };

  return (
    <Autocomplete<Suggestion, false, false, true>
      freeSolo
      openOnFocus
      value={null}
      inputValue={query}
      options={options}
      filterOptions={all => all}
      getOptionLabel={option => typeof option === "string" ? option : option.text}
      groupBy={option => option.kind === "recent" ? t("Recent searches") : t("People")}
      onInputChange={(_e, value, reason) => { if (reason === "input") setQuery(value); }}
      onChange={(_e, value) => { if (value) search(typeof value === "string" ? value : value.text); }}
      onKeyDown={onKeyDown}
      sx={{ flex: 1, minWidth: 0, maxWidth: 640, mx: { xs: 0.5, sm: 2 } }}
      renderOption={(props, option) => (
        <Box component="li" {...props} key={option.kind + option.text} sx={{ gap: 1.5 }}>
          {option.kind === "recent" ? <History fontSize="small" color="action" /> : <PersonOutline fontSize="small" color="action" />}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" noWrap>{option.name || option.text}</Typography>
            {option.name && option.name !== option.text && <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{option.text}</Typography>}
          </Box>
        </Box>
      )}
      renderInput={params => (
        <TextField
          {...params}
          inputRef={inputRef}
          placeholder={handler.placeholder}
          size="small"
          sx={{
            "& .MuiOutlinedInput-root": {
              backgroundColor: theme => theme.palette.mode === "dark" ? "rgba(255,255,255,0.06)" : theme.palette.background.default,
              borderRadius: 2,
            },
          }}
          inputProps={{ ...params.inputProps, "aria-label": handler.placeholder }}
          InputProps={{
            ...params.InputProps,
            startAdornment: (
              <InputAdornment position="start">
                <Search fontSize="small" />
              </InputAdornment>
            ),
            endAdornment: query ? (
              <InputAdornment position="end">
                <IconButton size="small" onClick={reset} aria-label={t("Clear search")}>
                  <Close fontSize="small" />
                </IconButton>
              </InputAdornment>
            ) : null,
          }}
        />
      )}
    />
  );
};

export default GlobalSearch;
