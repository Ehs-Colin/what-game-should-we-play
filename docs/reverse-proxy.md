# Behind a reverse proxy

Game Picker Utility (WGSWP) speaks plain HTTP and relies on a TLS-terminating
reverse proxy when it is reachable from the internet. This page covers the
configuration shared by every deployment method; for deployment-specific
steps, see [Installation](install/README.md).

Run the server at the **root of a host or subdomain** (for example
`https://games.example.com`). Mounting it under a subpath like `/wgswp/` is not
supported. Any reverse proxy works; examples for nginx, Caddy, and Traefik are
below.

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

## nginx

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

## Caddy

Caddy provisions TLS and appends `X-Forwarded-For` automatically:

```caddyfile
games.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3030
}
```

## Traefik (Docker labels)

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
