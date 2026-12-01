# Changelog

All notable changes to grommunio Next are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Runtime configuration through `config.json`; sign-in with the redirect flow.
- Rebuilt mail module: three pane layout, folder tree with context menu and
  drag and drop, grouped message list with filters, sorting, pinning and
  selection, sanitised reading pane with inline images and attachment preview,
  meeting invitation cards, compose with recipient suggestions, attachments,
  autosaved drafts and signatures, categories, undo for move/delete, folder
  sync through delta queries, desktop notifications and keyboard shortcuts.
- Rebuilt calendar on react-big-calendar: day/work week/week/month/agenda,
  drag and drop, event editor with attendees, availability, recurrence,
  reminders, categories and attachments, RSVP, calendar colors and sharing.
- Rebuilt People module with contact folders, contact card, editor, photos,
  CSV/vCard import and export.
- Rebuilt Tasks (lists, steps, due dates, reminders, repeat, importance) and
  Notes (colored cards, autosave).
- Settings window: appearance, language and time, notifications, categories,
  keyboard shortcuts, mail layout, signature, inbox rules, automatic replies,
  calendar view and working hours.
- German translation of the new interface; `scripts/extractTranslations.py`.
- Event reminders with snooze and dismiss, My Day with today's events and
  tasks, help and account links in the top bar.
- Navigation bar at the bottom on phones; switching modules returns to where
  you were; a bar tells when the browser is offline.
- Search box with recent searches and people suggestions; the search is kept
  in the URL. Shortcuts to switch modules, focus the search and open the
  shortcut overview.
- Graph requests are limited to four at a time, identical reads are shared and
  throttling (Retry-After) is honoured in one place.
- An expired session asks to sign in again instead of leaving the page, tabs
  follow a sign-out in another tab, and a server that cannot be reached at
  startup is retried.
- Content-Security-Policy and further security headers for the nginx examples.
- grommunio as a second backend next to Microsoft 365: sign-in at the OpenID
  Connect provider of the grommunio server (authorization code with PKCE)
  and the Graph API of gromox. `backends` and a `grommunio` section in
  `config.json` enable it; with both backends the sign-in page asks which
  one to use and remembers the choice on the device. A `config.json` without
  the new keys keeps signing in to Microsoft as before.
- Paging links and attachment upload URLs are followed only on the Graph
  server of the session.
- Every URL in `config.json` must be https (http for localhost only).
- nginx example with the `/v1.0` proxy locations for gromox and the
  Content-Security-Policy line for the grommunio backend.

### Changed
- Build tooling moved from Create React App to Vite and TypeScript 5, tests
  run with Vitest.
- New application shell (top bar with search, app rail) and a flat theme with
  light, dark and system mode.
- Dependencies updated (MUI 5.16 / X 7, Redux Toolkit 2, MSAL 3, i18next 23).
- The Microsoft sign-in library is downloaded only when that backend is used.

### Removed
- @aldabil/react-scheduler, @mui/styles, react-color, react-csv, react-icons,
  react-loadable, axios and other unused dependencies.
