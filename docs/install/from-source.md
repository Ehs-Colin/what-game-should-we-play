# Install from source

This guide builds Game Picker Utility (WGSWP) from source and runs it under
systemd on a Linux host with a local PostgreSQL 18 instance. It mirrors the
layout used by the [Proxmox LXC](proxmox-lxc.md) installer, so service
commands, paths, and backups are the same.

Use this guide when you want to compile the binary yourself or run the service
on an existing server without Docker or Proxmox.

For a summary of all installation methods, see [Installation](README.md).

## Prerequisites

- A Linux host (amd64 or arm64).
- Go 1.27.1 or newer, matching `go.mod`. If your distribution packages an older
  Go, install it from <https://go.dev/dl/>.
- PostgreSQL 18. This is the version used by the Docker and Proxmox
  deployments; other major versions are not part of the tested setup.
- Git, curl, and CA certificates.
- A Steam Web API key from
  <https://steamcommunity.com/dev/apikey>.
- A stable IP address or hostname.
- Root or sudo access.

Node is not required. The frontend is static and ships in `web/public`; there
is no frontend build step.

The examples below use Debian 13. Adjust package names for other
distributions.

## 1. Install PostgreSQL 18

If your distribution already provides PostgreSQL 18, install it with the
distribution packages and skip the PGDG repository setup.

On Debian 13, add the PostgreSQL APT repository and install version 18:

```sh
sudo apt update
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
sudo apt install -y postgresql-18
```

The package starts PostgreSQL and enables it at boot. Create the database role
and database:

```sh
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE wgswp LOGIN PASSWORD 'replace-with-a-url-safe-password';
CREATE DATABASE wgswp OWNER wgswp;
SQL
```

Use only letters, digits, `-`, `_`, and `.` in the password. The password is
embedded in `DATABASE_URL`, and reserved characters such as `@`, `:`, `/`, and
`?` must be percent-encoded there. Keeping the password URL-safe avoids a
mismatch between the role password and the connection string.

PostgreSQL listens on `127.0.0.1` by default on Debian. Leave it that way; the
application connects locally.

## 2. Create the service account and directories

```sh
sudo adduser --system --group --home /var/lib/wgswp --shell /usr/sbin/nologin wgswp
sudo install -d -m 0750 -o wgswp -g wgswp /var/lib/wgswp
sudo install -d -m 0755 /opt/wgswp
sudo install -d -m 0700 /var/backups/wgswp
sudo ln -sfn /var/lib/wgswp /opt/wgswp/data
sudo chown -h wgswp:wgswp /opt/wgswp/data
```

`/opt/wgswp/data` is a symlink into `/var/lib/wgswp` because the server writes
its log to `data/wgswp.log` relative to the working directory. Keeping the
writable data outside `/opt/wgswp` lets you replace the deployment without
touching user data.

## 3. Build and install the application

```sh
git clone https://github.com/Ehs-Colin/what-game-should-we-play.git
cd what-game-should-we-play

CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /tmp/wgswp ./cmd/server

sudo install -m 0755 -o wgswp -g wgswp /tmp/wgswp /opt/wgswp/wgswp
sudo install -d -m 0755 -o wgswp -g wgswp /opt/wgswp/web/public
sudo cp -a web/public/. /opt/wgswp/web/public/
sudo chown -R wgswp:wgswp /opt/wgswp/web
```

The binary embeds the database migrations, so no migration files are needed at
runtime. The static frontend in `web/public` is required at startup; the server
does not embed it.

To build for a different architecture, set `GOOS` and `GOARCH`, for example:

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 \
  go build -trimpath -ldflags "-s -w" -o /tmp/wgswp ./cmd/server
```

## 4. Create the environment file

Create `/etc/wgswp/wgswp.env`:

```sh
sudo install -d -m 0700 /etc/wgswp
sudo tee /etc/wgswp/wgswp.env >/dev/null <<'EOF'
PORT=3030
APP_ORIGIN="http://192.0.2.10:3030"
TRUSTED_PROXY_HOPS=0

DATABASE_URL="postgres://wgswp:replace-with-a-url-safe-password@127.0.0.1:5432/wgswp?sslmode=disable"
DATABASE_MAX_OPEN_CONNS=10

STEAM_API_KEY="your-32-character-steam-api-key"
DEFAULT_ADMIN_USERNAME="admin"
DEFAULT_ADMIN_PASSWORD="a-strong-password"
EOF
sudo chown root:root /etc/wgswp/wgswp.env
sudo chmod 600 /etc/wgswp/wgswp.env
```

Replace the placeholders:

- `APP_ORIGIN` must be the exact scheme, host, and port users open. For direct
  access that is the host's address and port, for example
  `http://192.0.2.10:3030`. If a reverse proxy terminates TLS, use the public
  HTTPS origin instead.
- `DATABASE_URL` must match the role and database created in step 1.
- `DEFAULT_ADMIN_USERNAME` must be 3-64 characters and
  `DEFAULT_ADMIN_PASSWORD` must be 12-128 characters. They are used only while
  the database has no accounts. If no account exists and either value is
  missing, startup fails.

The values are quoted for systemd's `EnvironmentFile` parser. Do not put an
`.env` file in `/opt/wgswp`; configuration belongs only in this file.

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `PORT` | `3030` | HTTP listen port. |
| `APP_ORIGIN` | `http://localhost:5959` | Public origin as the browser sees it. Set this explicitly. |
| `TRUSTED_PROXY_HOPS` | `0` | Number of reverse proxies in front of the app. |
| `DATABASE_URL` | required | PostgreSQL connection string. |
| `DATABASE_MAX_OPEN_CONNS` | `10` | Maximum PostgreSQL connections. |
| `STEAM_API_KEY` | required | Steam Web API key. |
| `DEFAULT_ADMIN_USERNAME` | none | Bootstrap account name on an empty database. |
| `DEFAULT_ADMIN_PASSWORD` | none | Bootstrap account password on an empty database. |
| `STEAM_API_TIMEOUT` | `5` | Seconds allowed for one Steam API request. |
| `STEAM_REFRESH_INTERVAL` | `604800` | Seconds between library and app-detail refreshes (7 days). |

## 5. Create the systemd unit

```sh
sudo tee /etc/systemd/system/wgswp.service >/dev/null <<'EOF'
[Unit]
Description=Game Picker Utility (WGSWP)
Wants=network-online.target
After=network-online.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=wgswp
Group=wgswp
WorkingDirectory=/opt/wgswp
EnvironmentFile=/etc/wgswp/wgswp.env
ExecStart=/opt/wgswp/wgswp
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/wgswp

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now wgswp
```

`ProtectSystem=strict` makes `/opt/wgswp` read-only to the service, while
`ReadWritePaths=/var/lib/wgswp` keeps the log writable through the
`/opt/wgswp/data` symlink.

Check the service:

```sh
sudo systemctl status wgswp --no-pager
curl -fsS http://127.0.0.1:3030/health
sudo journalctl -u wgswp -n 100 --no-pager
```

Migrations run automatically on startup. If the service exits, read the
journal first; configuration errors are reported there.

## 6. First login

Open the URL from `APP_ORIGIN` and sign in with the bootstrap account.

Create the real account when prompted. This disables the bootstrap account,
deletes its sessions, and signs you in as the real account. After that the
environment variables are ignored. There is exactly one real account and no
password recovery, so keep the real password safe.

## Log rotation

The server writes JSON lines to `/var/lib/wgswp/wgswp.log` and does not rotate
the file itself. Add the same logrotate configuration used by the Proxmox
installer:

```sh
sudo tee /etc/logrotate.d/wgswp >/dev/null <<'EOF'
/var/lib/wgswp/wgswp.log {
    weekly
    rotate 4
    compress
    missingok
    notifempty
    copytruncate
    su wgswp wgswp
}
EOF
```

`copytruncate` keeps the running process writing to the same file.

## Updating

Back up the database and save the current release before replacing it:

```sh
sudo -u postgres pg_dump --format=custom --no-owner wgswp \
  > "wgswp-$(date +%F-%H%M%S).dump"

sudo cp -a /opt/wgswp/wgswp /var/backups/wgswp/wgswp.previous
sudo rm -rf /var/backups/wgswp/web.previous
sudo cp -a /opt/wgswp/web /var/backups/wgswp/web.previous
```

Then check out the new version, rebuild, and reinstall:

```sh
cd what-game-should-we-play
git fetch --tags
git checkout v0.1.1   # or the tag or commit you intend to run

CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /tmp/wgswp ./cmd/server

sudo systemctl stop wgswp
sudo install -m 0755 -o wgswp -g wgswp /tmp/wgswp /opt/wgswp/wgswp
sudo rm -rf /opt/wgswp/web/public
sudo cp -a web/public /opt/wgswp/web/public
sudo chown -R wgswp:wgswp /opt/wgswp/web
sudo systemctl start wgswp
curl -fsS http://127.0.0.1:3030/health
```

If the service does not become healthy, restore the previous release:

```sh
sudo systemctl stop wgswp
sudo install -m 0755 -o wgswp -g wgswp \
  /var/backups/wgswp/wgswp.previous /opt/wgswp/wgswp
sudo rm -rf /opt/wgswp/web/public
sudo cp -a /var/backups/wgswp/web.previous/public /opt/wgswp/web/public
sudo chown -R wgswp:wgswp /opt/wgswp/web
sudo systemctl start wgswp
```

Migrations are **forward-only**. If the failed release already changed the
schema in an incompatible way, restoring the previous binary is not enough.
Restore the matching database dump from before the update.

## Backup and restore

Create a custom-format dump:

```sh
sudo -u postgres pg_dump --format=custom --no-owner wgswp \
  > "wgswp-$(date +%F-%H%M%S).dump"
```

The dump contains users, sessions, the Steam cache, libraries, and wishlists.
It does not contain the application log, the deployed release, or
`/etc/wgswp/wgswp.env`. Back up the environment file separately because it
holds the database password and Steam API key.

Store dumps off the host. A dump next to the database does not protect against
host loss.

Restore into a stopped service:

```sh
sudo systemctl stop wgswp
sudo -u postgres dropdb --if-exists wgswp
sudo -u postgres createdb --owner=wgswp wgswp
sudo -u postgres pg_restore --no-owner --dbname=wgswp /path/to/wgswp-dump
sudo systemctl start wgswp
curl -fsS http://127.0.0.1:3030/health
```

A dump from an older release can be brought forward by the new binary's
migrations on startup. A dump from a newer release cannot be downgraded.

## Reverse proxy and TLS

The app speaks plain HTTP on port `3030` and does not terminate TLS. Do not
expose it directly to the internet.

1. Set `APP_ORIGIN` in `/etc/wgswp/wgswp.env` to the exact public HTTPS origin,
   for example `APP_ORIGIN="https://games.example.com"`.
2. Set `TRUSTED_PROXY_HOPS=1` when exactly one reverse proxy sits in front.
3. Firewall port `3030` so clients cannot reach it directly. When the proxy
   runs on the same host, loopback access still works.
4. Restart the service:

   ```sh
   sudo systemctl restart wgswp
   ```

Leave `TRUSTED_PROXY_HOPS=0` when the app is accessed directly.
`TRUSTED_PROXY_HOPS=1` makes rate limiting and login throttling trust the
right-most `X-Forwarded-For` entry. Only enable it when clients cannot reach
the service directly, otherwise they can spoof their address and bypass the
per-IP limits.

Mount the app at the **root of a host or subdomain**; subpath mounting is not
supported. See
[Behind a reverse proxy](../../README.md#behind-a-reverse-proxy) for nginx,
Caddy, and Traefik examples, including the longer timeouts needed for
Steam-backed requests. `GET /health` is public and suitable for proxy and
monitoring checks.

## Troubleshooting

- **`missing required environment variable`**: the service is not reading
  `/etc/wgswp/wgswp.env`, or `DATABASE_URL` or `STEAM_API_KEY` is empty. Check
  the unit's `EnvironmentFile` path and the file contents.
- **`connection refused` or `database "wgswp" does not exist`**: PostgreSQL is
  not running, or the role and database from step 1 are missing. Check
  `systemctl status postgresql`.
- **`password authentication failed`**: the password in `DATABASE_URL` does not
  match the role. If the password contains reserved characters, percent-encode
  them in the URL rather than changing the role password.
- **`permission denied` writing `data/wgswp.log`**: `/var/lib/wgswp` is not
  owned by `wgswp`, or `/opt/wgswp/data` is not a symlink to it. Re-run the
  ownership commands from step 2.
- **Login POST is rejected or the session does not stick**: `APP_ORIGIN` does
  not match the browser URL. Update it and restart the service.
- **Startup fails after an update**: check `journalctl -u wgswp -n 100`. If the
  release is bad, restore the previous binary and, if necessary, the database
  dump.
- **`web/public/index.html` is missing**: the static assets were not copied.
  Re-run the `cp -a web/public` and ownership commands.
- **Steam requests time out**: confirm outbound HTTPS access, and raise the
  reverse proxy's read and send timeouts to at least 300 seconds. The server
  allows up to 300 seconds per response.
