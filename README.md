# Game Picker Utility

Game Picker Utility is a self-hosted web application that helps groups decide what to play by importing multiple Steam users' owned and wishlisted games into a local database and finding the titles they have in common. It supports reusable groups and ad hoc user selection to find common games. It caches steam users and games for quicker comparison results with detailed information on each multiplayer game. The application can be deployed with Docker, as a Proxmox LXC container, or natively under systemd behind a TLS-terminating reverse proxy. The aim is to answer one simple question:

> What Game Should We Play?

## Installation

Deployment guides for Docker, Proxmox VE LXC, and a native from-source install
with systemd are in [`docs/install`](docs/install/README.md). The sections below
cover local development, configuration, and reverse proxy details shared by all
deployments.

## Local development

The server uses PostgreSQL. Create a `.env` file in the project root:

```sh
STEAM_API_KEY=your-steam-api-key

# Used by docker-compose.yml (POSTGRES_DB, POSTGRES_USER and POSTGRES_PORT are optional)
POSTGRES_PASSWORD=change-me

# Required by the server
DATABASE_URL=postgres://wgswp:change-me@localhost:5432/wgswp?sslmode=disable
# Optional, defaults to 10
DATABASE_MAX_OPEN_CONNS=10

# Optional, defaults to 0. See "Behind a reverse proxy" below.
# TRUSTED_PROXY_HOPS=1

# Used only when the database has no accounts yet
DEFAULT_ADMIN_USERNAME=admin
DEFAULT_ADMIN_PASSWORD=change-this-before-first-login
```

Start only the database with Compose, then run the server locally:

```sh
docker compose up -d postgres
go run ./cmd/server
```

Migrations are applied automatically on startup. After editing files in
`internal/database/queries` or `internal/database/migrations`, regenerate the
query code with `sqlc generate`.

## Signing in

The application is protected by a local account. On first startup against an
empty database, the server creates a default account from
`DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD`. If no accounts exist and
either variable is missing, startup fails.

Sign in with the default account, then create the first real account when
prompted. Creating it disables the default account, deletes its sessions, and
signs you in as the real account. After that the environment variables are
ignored; changing them does not reset the account. The database supports
multiple real accounts, but user management and password recovery are not
provided, so keep the real password safe.

The signed-in header has an account menu. **User Settings** at `/account` lets
you update your username, display name, email, and administrator status, with
explicit Save and Reset actions. The page also has a Change Password dialog
that verifies the current password and revokes other sessions. A display name,
when set, replaces the username in the header. Administrator status is stored
and editable but does not currently restrict access to the Admin Panel.

## Behind a reverse proxy

The server speaks plain HTTP and is designed to sit behind a TLS-terminating
reverse proxy such as nginx, Caddy, or Traefik. Deploy it at the **root of a
(sub)domain** (for example `https://games.example.com`); mounting it under a
subpath like `/wgswp/` is not supported.

Two environment variables matter:

```sh
# The public origin exactly as the browser sees it. This drives the CSRF
# origin check and marks the session cookie Secure, so it must be the HTTPS
# origin in production.
APP_ORIGIN=https://games.example.com

# Number of reverse proxies between the client and this server (1 for a
# single nginx/Caddy/Traefik hop). Rate limiting and login throttling then
# use the real client address from X-Forwarded-For. Defaults to 0.
TRUSTED_PROXY_HOPS=1
```

> **Security:** `TRUSTED_PROXY_HOPS` trusts the right-most entries of
> `X-Forwarded-For`. Only enable it when clients cannot reach the server
> directly: bind it to loopback or an internal Docker network and do not
> publish its port. Otherwise anyone can spoof their IP and bypass the
> per-IP rate limits.

Other notes:

- Steam-backed requests can be slow; the server allows up to 300 seconds per
  response. Raise the proxy's read/send timeouts to match (nginx and Traefik
  default to 60 seconds).
- `GET /health` is public and returns `200 {"ok":true,...}`. Use it for
  proxy and container health checks.
- The frontend uses relative URLs and polling (no WebSockets), so no rewrite
  or connection-upgrade rules are needed.
- Enable compression at the proxy if desired; do not cache HTML or `/api`
  responses (they are personalized and marked `no-store`).

### nginx

```nginx
server {
    listen 443 ssl;
    server_name games.example.com;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:3030;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

### Caddy

Caddy provisions TLS and appends `X-Forwarded-For` automatically:

```caddyfile
games.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3030
}
```

### Traefik (Docker labels)

Run the app on an internal network with no published ports:

```yaml
labels:
    - "traefik.enable=true"
    - "traefik.http.routers.wgswp.rule=Host(`games.example.com`)"
    - "traefik.http.routers.wgswp.entrypoints=websecure"
    - "traefik.http.routers.wgswp.tls.certresolver=letsencrypt"
    - "traefik.http.services.wgswp.loadbalancer.server.port=3030"
    - "traefik.http.services.wgswp.loadbalancer.healthcheck.path=/health"
```

Traefik appends `X-Forwarded-For` by default. If you also use Traefik's
`rateLimit` middleware, configure its `ipStrategy` to read the forwarded
client IP, or leave rate limiting to the app.

## Tests

### Go

Tests that need a database read `TEST_DATABASE_URL` and are skipped when it
isn't set. Each test runs in its own schema, which is dropped afterwards, so
you can point it at the development database:

```sh
TEST_DATABASE_URL=postgres://wgswp:change-me@localhost:5432/wgswp?sslmode=disable go test ./...
```

### Front end

The browser code under `web/public/js` has dependency-free suites in `test/js`,
run with Node's built-in test runner:

```sh
npm test
```

There is nothing to install: `package.json` declares no dependencies and there
is no lockfile, only Node 22 or newer. The suites import the real modules
against the same shell the server renders, from `web/public/index.html` and
`web/public/pages/*.html`, so a selector that stops matching the markup fails
the run instead of breaking a page silently.
