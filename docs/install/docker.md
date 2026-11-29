# Install with Docker

This guide runs Game Picker Utility (WGSWP) and PostgreSQL 18 with Docker
Compose. The Compose file builds the application image from this repository,
stores PostgreSQL data in a named volume, and publishes the app on port `3030`
by default.

For a summary of all installation methods, see [Installation](README.md).

## Prerequisites

- A Linux host with Docker Engine 24 or newer and the Compose v2 plugin
  (`docker compose version`).
- Git, to clone the repository.
- A Steam Web API key from
  <https://steamcommunity.com/dev/apikey>.
- Free TCP ports. The defaults are `3030` for the app and `5432` for
  PostgreSQL.
- Outbound HTTPS access to Steam.

## 1. Get the repository

```sh
git clone https://github.com/Ehs-Colin/what-game-should-we-play.git
cd what-game-should-we-play
```

## 2. Create `.env`

Compose reads `.env` for variable interpolation and passes it to the app
container. Create it in the repository root:

```sh
# Required
STEAM_API_KEY=your-32-character-steam-api-key
POSTGRES_PASSWORD=use-a-long-url-safe-password

# Optional database settings
POSTGRES_DB=wgswp
POSTGRES_USER=wgswp
POSTGRES_PORT=5432

# Optional app settings
APP_PORT=3030
APP_ORIGIN=http://localhost:3030
TRUSTED_PROXY_HOPS=0
DATABASE_MAX_OPEN_CONNS=10

# Used only when the database has no accounts yet
DEFAULT_ADMIN_USERNAME=admin
DEFAULT_ADMIN_PASSWORD=change-this-before-first-login
```

Then restrict it:

```sh
chmod 600 .env
```

Notes:

- `POSTGRES_PASSWORD` is required. Compose inserts it into `DATABASE_URL`
  without URL-encoding it, so use only letters, digits, `-`, `_`, and `.`.
  Avoid `@`, `:`, `/`, `?`, and `#`.
- `APP_ORIGIN` must match the URL users open exactly, including the scheme and
  port. With the default published port that is `http://localhost:3030`. If
  you change `APP_PORT`, update `APP_ORIGIN` to match.
- Compose sets `DATABASE_URL` to the `postgres` service and pins `PORT` to
  `3030` inside the container. A `DATABASE_URL` in `.env` intended for local
  development is ignored by the app container.
- `DEFAULT_ADMIN_USERNAME` must be 3-64 characters and
  `DEFAULT_ADMIN_PASSWORD` must be 12-128 characters. They are used only while
  the database has no accounts. If no account exists and either value is
  missing, startup fails.
- `.env` is excluded from the image by `.dockerignore`; it is supplied at
  runtime through `env_file`.

## 3. Start the stack

```sh
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:3030/health
```

The first build downloads the Go toolchain image and modules. Follow the app
log with:

```sh
docker compose logs -f app
```

Migrations are embedded in the binary and run automatically on startup. The
first health check can fail for a few seconds while the database and migrations
start; retry it. `docker compose ps` shows both services.

## 4. First login

Open <http://localhost:3030> and sign in with the bootstrap account from
`DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD`.

Create the real account when prompted. This disables the bootstrap account,
deletes its sessions, and signs you in as the real account. After that the
environment variables are ignored. There is exactly one real account and no
password recovery, so keep the real password safe.

## Image availability

There is currently no official prebuilt image. The Compose file builds the
`app` service from the local `Dockerfile`, and `docker compose up --build` is
the supported path.

If a registry image is published later, replace `build: .` in
`docker-compose.yml` with an `image:` reference and keep the same environment,
ports, and volume settings. Until then, do not pull an image by name from a
third-party registry.

## Configuration

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `STEAM_API_KEY` | required | Steam Web API key. |
| `POSTGRES_PASSWORD` | required by Compose | Password for the `wgswp` database role. |
| `POSTGRES_DB` | `wgswp` | Database name created by the PostgreSQL container. |
| `POSTGRES_USER` | `wgswp` | Database role created by the PostgreSQL container. |
| `POSTGRES_PORT` | `5432` | Host port published for PostgreSQL. |
| `APP_PORT` | `3030` | Host port published for the application. |
| `APP_ORIGIN` | `http://localhost:5959` in the server | Public origin as the browser sees it. Set this explicitly. |
| `TRUSTED_PROXY_HOPS` | `0` | Number of reverse proxies in front of the app. |
| `DATABASE_MAX_OPEN_CONNS` | `10` | Maximum PostgreSQL connections. |
| `DEFAULT_ADMIN_USERNAME` | none | Bootstrap account name on an empty database. |
| `DEFAULT_ADMIN_PASSWORD` | none | Bootstrap account password on an empty database. |
| `STEAM_API_TIMEOUT` | `5` | Seconds allowed for one Steam API request. |
| `STEAM_REFRESH_INTERVAL` | `604800` | Seconds between library and app-detail refreshes (7 days). |

`DATABASE_URL` is also accepted by the server, but Compose overrides it for the
`app` service. Do not point it at `localhost` inside the container.

## Data and persistence

Two named volumes hold state:

| Volume | Container path | Contents |
| ------ | -------------- | -------- |
| `postgres-data` | `/var/lib/postgresql` | PostgreSQL data directory. |
| `app-data` | `/app/data` | `wgswp.log`. |

`docker compose down` stops the containers and keeps both volumes.
`docker compose down -v` deletes them, including the database.

The application image is distroless and has no shell. Use `docker compose logs
app` for stdout, and copy the JSON log out instead of running `exec` inside the
app container:

```sh
docker compose cp app:/app/data/wgswp.log ./wgswp.log
```

## Updating

Back up the database before replacing the application:

```sh
docker compose exec -T postgres \
  pg_dump -U wgswp -d wgswp --format=custom \
  > "wgswp-$(date +%F-%H%M%S).dump"
```

Then update the checkout and rebuild:

```sh
git pull
docker compose up -d --build
curl -fsS http://localhost:3030/health
```

The PostgreSQL volume is left in place. Migrations are forward-only: a newer
release can migrate an older database, but an older binary cannot read a schema
that a newer release has already changed. If a release fails, keep the dump and
check out the previous tag before rebuilding.

If you change the PostgreSQL image tag in `docker-compose.yml`, run
`docker compose pull` first. Major PostgreSQL version upgrades need their own
migration; do not assume the data directory is compatible.

## Backup and restore

Create a custom-format dump:

```sh
docker compose exec -T postgres \
  pg_dump -U wgswp -d wgswp --format=custom \
  > "wgswp-$(date +%F-%H%M%S).dump"
```

If you changed `POSTGRES_USER` or `POSTGRES_DB`, substitute those values. Store
dumps outside the Compose project; the named volumes do not protect against
host loss.

Restore into a stopped application:

```sh
docker compose stop app
docker compose exec -T postgres dropdb -U wgswp --if-exists wgswp
docker compose exec -T postgres createdb -U wgswp -O wgswp wgswp
docker compose exec -T postgres pg_restore -U wgswp -d wgswp --no-owner \
  < wgswp-YYYYmmdd-HHMMSS.dump
docker compose start app
curl -fsS http://localhost:3030/health
```

A dump from an older release can be brought forward by the new binary's
migrations on startup. A dump from a newer release cannot be downgraded.

## Reverse proxy and TLS

The app speaks plain HTTP and does not terminate TLS. Do not expose port `3030`
directly to the internet.

1. Set `APP_ORIGIN` to the exact public HTTPS origin, for example
   `https://games.example.com`.
2. Set `TRUSTED_PROXY_HOPS=1` when exactly one reverse proxy sits in front.
3. Bind the published app port to loopback by changing the `app` ports entry in
   `docker-compose.yml`:

   ```yaml
   ports:
     - "127.0.0.1:${APP_PORT:-3030}:3030"
   ```

4. Remove the PostgreSQL `ports` entry in production, or bind it to
   `127.0.0.1`. The database should not be reachable from other hosts.
5. Restart the app:

   ```sh
   docker compose up -d
   ```

Leave `TRUSTED_PROXY_HOPS=0` when the app is accessed directly. `1` makes rate
limiting and login throttling trust the right-most `X-Forwarded-For` entry, so
only enable it when clients cannot reach the container directly.

Mount the app at the **root of a host or subdomain**; subpath mounting is not
supported. See
[Behind a reverse proxy](../../README.md#behind-a-reverse-proxy) for nginx,
Caddy, and Traefik examples, including the longer timeouts needed for
Steam-backed requests. `GET /health` is public and suitable for proxy and
container health checks.

## Troubleshooting

- **`port is already allocated`**: another service uses `3030` or `5432`. Set
  `APP_PORT` or `POSTGRES_PORT` in `.env` and update `APP_ORIGIN` if the app
  port changes.
- **App container restarts or exits**: run `docker compose logs app`. A missing
  `STEAM_API_KEY` or an empty database without `DEFAULT_ADMIN_*` fails at
  startup.
- **`password authentication failed`**: the PostgreSQL volume was initialized
  with a different `POSTGRES_PASSWORD`. The environment variable does not
  change an existing role. Either restore the old password or change it in
  PostgreSQL, then update `.env`.
- **Login POST is rejected or the session does not stick**: `APP_ORIGIN` does
  not match the browser URL. Update it, then `docker compose up -d`.
- **`missing required environment variable`**: `.env` is absent, misspelled,
  or lacks a required value.
- **Health check fails after an update**: check `docker compose logs app` and
  restore the previous tag and database dump if needed.
- **Disk usage grows**: old images and build caches accumulate. Inspect with
  `docker system df` and prune only after confirming no rollback image is
  needed.
