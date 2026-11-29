# Install on Proxmox LXC

The Proxmox installer creates an unprivileged Debian 13 LXC container on a
Proxmox VE host, installs PostgreSQL 18 inside it, deploys the latest published
Game Picker Utility release under systemd, and adds `/usr/bin/update` for
in-place updates.

The authoritative, full reference is
[`deploy/proxmox/README.md`](../../deploy/proxmox/README.md). This page covers
the common path. Use the reference for backup and restore, reverse proxy
details, the container layout, fork testing, upstream conventions, and the
verification record.

For a summary of all installation methods, see [Installation](README.md).

## Prerequisites

- Proxmox VE 8.x or 9.x, with a root shell on the host.
- A Debian 13 LXC template that the host can download or already has cached.
- A published `v*.*.*` GitHub release containing the `amd64` and `arm64`
  archives. The installer fetches the latest release.
- A Steam Web API key from
  <https://steamcommunity.com/dev/apikey>.
- A **static IP address or DHCP reservation** for the container. `APP_ORIGIN`
  is written at install time; if the container's address changes later, CSRF
  checks and the login cookie fail until `APP_ORIGIN` is updated.
- Roughly 1 vCPU, 1 GiB RAM, and 8 GiB disk. These are the container defaults.

The installer does not expose PostgreSQL outside the container. The app listens
on plain HTTP port `3030`.

## Install

Run this on the Proxmox host:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Ehs-Colin/what-game-should-we-play/main/deploy/proxmox/ct/wgswp.sh)"
```

The helper asks for the Steam API key and the bootstrap admin username
(default `admin`), creates the container, and prints the access URL when it is
healthy. If no admin password is supplied, a 24-character password is generated,
shown once at the end, and stored in `/root/wgswp.creds`.

### What the installer does

1. Creates an unprivileged Debian 13 LXC container with the defaults below.
2. Installs the runtime dependencies and PostgreSQL 18 from PGDG, pinned to
   major version 18 so a future major upgrade is not triggered implicitly.
3. Creates the `wgswp` system user and the `/opt/wgswp`, `/var/lib/wgswp`, and
   `/var/backups/wgswp` directories.
4. Downloads the latest release archive for the container architecture into
   `/opt/wgswp`.
5. Writes `/etc/wgswp/wgswp.env` with mode `0600`, including `APP_ORIGIN`,
   `DATABASE_URL`, the Steam key, and the bootstrap admin values.
6. Installs and starts the `wgswp` systemd unit, waits for `/health`, configures
   log rotation, and saves credentials to `/root/wgswp.creds`.

### Container defaults

| Setting | Default |
| ------- | ------- |
| OS | Debian 13 |
| CPU | 1 vCPU |
| RAM | 1024 MiB |
| Disk | 8 GiB |
| Unprivileged | yes |
| Architecture | amd64 or arm64 |

Override them with environment variables before `bash`, for example:

```bash
var_cpu=2 var_ram=2048 var_disk=16 \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/Ehs-Colin/what-game-should-we-play/main/deploy/proxmox/ct/wgswp.sh)"
```

### Unattended install

The first-run values can be supplied without prompts:

```bash
var_steam_api_key="your-32-character-key" \
var_admin_username="admin" \
var_admin_password="a-strong-password" \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/Ehs-Colin/what-game-should-we-play/main/deploy/proxmox/ct/wgswp.sh)"
```

- Omit `var_admin_password` to generate a 24-character password.
- A supplied admin password must be between 12 and 128 characters.
- The admin username must be 3-64 characters, start with a letter or number,
  and contain only letters, numbers, `.`, `_`, or `-`.

## First login

Open:

```text
http://<container-ip>:3030
```

Find the container ID with `pct list`. The container writes credentials to
`/root/wgswp.creds` with mode `0600`. It contains the PostgreSQL credentials,
the bootstrap admin username and password, and the Steam API key. From the
Proxmox host:

```bash
pct exec <ctid> -- cat /root/wgswp.creds
```

Sign in with the bootstrap account and create the real account when prompted.
Creating the real account disables the bootstrap account and deletes its
sessions. After that, `DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD` in
`/etc/wgswp/wgswp.env` are ignored. There is exactly one real account and no
password recovery, so store the real password safely.

Once the real account exists, you can remove `/root/wgswp.creds` after copying
the database password and Steam key somewhere safe.

Useful checks:

```bash
pct exec <ctid> -- systemctl status wgswp --no-pager
pct exec <ctid> -- curl -fsS http://127.0.0.1:3030/health
pct exec <ctid> -- journalctl -u wgswp -n 100 --no-pager
```

The application log is `/var/lib/wgswp/wgswp.log`. Log rotation is configured
in `/etc/logrotate.d/wgswp` with `copytruncate`, weekly rotation, four retained
files, and compression.

## Updating

From inside the container:

```bash
pct enter <ctid>
/usr/bin/update
```

Or without an interactive shell:

```bash
pct exec <ctid> -- /usr/bin/update
```

The update path:

1. Updates Debian packages and refreshes PostgreSQL 18 packages.
2. Checks GitHub for a newer application release.
3. If a release exists, dumps the database **before** stopping the service. A
   failed dump aborts the update while the old release is still running.
   Otherwise it saves the current binary and web assets under
   `/var/backups/wgswp/rollback`, stops the service, deploys the release,
   restores ownership, starts the service, and waits for `/health`.
4. If deployment or the health check fails, restores the previous binary and
   web assets, restarts the service, and leaves the database dump in place.
5. If no newer release exists, only the OS and PostgreSQL packages are updated
   and a running application is restarted so its connection pool is rebuilt.

Only the three newest database dumps are retained. Migrations are
**forward-only**: if a failed release already changed the schema in an
incompatible way, restoring the previous binary is not enough. Restore the
matching database dump as described in the reference.

See
[Updating](../../deploy/proxmox/README.md#updating) and
[Backup and restore](../../deploy/proxmox/README.md#backup-and-restore) in the
full reference.

## Reverse proxy and TLS

The app speaks plain HTTP on `:3030` and does not terminate TLS itself. Do not
expose port `3030` directly to the internet without a TLS-terminating reverse
proxy.

If you place it behind exactly one reverse proxy:

1. Set `APP_ORIGIN` in `/etc/wgswp/wgswp.env` to the exact public HTTPS origin,
   for example `APP_ORIGIN="https://games.example.com"`.
2. Set `TRUSTED_PROXY_HOPS=1`.
3. Block direct access to port `3030` from clients.
4. Restart the service:

   ```bash
   pct exec <ctid> -- systemctl restart wgswp
   ```

Leave `TRUSTED_PROXY_HOPS=0` when the app is accessed directly; it is the
installer default. Mount the app at the **root of a host or subdomain**.
Mounting it under a subpath such as `/wgswp/` is not supported.

`TRUSTED_PROXY_HOPS=1` makes rate limiting and login throttling trust the
right-most `X-Forwarded-For` entry. Only enable it when clients cannot reach the
container directly, otherwise they can spoof their address and bypass the
per-IP limits.

See
[Reverse proxy and TLS](../../deploy/proxmox/README.md#reverse-proxy-and-tls)
for the container-specific steps, and
[Behind a reverse proxy](../../README.md#behind-a-reverse-proxy) for nginx,
Caddy, and Traefik examples, including the longer timeouts needed for
Steam-backed requests.

## More detail

- [Container layout](../../deploy/proxmox/README.md#container-layout)
- [Backup and restore](../../deploy/proxmox/README.md#backup-and-restore)
- [Troubleshooting](../../deploy/proxmox/README.md#troubleshooting)
- [Fork and branch testing](../../deploy/proxmox/README.md#fork-and-branch-testing)

## Troubleshooting

- **Already installed:** the installer refuses to overwrite an existing
  `/opt/wgswp/wgswp`. Use `/usr/bin/update`.
- **No installable release:** publish a `v*.*.*` tag with the amd64 and arm64
  archives and `sha256sums.txt`.
- **Service not healthy:** check `systemctl status wgswp` and
  `journalctl -u wgswp -n 100`.
- **PostgreSQL problems:** check `systemctl status postgresql` and
  `journalctl -u postgresql`.
- **IP address changed:** update `APP_ORIGIN` in `/etc/wgswp/wgswp.env` and
  restart `wgswp`.
- **Disk full:** free space in `/var/backups/wgswp` or grow the container disk;
  the update fails before starting a half-deployed release.
