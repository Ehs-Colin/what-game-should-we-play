# Game Picker Utility

Game Picker Utility is a self-hosted web application that helps groups decide what to play by importing multiple Steam users' owned and wishlisted games into a local database and finding the titles they have in common. It supports reusable groups and ad hoc user selection to find common games. It caches steam users and games for quicker comparison results with detailed information on each multiplayer game. The application can be deployed with Docker, as a Proxmox LXC container, or natively under systemd behind a TLS-terminating reverse proxy. The aim is to answer one simple question:

> What Game Should We Play?

## Motivation

The idea for this project was to allow a group of gamers to compare and select new or interesting games to play that they already owned.

## Quick Start

The fastest path is the Docker Compose stack. You need Docker Engine 24 or newer
with the Compose v2 plugin, Git, and a
[Steam Web API key](https://steamcommunity.com/dev/apikey).

```sh
git clone https://github.com/Ehs-Colin/what-game-should-we-play.git
cd what-game-should-we-play

cat > .env <<'EOF'
STEAM_API_KEY=your-steam-api-key
POSTGRES_PASSWORD=use-a-long-url-safe-password
APP_ORIGIN=http://localhost:3030
DEFAULT_ADMIN_USERNAME=admin
DEFAULT_ADMIN_PASSWORD=change-this-before-first-login
EOF
chmod 600 .env

docker compose up -d --build
```

Open <http://localhost:3030> and sign in with the bootstrap account from
`DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD`. Create the real account
when prompted; the bootstrap account is then disabled. The app image is built
from this checkout, so the first start takes a few minutes; `GET /health`
returns `200 {"ok":true,...}` when the stack is ready.

`docker compose ps` shows both services, and `docker compose logs -f app`
follows the server log. Replace the sample `POSTGRES_PASSWORD` with a longer,
URL-safe value (letters, digits, `-`, `_`, `.`) and choose a strong admin
password for anything beyond a local trial.

For Proxmox, from-source installs, production TLS, backups, and updates, follow
[Installation](docs/install/README.md).

## Installation

Deployment guides for Docker, Proxmox VE LXC, and a native from-source install
with systemd are in [`docs/install`](docs/install/README.md). Running the server
from a checkout and putting it behind a reverse proxy have their own pages:
[`docs/local-development.md`](docs/local-development.md) and
[`docs/reverse-proxy.md`](docs/reverse-proxy.md).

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

## Usage

The header links to **Find Common Games**, **Users**, **Groups**,
**Import Steam User**, and the **Admin Panel**. A typical session imports each
player, saves them in a group, then compares the group's libraries.

### Import a user

Open **Import Steam User** and enter the part after
`steamcommunity.com/id/`, a SteamID64, or a `steamcommunity.com/profiles/`
link, then choose **Look up**. SteamID lookups accept an optional
**Custom username** as the stored label. Choose **Import User** to queue the
library and wishlist import; the page polls the job and reports progress,
skipped apps, and failures. A user whose stored library is out of date, or
whose last import failed, shows **Update user** instead; only users with a
completed import can be compared.

### Create groups

Open **Groups** and choose **+ Create Group**, enter a unique name, and the new
group opens with an empty member list. Under **Add members**, search the stored
Steam users and choose **Add** for each one; **Remove** takes a member out, and
**Rename** and **Delete group** sit in the group summary. Groups are reusable
selections, so later membership changes apply to every comparison that uses the
group.

### Compare common games

Open **Find Common Games**, search for a user or group, and choose **Add**;
adding a group adds all of its members. Select at least two distinct users (up
to 25), set **Maximum games** to a value between 1 and 100, and choose
**Find Common Games**. The table ranks released multiplayer games by how many
selected users own or wishlist each one. Expand a row to see who owns, wishes
for, or is missing the game, plus price and platform details; a user who both
owns and wishlists a game is counted once.

## Reverse proxy

The server speaks plain HTTP and belongs behind a TLS-terminating reverse proxy
such as nginx, Caddy, or Traefik, mounted at the **root of a (sub)domain**. Set
`APP_ORIGIN` to the public HTTPS origin and, when exactly one proxy sits in
front, set `TRUSTED_PROXY_HOPS=1`.

Configuration notes, proxy timeouts, health checks, and nginx, Caddy, and
Traefik examples are in [`docs/reverse-proxy.md`](docs/reverse-proxy.md).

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

## Contributing

If you'd like to contribute, please fork the repository and open a pull request to the `main` branch.
