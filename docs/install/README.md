# Installation

Game Picker Utility (WGSWP) is a single Go server backed by PostgreSQL. It
serves plain HTTP on port `3030` and is designed to run behind a
TLS-terminating reverse proxy.

Three installation methods are supported:

| Method | Best for | PostgreSQL | Updates |
| ------ | -------- | ---------- | ------- |
| [Docker](docker.md) | A host that already runs Docker, or a quick trial | PostgreSQL 18 container | Rebuild and restart the Compose stack |
| [Proxmox LXC](proxmox-lxc.md) | Proxmox VE hosts, with a one-command installer | PostgreSQL 18 inside the container | `/usr/bin/update` inside the container |
| [From source](from-source.md) | An existing Linux server with a custom layout | Your own PostgreSQL 18 | Rebuild the binary and restart the service |

All three methods produce the same deployment: one `wgswp` process on port
`3030`, a PostgreSQL database, and a writable `data/` directory for
`wgswp.log`.

## Before you begin

You need:

- A **Steam Web API key** from
  <https://steamcommunity.com/dev/apikey>. The server refuses to start without
  one.
- A **stable address** for the installation. `APP_ORIGIN` must match the URL
  users open; if the address changes later, login and CSRF checks fail until
  it is updated.
- Roughly **1 vCPU, 1 GiB RAM, and 8 GiB disk** for a small group. Steam
  responses are cached, but libraries and wishlists grow the database over
  time.
- Outbound HTTPS access to the Steam Web API.
- A **TLS-terminating reverse proxy** such as nginx, Caddy, or Traefik if the
  installation is reachable from the internet. Do not publish port `3030`
  directly. See
  [Behind a reverse proxy](../../README.md#behind-a-reverse-proxy).

The server must be mounted at the **root of a host or subdomain** (for example
`https://games.example.com`). A subpath such as `/wgswp/` is not supported.

## Docker

Builds the application image from the included `Dockerfile`, starts PostgreSQL
18 in a second container, and keeps the database and application log in named
volumes. This is the quickest way to try the application on a machine that
already has Docker.

There is no official prebuilt image yet, so Compose builds from the local
checkout. A future registry image can replace the `build: .` entry without
changing the rest of the setup.

```sh
git clone https://github.com/Ehs-Colin/what-game-should-we-play.git
cd what-game-should-we-play
# Create .env with STEAM_API_KEY, POSTGRES_PASSWORD, APP_ORIGIN, ...
docker compose up -d --build
```

Open <http://localhost:3030> and sign in with the bootstrap account.

[Full Docker installation guide](docker.md)

## Proxmox LXC

Creates an unprivileged Debian 13 LXC container on a Proxmox VE host, installs
PostgreSQL 18 locally, deploys the latest GitHub release under systemd, and
adds an `/usr/bin/update` helper that backs up the database before replacing
the application.

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Ehs-Colin/what-game-should-we-play/main/deploy/proxmox/ct/wgswp.sh)"
```

The installer asks for the Steam API key and bootstrap admin credentials, then
prints the access URL. It requires a published `v*.*.*` release with `amd64`
and `arm64` archives.

[Full Proxmox LXC installation guide](proxmox-lxc.md)

## From source

Builds the Go binary on the target Linux host and runs it under systemd with a
local PostgreSQL 18 instance. Use this when you want the service layout of the
Proxmox container without Proxmox, or when you need to build for an
architecture or patch level the release archives do not cover.

Requirements are Go 1.27.1 or newer, PostgreSQL 18, Git, and a Linux host.
Node is not needed to build or run the server.

[Full from-source installation guide](from-source.md)

## After installation

1. Open the URL and sign in with the bootstrap account from
   `DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD`.
2. Create the real account when prompted. This disables the bootstrap account
   and deletes its sessions. There is exactly one real account and **no
   password recovery**, so store the password safely.
3. Check `GET /health`; it returns `200 {"ok":true,...}` without
   authentication.
4. Put the installation behind TLS before exposing it. Set `APP_ORIGIN` to the
   public HTTPS origin and, when exactly one proxy sits in front, set
   `TRUSTED_PROXY_HOPS=1`. See
   [Behind a reverse proxy](../../README.md#behind-a-reverse-proxy).
5. Copy database backups off the host. Each guide describes its own backup
   procedure; automatic backups are not a substitute for off-host copies.

## Choosing a method

- Choose **Docker** if Docker is already part of your workflow, or if you want
  to evaluate the application without installing system packages.
- Choose **Proxmox LXC** if you run Proxmox VE and want a self-contained
  container with update, rollback, and backup helpers already wired up.
- Choose **from source** if you already operate a Linux server with
  PostgreSQL, need a custom service layout, or want to build the binary
  yourself.
