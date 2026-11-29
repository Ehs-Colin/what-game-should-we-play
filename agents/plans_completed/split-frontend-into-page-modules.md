# Split the front end into page modules plan

Status: Completed

Date: 2026-11-28

## Goal

Split `web/public/index.html` (1,315 lines) and `web/public/app.js` (5,793
lines) into files that match the pages the app already has, without changing
behaviour:

- Each page's markup lives in its own file.
- Each page's JavaScript lives in its own module.
- Shared helpers live in small core modules.
- The app is still a single-page app with the same routes, URLs, and visual
  design.

`styles.css` is not split.

## Resolved decisions

| Topic              | Decision                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| HTML split         | Go `html/template`: `index.html` becomes a shell and each page's markup moves to `web/public/pages/<page>.html`.        |
| JS modules         | Native ES modules, loaded with `<script type="module">`. No bundler, no build step, no dependencies.                    |
| Granularity        | One module per page plus shared `js/core/*` modules. Large pages stay whole.                                            |
| CSS                | Unchanged: one `styles.css`.                                                                                            |
| Verification       | Add dependency-free `node --test` suites in the repo, plus the existing browser checks and the seeded test environment. |
| Templates location | `web/public/pages/` so Docker, release archives, and Proxmox installs keep working without new copy rules.              |

## Current structure

`index.html` has a shared header/nav and seven top-level views:

| Route             | Section                | Notes                                       |
| ----------------- | ---------------------- | ------------------------------------------- |
| `/login`          | `#view-login`          | Public                                      |
| `/create-account` | `#view-create-account` | Public                                      |
| `/admin-panel`    | `#view-dashboard`      | Dashboard metrics plus import jobs list     |
| `/import`         | `#view-import`         | Lookup, import, polling                     |
| `/user`           | `#view-user`           | Combined search and user view               |
| `/group`          | `#view-group`          | Combined search, group view, and management |
| `/`               | `#view-common-games`   | Default page                                |

`app.js` is one classic script with:

- 173 top-level `document.querySelector` constants.
- 50 top-level `addEventListener` calls.
- Per-page mutable state (`importJobs`, `searchUsers`, `searchGroups`, …).
- A router at the end (`ROUTES`, `pageLifecycles`, `renderRoute`) and
  `void bootstrap()`.

The server serves `web/public` from disk with `os.OpenRoot` + `FileServer`
(`internal/httpserver/app.go`). There is no build step and no `package.json`.
CSP is `script-src 'self' 'nonce-…'` and the markup has no inline scripts or
handlers, so external ES modules are allowed as-is.

Two server behaviours constrain the split:

- `isPublicRequest` in `internal/httpserver/auth.go` whitelists `/app.js` for
  anonymous GET. The login page needs its modules before a session exists, so
  this must become a `/js/` prefix.
- `newSPAHandler` serves `index.html` through `FileServer` for `/` and for
  extensionless client routes. Rendering the shell now needs a template.

## Target layout

```text
web/public/
├── index.html                  # shell: head, header/nav, seven section wrappers
├── pages/
│   ├── login.html
│   ├── create-account.html
│   ├── admin-panel.html
│   ├── import.html
│   ├── user.html
│   ├── group.html
│   └── common-games.html
├── js/
│   ├── main.js                 # entry: imports pages, starts the router
│   ├── core/
│   │   ├── api.js
│   │   ├── auth.js
│   │   ├── dom.js
│   │   ├── pagination.js
│   │   ├── router.js
│   │   └── ui.js
│   └── pages/
│       ├── login.js
│       ├── create-account.js
│       ├── admin-panel.js
│       ├── import.js
│       ├── user.js
│       ├── group.js
│       └── common-games.js
└── styles.css                  # unchanged
```

```text
package.json                    # private, type: module, test script
test/js/
├── dom.mjs                     # dependency-free DOM/location/fetch stub
├── router.test.mjs
├── auth.test.mjs
├── api.test.mjs
├── pages.test.mjs
└── admin-panel.test.mjs
```

---

## Phase 1: Go template shell and page partials

### 1.1 `index.html` becomes a shell

Keep the document head, header/nav, and the seven `<section data-view>`
wrappers. Each wrapper keeps its `id`, `data-view`, and `hidden` attribute and
calls its partial:

```html
<section id="view-login" data-view="/login" hidden>
    {{template "login" .}}
</section>

<section id="view-dashboard" data-view="/admin-panel" hidden>
    {{template "admin-panel" .}}
</section>
```

Keeping the wrappers in the shell keeps the route table and the `hidden`
contract in one place and avoids moving `data-view`.

Replace the script tag:

```html
<script type="module" src="/js/main.js"></script>
```

Module scripts are deferred, so no `defer` attribute is needed. Do not add
`async`: page modules query the DOM when they evaluate, and the order must
remain deterministic.

### 1.2 Page partials

Move the inner markup of each section to its file, wrapped in a define:

```html
{{define "login"}}
<div class="card">...</div>
{{end}}
```

Files and template names:

| File                        | Template name    |
| --------------------------- | ---------------- |
| `pages/login.html`          | `login`          |
| `pages/create-account.html` | `create-account` |
| `pages/admin-panel.html`    | `admin-panel`    |
| `pages/import.html`         | `import`         |
| `pages/user.html`           | `user`           |
| `pages/group.html`          | `group`          |
| `pages/common-games.html`   | `common-games`   |

The markup is copied byte-for-byte apart from indentation. `html/template`
passes static markup through unchanged; there are no `{{` sequences in the
current markup.

### 1.3 Parse and render in `internal/httpserver/app.go`

In `New`, after opening `publicRoot`, parse the shell and the partials:

```go
pageTemplate, err := template.New("index.html").ParseFS(publicRoot.FS(), "index.html")
if err != nil {
    return nil, fmt.Errorf("parse index template: %w", err)
}
if _, err := fs.Stat(publicRoot.FS(), "pages"); err == nil {
    pageTemplate, err = pageTemplate.ParseFS(publicRoot.FS(), "pages/*.html")
    if err != nil {
        return nil, fmt.Errorf("parse page templates: %w", err)
    }
}
// Fail fast on a missing partial instead of at the first request.
var probe strings.Builder
if err := pageTemplate.ExecuteTemplate(&probe, "index.html", nil); err != nil {
    return nil, fmt.Errorf("render index template: %w", err)
}
```

The `fs.Stat` guard keeps the existing tests that write a plain `index.html`
with no `pages/` directory working. In production a missing partial fails
startup with a clear error.

Pass the template to the SPA handler and render instead of serving the file:

```go
func newSPAHandler(publicRoot *os.Root, pageTemplate *template.Template) http.Handler {
    fileServer := http.FileServer(http.FS(publicRoot.FS()))
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        if isAPIRequest(r.URL.Path) {
            http.NotFound(w, r)
            return
        }

        name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
        // Partials are templates, never standalone documents.
        if strings.HasPrefix(name, "pages/") {
            http.NotFound(w, r)
            return
        }
        if name != "" && name != "." && name != "index.html" {
            if info, err := publicRoot.Stat(name); err == nil && !info.IsDir() {
                fileServer.ServeHTTP(w, r)
                return
            }
            if path.Ext(name) != "" {
                http.NotFound(w, r)
                return
            }
        }

        w.Header().Set("Content-Type", "text/html; charset=utf-8")
        w.Header().Set("Cache-Control", "no-cache")
        if err := pageTemplate.ExecuteTemplate(w, "index.html", nil); err != nil {
            http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
            return
        }
    })
}
```

Notes:

- `/index.html` must render the template too; otherwise a direct request
  returns the raw `{{template}}` source.
- The SPA fallback for extensionless client routes now renders the shell.
- Losing `FileServer`'s conditional GET for the shell is acceptable for a
  rendered document; `Cache-Control: no-cache` makes deploys visible.
- `isAPIRequest` already exists in `auth.go` and can be reused.

### 1.4 Public asset whitelist in `internal/httpserver/auth.go`

Replace the single `/app.js` case with a prefix check:

```go
case request.Method == http.MethodGet &&
    (path == "/styles.css" || strings.HasPrefix(path, "/js/") || path == "/favicon.ico"):
    return true
```

Every module the login page imports must load before a session exists. The
modules are static assets and contain no secrets.

Do not whitelist `/pages/`; partials are rendered server-side and the handler
404s them.

### 1.5 Go tests

Update `internal/httpserver/app_test.go`:

- `TestServesStaticFiles`: write `js/main.js` instead of `app.js` and request
  `/js/main.js`.
- `TestServesAuthPagesWithoutSession` and `TestServesSPAFallbackForClientRoutes`
  keep their plain `index.html`; they pass through the template unchanged.
- Add `TestRendersPageTemplates`:
    - write `index.html` with `{{template "probe" .}}`,
    - write `pages/probe.html` with `{{define "probe"}}<p>probe</p>{{end}}`,
    - request `/`, `/login`, and `/index.html`, and assert the rendered output
      contains the probe markup and no `{{`,
    - request `/pages/probe.html` and assert 404,
    - build an app whose shell calls a missing partial and assert `New` fails.
- Add a case proving a missing partial fails at startup, not at request time.

Update `internal/httpserver/auth_test.go`:

- Replace `/app.js` with `/js/main.js` and add `/js/pages/user.js`.
- Keep `/styles.css` and `/favicon.ico`.
- Add a negative case: `/pages/user.html` is not public.

### 1.6 Verification for Phase 1

```sh
go vet ./...
go test ./internal/httpserver/...
```

The app still runs `app.js` at this point; the template change is isolated.

---

## Phase 2: Core modules

Create `web/public/js/core/` and move shared code out of `app.js`. After this
phase `app.js` imports the core and still contains all page code, so the app
stays runnable.

| Module               | Contents (current `app.js`)                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/api.js`        | `apiFetch`, `readError`, `errorMessage`, `isAbort`                                                                                                                                                          |
| `core/dom.js`        | `newElement`, `badge`, `formatCount`, `formatDateTime`, `detailRow`, `detailRowNode`, `safeExternalURL`                                                                                                     |
| `core/pagination.js` | `renderPagination`, `paginationButton`, `paginationItems`, `totalPageCount`, `clampPage`                                                                                                                    |
| `core/auth.js`       | `authState`, `refreshSession`, `applyAuthSession`, `applyLoginResult`, `clearAuthState`, `authRedirectFor`, `nextRouteAfterLogin`                                                                           |
| `core/router.js`     | `ROUTES`, `LEGACY_ROUTE_REDIRECTS`, `ROUTE_TITLES`, `currentRoute`, `currentHref`, `registerPage`, `renderRoute`, `normalizePath`, `updateAuthChrome`, `logout`, `startRouter`                              |
| `core/ui.js`         | `importStatus`, `buildExpandToggle`, `sortSteamUsers`, `compareSearch*`, `buildSteamUserRows`, `buildSearchResultDetails`, `buildUserGroupsDetailRow`, `buildGroupChip`, `buildProfileURLRow`, `searchStat` |

Import direction, to keep the module graph acyclic:

```text
pages/*  ->  core/router, core/auth, core/api, core/dom, core/pagination, core/ui
core/router  ->  core/auth, core/api
core/auth    ->  core/api
core/ui      ->  core/dom
core/dom, core/api, core/pagination  ->  nothing local
```

Two rules make this work:

- `core/auth.js` never imports `core/router.js`. `logout()` and
  `updateAuthChrome()` live in `router.js`, which already imports auth.
- Page modules import the router to register; the router never imports pages.
  `main.js` imports pages for their side effects.

`registerPage` replaces the static `pageLifecycles` object:

```js
const pageLifecycles = new Map();

export function registerPage(page, lifecycle) {
    pageLifecycles.set(page, lifecycle);
}
```

`renderRoute` reads from the map as it does today.

`isCurrent(token)` is import-page specific (it compares against `importToken`)
and stays in `pages/import.js`.

---

## Phase 3: Page modules

Move one page at a time. After each move, run the app and the relevant tests.
The current source ranges are from commit `19e0783`; confirm them while
extracting because earlier moves shift line numbers.

| Page module               | Route             | Current `app.js` area (approx.) | Notable contents                                                                   |
| ------------------------- | ----------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| `pages/login.js`          | `/login`          | 1483–1545, 1552–1604, 5657–5660 | `login`, login status/busy helpers, `enterLogin`, login form listener              |
| `pages/create-account.js` | `/create-account` | 1604–1668, 5661–5674            | `createRealAccount`, status/busy helpers, `enterCreateAccount`                     |
| `pages/import.js`         | `/import`         | 715–1393, 871–889               | lookup, polling, job rendering, `enterImport`/`leaveImport`, import form listeners |
| `pages/user.js`           | `/user`           | 1697–2160, 3053–4080            | user search, user view, user groups, apps, URL sync, pagination wiring             |
| `pages/group.js`          | `/group`          | 2162–2402, 2406–3052            | group search, group view, members, create/rename/delete, add/remove members        |
| `pages/common-games.js`   | `/`               | 4081–5238                       | selection, search, results, percentage colours, URL sync                           |
| `pages/admin-panel.js`    | `/admin-panel`    | 5239–5656                       | dashboard timer, metrics, import jobs list, status filter, pagination              |

Each page module:

1. Queries its own DOM elements at module top level (safe: module scripts run
   after parsing).
2. Declares its own constants and mutable state.
3. Attaches its own listeners at module top level.
4. Exports nothing except what other modules genuinely need.
5. Registers its lifecycle at the end:

```js
// Keyed by page name, matching the values in ROUTES.
registerPage("dashboard", { enter: enterDashboard, leave: leaveDashboard });
```

Shared constants move to their consumers:

- `POLL_INTERVAL_MS`, `POLL_TIMEOUT_MS` -> `pages/import.js`
- `DASHBOARD_REFRESH_MS` -> `pages/admin-panel.js`
- `MAX_COMMON_GAME_USERS`, `COMMON_GAMES_*` -> `pages/common-games.js`
- `PROFILE_PREFIX`, `PROFILE_ID_PREFIX` -> `core/ui.js`

Shared state moves as follows:

| State                                                                                             | Module                 |
| ------------------------------------------------------------------------------------------------- | ---------------------- |
| `authState`                                                                                       | `core/auth.js`         |
| `currentRoute`, `currentHref`                                                                     | `core/router.js`       |
| `importToken`, `lookupController`, `lookupBusy`, `poll*`, `lastJob`, `currentLookup*`             | `pages/import.js`      |
| `dashboardTimer`, `dashboardController`, `importJobs*`, `expandedImportJobs`                      | `pages/admin-panel.js` |
| `searchToken`, `searchController`, `searchBusy`, `searchUsers`, `searchPage`, `searchRowsPerPage` | `pages/user.js`        |
| `searchGroups*`                                                                                   | `pages/group.js`       |

Do not move `buildGroupRows` into `core/ui.js`; only the group page uses it.
`buildSteamUserRows` must move to `core/ui.js` because both the user page and
the group member list use it.

Extraction order (each step leaves the app runnable):

1. `core/*` (Phase 2).
2. `pages/import.js`, then `pages/user.js`, `pages/group.js`,
   `pages/common-games.js`, `pages/admin-panel.js`, `pages/login.js`,
   `pages/create-account.js`.
3. Delete the moved code from `app.js` as each page lands.

---

## Phase 4: Entry point

After the last page moves, `app.js` should contain only startup:

```js
import { refreshSession } from "./core/auth.js";
import { renderRoute, startRouter, updateAuthChrome } from "./core/router.js";
import "./pages/login.js";
import "./pages/create-account.js";
import "./pages/admin-panel.js";
import "./pages/import.js";
import "./pages/user.js";
import "./pages/group.js";
import "./pages/common-games.js";

async function bootstrap() {
    await refreshSession();
    updateAuthChrome();
    renderRoute();
}

startRouter();
void bootstrap();
```

Rename it to `web/public/js/main.js` and delete `web/public/app.js`.

The import order is not significant: each page module only registers a
lifecycle and attaches listeners. Keep the list alphabetical after the core
imports.

Update `AGENTS.md` (Testing) and `README.md` (Tests) to mention `npm test`.

---

## Phase 5: Repository JS tests

### 5.1 `package.json`

```json
{
    "name": "what-game-should-we-play-frontend",
    "private": true,
    "type": "module",
    "engines": { "node": ">=22" },
    "scripts": {
        "test": "node --test test/js"
    }
}
```

No dependencies and no lockfile are required.

### 5.2 `test/js/dom.mjs`

Port the dependency-free stub from
`/tmp/opencode/admin-panel-harness/run.mjs` (894 lines). It already provides
`Node`, `TextNode`, `Document`, `location`, `history`, `fetch` control, and
timers. Extend it with:

- `querySelectorAll` for `[data-view]`, `.site-nav a[data-route]`, and
  `input[type="checkbox"]`.
- A `loadShell()` helper that reads `web/public/index.html` and inlines
  `{{template "x" .}}` from `web/public/pages/*.html`, so selectors and initial
  `hidden`/`checked` state come from the real markup.
- A `missingSelectors` set. Record every `querySelector`/`querySelectorAll`
  call and let tests assert the set is empty after importing every page. The
  current stub auto-creates unknown nodes, which would hide a selector typo;
  the repo tests must fail instead.
- `document.documentElement`, `document.title`, `document.createElement`,
  `document.createTextNode`, `document.createDocumentFragment`.

### 5.3 Test files

| File                   | Coverage                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pages.test.mjs`       | Every page module imports against the real shell, registers its lifecycle, and queries only existing nodes.                                            |
| `router.test.mjs`      | Route table, section visibility, legacy `/search` redirects, auth redirects, `aria-current`, document title.                                           |
| `auth.test.mjs`        | Session bootstrap, `applyLoginResult`, `clearAuthState`, `authRedirectFor`, `nextRouteAfterLogin`.                                                     |
| `api.test.mjs`         | `apiFetch` JSON success, error body, network error, abort.                                                                                             |
| `admin-panel.test.mjs` | Port the existing import-jobs filter checks: status filtering, hidden count, no-match message, page reset, refresh persistence, outside click, Escape. |

The `admin-panel` suite replaces the scratch harness as the regression test for
the filter feature.

### 5.4 CI

Add Node setup and `npm test` to the existing `verify` job in
`.github/workflows/release.yml`, after `go test ./...`:

```yaml
- name: Set up Node
  uses: actions/setup-node@v4
  with:
      node-version: 22

- name: Test frontend
  run: npm test
```

The repo only runs CI at release time today; this keeps that cadence. A
push/pull-request workflow is out of scope unless requested.

---

## Verification plan

### Commands

```sh
cmd/test/stop.sh
cmd/test/start.sh
go vet ./...
go test ./...
npm test
```

For each JavaScript file, `node --check` still catches syntax errors.

### Template and asset checks against the seeded environment

```sh
# The shell renders; no template syntax leaks.
curl -s http://localhost:3999/login | grep -c '{{'          # expect 0

# Partials are not standalone documents.
curl -s -o /dev/null -w '%{http_code}\n' \
    http://localhost:3999/pages/login.html                  # expect 404

# Modules load without a session (login page needs them).
curl -s -o /dev/null -w '%{http_code}\n' \
    http://localhost:3999/js/main.js                        # expect 200
```

### Manual browser checks

For each route (`/login`, `/create-account`, `/admin-panel`, `/import`,
`/user`, `/group`, `/`):

- The page renders and the nav highlights the active route.
- A hard refresh on the URL keeps the page (SPA fallback).
- Back/forward navigation works.
- The 360px layout still does not overflow.
- Admin Panel: the status filter, hidden count, no-match message, and 5-second
  refresh still work.
- Import: lookup and polling still work.
- Login: sign in and sign out still redirect correctly.

---

## Risks and mitigations

| Risk                                                                                  | Mitigation                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A missing partial fails at request time                                               | `New` executes the shell once at startup and returns an error.                                                            |
| A page module queries a missing element and throws during import, breaking every page | `pages.test.mjs` imports every module against the real markup and fails on any selector absent from the shell/partials.   |
| Circular imports between auth and router                                              | `auth.js` never imports `router.js`; `logout` and chrome updates live in `router.js`.                                     |
| Module order changes behaviour                                                        | Use a plain `type="module"` script (deferred), never `async`; page modules only attach listeners and register lifecycles. |
| Login page cannot load JS before a session                                            | Whitelist the `/js/` prefix in `isPublicRequest`.                                                                         |
| Raw partials exposed as documents                                                     | `newSPAHandler` 404s `/pages/`.                                                                                           |
| Raw `{{template}}` source served for `/index.html`                                    | The handler renders the template for `index.html` as well as `/`.                                                         |
| Release/install copies miss the new files                                             | Templates and modules live under `web/public/`, which every existing copy rule already includes.                          |
| Browser caches stale modules                                                          | `FileServer` keeps conditional GET for `/js/*`; the shell sends `Cache-Control: no-cache`.                                |

## Out of scope

- Splitting `styles.css`.
- Any behaviour, copy, or visual change.
- A bundler, TypeScript, or new runtime dependencies.
- Server-side data rendering; the shell stays data-free.
- A push/pull-request CI workflow.

## Acceptance criteria

- `web/public/app.js` no longer exists; `web/public/js/main.js` is the entry.
- `index.html` contains the head, header/nav, seven section wrappers, and the
  module script, and no page-specific markup.
- Seven files exist under `web/public/pages/`, one per route.
- Seven page modules and six core modules exist under `web/public/js/`.
- All seven routes render, hard-refresh, and navigate identically to today.
- `go vet ./...`, `go test ./...`, and `npm test` pass.
- `/pages/*` returns 404; `/js/*` loads without a session.
- The seeded test environment shows no console errors on any page.
