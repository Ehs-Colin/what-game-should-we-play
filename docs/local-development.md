# Local development

This guide runs Game Picker Utility (WGSWP) from a checkout on your own machine.
For production installs, see [Installation](install/README.md).

## Prerequisites

- Go 1.27.1 or newer, matching `go.mod`.
- PostgreSQL, either installed locally or run with Docker Compose.
- Docker with Compose, if you want to run only the database in a container.
- A Steam Web API key from <https://steamcommunity.com/dev/apikey>.

Node 22 or newer is needed only for the front-end test suites. There is no
front-end build step.

## Configuration

The server uses PostgreSQL. Create a `.env` file in the project root:

```sh
STEAM_API_KEY=your-steam-api-key

# Used by docker-compose.yml (POSTGRES_DB, POSTGRES_USER and POSTGRES_PORT are optional)
POSTGRES_PASSWORD=change-me

# Required by the server
DATABASE_URL=postgres://wgswp:change-me@localhost:5432/wgswp?sslmode=disable
# The origin the browser opens. Login is rejected if it does not match.
APP_ORIGIN=http://localhost:3030
# Optional, defaults to 10
DATABASE_MAX_OPEN_CONNS=10

# Optional, defaults to 0. See docs/reverse-proxy.md.
# TRUSTED_PROXY_HOPS=1

# Used only when the database has no accounts yet
DEFAULT_ADMIN_USERNAME=admin
DEFAULT_ADMIN_PASSWORD=change-this-before-first-login
```

`DEFAULT_ADMIN_USERNAME` must be 3-64 characters and
`DEFAULT_ADMIN_PASSWORD` must be 12-128 characters. They are used only while
the database has no accounts; if no account exists and either value is
missing, startup fails. See [Signing in](../README.md#signing-in) for the
first-login flow.

`APP_ORIGIN` must match the origin the browser opens, including the port, or
the CSRF origin check rejects login and other non-GET requests. Set
`APP_ORIGIN=http://localhost:3030` when using the default port; the built-in
default is `http://localhost:5959`, so an explicit value is usually needed. It
also marks the session cookie Secure when it starts with `https://`.
`TRUSTED_PROXY_HOPS` is needed only when a reverse proxy sits in front of the
dev server, as described in
[Behind a reverse proxy](reverse-proxy.md).

## Run the server

Start only the database with Compose, then run the server locally:

```sh
docker compose up -d postgres
go run ./cmd/server
```

If PostgreSQL already runs on your machine, skip the Compose command and point
`DATABASE_URL` at that instance instead. `POSTGRES_PASSWORD` and the
`POSTGRES_*` overrides are read by Compose only.

Migrations are applied automatically on startup. After editing files in
`internal/database/queries` or `internal/database/migrations`, regenerate the
query code with `sqlc generate`.

The server listens on port `3030` by default. Open <http://localhost:3030> and
sign in with the bootstrap account from `DEFAULT_ADMIN_USERNAME` and
`DEFAULT_ADMIN_PASSWORD`.

## Tests

Go tests read `TEST_DATABASE_URL` and front-end suites run with `npm test`.
See [Tests](../README.md#tests) in the project README for the commands and
details.

For manual and browser verification, use the project test environment instead
of the development database. It builds the server, recreates `wgswp_test`,
loads fixtures, and listens on <http://localhost:3999>:

```sh
cmd/test/stop.sh
cmd/test/start.sh
```

Run both from the repository root. Sign in with the seeded account described in
[`cmd/test/README.md`](../cmd/test/README.md), which also lists the fixtures and
environment variables.
