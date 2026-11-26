# grommunio Next

![project license](https://img.shields.io/badge/license-AGPL--3.0-orange)
[![latest version](https://shields.io/github/v/tag/grommunio/grommunio-next)](https://github.com/grommunio/grommunio-next/tags)
[![code size](https://img.shields.io/github/languages/code-size/grommunio/grommunio-next)](https://github.com/grommunio/grommunio-next)

grommunio Next is an open source web client for mail, calendar, contacts,
tasks and notes that speaks the Microsoft Graph API. It runs against a
grommunio server (the Graph API of gromox) and against Microsoft 365 /
Outlook.com. Which of the two are offered is configuration; with both enabled
the user chooses "grommunio" or "Microsoft" on the sign-in page.

**grommunio Next is under active development. Treat it as a preview.**

## Features

- **Mail**: three pane layout, folder tree with favorites and drag and drop,
  grouped message list with filters, sorting, pinning and multi selection,
  Focused/Other, sanitised reading pane with inline images and attachment
  preview, meeting invitations with accept/tentative/decline, compose with
  recipient suggestions, attachments (incl. large files), autosaved drafts,
  signatures, categories, undo for move/delete, keyboard shortcuts, folder sync
  via delta queries and desktop notifications.
- **Calendar**: day, work week, week, month and agenda views, multiple
  calendars with colors, drag and drop and resizing, event editor with
  attendees, availability, recurrence, reminders, categories, attachments and
  response tracking, RSVP, calendar sharing.
- **People**: contact folders, contact cards, editor with photo, CSV and vCard
  import/export.
- **Tasks**: lists, steps, due dates, reminders, repeat, importance.
- **Notes**: colored notes with autosave.
- **Settings**: appearance (light/dark/system, accent colors), language and
  time zone, notifications, categories, mail layout, signature, inbox rules,
  automatic replies, calendar working hours.
- 22 interface languages (English and German complete, others via Weblate).

## Getting started

Requirements: Node.js 20 or newer and Yarn 1.

```sh
yarn install
cp public/config.example.json public/config.json
# set appId to the client id of your app registration
yarn start
```

The example enables both backends. For Microsoft only, remove `backends` and
the `grommunio` section; for grommunio only, set `"backends": ["grommunio"]`.

For Microsoft, register an application in Microsoft Entra (see the
[Graph tutorial](https://learn.microsoft.com/en-us/graph/tutorials/typescript?tabs=aad&tutorial-step=1))
with `http://localhost:3000` as a *Single-page application* redirect URI. The
app requests the delegated permissions `User.Read`, `MailboxSettings.ReadWrite`,
`Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `Contacts.ReadWrite`,
`Tasks.ReadWrite` and `People.Read`.

## Configuration

The build is a static bundle. Everything that differs between deployments is
read from `config.json` next to `index.html` when the application starts:

| Key               | Description                                                             |
|-------------------|-------------------------------------------------------------------------|
| `appId`           | Client ID of the app registration                                       |
| `authority`       | Sign-in authority (default `https://login.microsoftonline.com/common`)  |
| `redirectUri`     | Redirect URI registered for the SPA (default: current origin)           |
| `silentRedirectUri` | Optional redirect URI for sign-in popups and background token renewal, e.g. `https://next.example.com/blank.html`. Must be registered for the SPA too. Without it they use `redirectUri` |
| `scopes`          | Scopes requested at sign-in (optional)                                  |
| `graphBaseUrl`    | Graph endpoint (default `https://graph.microsoft.com/`)                 |
| `graphVersion`    | Graph API version (default `v1.0`)                                      |
| `interactionType` | `redirect` (default) or `popup`                                         |
| `backends`        | Backends offered at sign-in, in the order of the chooser: `"grommunio"`, `"microsoft"`. Default: `["microsoft"]`, or with a `grommunio` section `["grommunio", "microsoft"]` when `appId` is set and `["grommunio"]` when not |
| `grommunio`       | Settings of the grommunio backend, see below                            |

`appId`, `authority`, `scopes`, `graphBaseUrl` and `graphVersion` describe the
Microsoft backend. `redirectUri`, `silentRedirectUri` and `interactionType`
apply to both. A `config.json` without `backends` and `grommunio` keeps
working as before.

Keys of the `grommunio` section:

| Key            | Description                                                                |
|----------------|----------------------------------------------------------------------------|
| `authority`    | Issuer URL of the OpenID Connect provider, for Keycloak `https://<host>/auth/realms/<realm>`. Required |
| `clientId`     | Client ID of the app at that provider. Required                            |
| `scopes`       | Scopes requested at sign-in (default `openid`, `profile`, `gromox_graph`)  |
| `graphBaseUrl` | Origin gromox serves `/v1.0` on (default: the origin of the app)           |

Every URL in `config.json` must be `https`; `http` is accepted for `localhost`
only. An invalid configuration is reported on the start page.

```json
{
  "backends": ["grommunio", "microsoft"],
  "appId": "00000000-0000-0000-0000-000000000000",
  "redirectUri": "https://next.example.com/",
  "grommunio": {
    "authority": "https://mail.example.com/auth/realms/grommunio",
    "clientId": "grommunio-next",
    "graphBaseUrl": "https://next.example.com/"
  }
}
```

### grommunio backend

The server side needs three things:

- gromox with the Graph API enabled (`http_auth_graph=oidc`, `oidc_issuer` set
  to the `authority` above) and `graph_base_url` in `graph.cfg` equal to
  `graphBaseUrl`. The app follows paging links and upload URLs only on that
  origin.
- A public client at the OpenID Connect provider: authorization code flow
  with PKCE (S256), no implicit flow and no password grant, `redirectUri`
  (and `silentRedirectUri`, if set) as the only redirect URIs, `redirectUri`
  as post-logout redirect URI, the origin of the app as web origin, and a
  scope `gromox_graph` that puts the audience gromox expects into the access
  token.
- The app and `/v1.0` on one origin: the nginx example proxies `/v1.0` to
  gromox. If gromox is on another origin instead, list the origin of the app
  in `graph_cors_origins` and the origin of gromox in `connect-src`.

The access token is kept in memory and the refresh token in the session
storage of the tab until the user signs out. Closing the tab does not end the
session: a tab the browser restores ("reopen closed tab", session restore
after a restart) gets the refresh token back and resumes while the identity
provider accepts it. On shared devices users have to sign out.

## Deployment

`yarn build` writes the bundle to `build/`. Serve it with any web server, let
unknown paths fall back to `index.html` and place a `config.json` next to it.
`deploy/` contains an nginx server block example and the security headers it
includes (`nginx-security-headers.conf`). The Content-Security-Policy in there
lists the Microsoft sign-in and Graph hosts and the hosts large attachments are
uploaded to: when `authority` or `graphBaseUrl` in `config.json` point
elsewhere, change `connect-src` and `frame-src` to match and add the host your
backend returns in attachment upload sessions.

For the grommunio backend the server block example proxies `/v1.0` and
`/v1.0/uploadSessions/` to gromox, and `connect-src` needs the origin of
`grommunio.authority` in addition to `'self'`; the headers file has the line
for it. The Microsoft hosts can be dropped from the policy when that backend
is not enabled.

The `Dockerfile` builds an image that serves the bundle with nginx. It does
not proxy `/v1.0`:

```sh
docker build -t grommunio-next .
docker run -p 8080:80 -v $PWD/config.json:/usr/share/nginx/html/config.json grommunio-next
```

## Development

```sh
yarn dev          # development server on http://localhost:3000
yarn typecheck    # tsc
yarn lint         # eslint
yarn test         # vitest
yarn build        # typecheck + production build + check:chunks
yarn check:chunks # no import cycle between the chunks in build/assets
```

`yarn build` ends with `check:chunks` (`scripts/check-chunks.js`). It fails
when chunks of the bundle import each other in a circle, which a browser
answers with "Cannot access ... before initialization" and no unit test
sees. The chunks are set in `manualChunks` of `vite.config.ts`.

Source layout: `src/api` (Graph access), `src/features/<module>` (Redux slice
and components per module), `src/components` (shell and shared UI),
`src/i18n` (translations). `scripts/extractTranslations.py` collects
translation keys from the sources into the locale files.

## Support

- Commercial support: [grommunio GmbH](https://grommunio.com) and partners.
- Community: [grommunio Community](https://community.grommunio.com)
- Security contact: [dev@grommunio.com](mailto:dev@grommunio.com)

## Translators

Translations are managed on
[Weblate](https://hosted.weblate.org/projects/grommunio/grommunio-next/).

## License

GNU Affero General Public License v3, see [LICENSE](LICENSE). Bundled third
party components keep their own licenses; see `yarn.lock` for the list.
