# TeddyCloud BFF sidecar

A small backend-for-frontend (Bun + Hono + SQLite) that runs next to an
**unmodified** [TeddyCloud](https://github.com/toniebox-reverse-engineering/teddycloud)
core and adds multi-user features to the web UI in this repository. The core is
not patched. Everything the BFF can't own itself goes through the core's REST API.

Documentation:

- [Features](docs/FEATURES.md): what admins and users can do, with screenshots
- [Architecture](docs/ARCHITECTURE.md): components, request flow, data ownership, database, ownership model
- [Security](docs/SECURITY.md): threat model, sessions, known limitations, deployment checklist
- [Testing](docs/TESTING.md): unit, API and end-to-end tests

Background and guardrails are in the ADRs:

- [0001: BFF sidecar](docs/adr/0001-bff-sidecar.md): why a sidecar, what it may write
- [0002: User login and auto-assignment](docs/adr/0002-user-login-and-auto-assignment.md): sessions, roles, `forward_auth` in front of the core
- [0003: Users delete their own uploads](docs/adr/0003-users-delete-own-uploads.md)

## What it does

| Area | Routes (prefix `/api/v2` unless noted) |
|------|------------------------------------------|
| Health / feature info | `GET /health`, `GET /api/info` |
| Login, sessions, password change | `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/password` |
| User management (admin) | `/users`, `/audit` |
| Gate in front of the core | `GET /api/v2/auth/forward` (Caddy `forward_auth`), role-based whitelist of core endpoints |
| Ownership-filtered core views | `GET /api/getTagIndex`, `GET /api/getBoxes` |
| Owners and shared Tonies | `/owners`, `/owners/assignments`, `/tonies/:uid/owner`, `/tonies/:uid/shares`, `/ownership-events` |
| Boxes and box settings for owners | `/boxes`, `/boxes/poll`, `/boxes/:id/settings` |
| Auto-assignment | a new Tonie placed on a box gets the box owner (polling, `BFF_BOX_POLL_MS`) |
| Notes, categories, custom names | `/tonies/:uid/notes`, `/categories`, `/tonies/:uid/categories`, `/tonie-names`, `/tonies/:uid/name` |
| Custom Tonie models (`tonies.custom.json`) | `/custom-tonies`, `/custom-tonies:batch`, `/custom-images` |
| Catalog overrides (song metadata/images) | `/catalog/...`, `/catalog/contrib-yaml` (YAML for a tonies-json contribution) |
| Library uploads with owner tracking | `POST /api/fileUpload`, `/api/pcmUpload`, `/api/tafUpload`, `/api/fileEncode`, `/api/fileMove`, `/library/files`, `/library/file` |

Data owned by the BFF:

- its SQLite database in `BFF_DATA_DIR`
- `tonies.custom.json` in `BFF_CONFIG_DIR` (written atomically, with backups)
- images in `BFF_CUSTOM_IMG_DIR`

## Configuration

All configuration comes from environment variables (see `src/config.ts`).

| Variable | Default | Meaning |
|----------|---------|---------|
| `BFF_PORT` | `3001` | HTTP port |
| `BFF_CORE_URL` | `http://teddycloud:80` | Base URL of the TeddyCloud core |
| `BFF_CORE_TIMEOUT_MS` | `10000` | Timeout for core calls |
| `BFF_DATA_DIR` | `/data/bff` | SQLite database and write backups |
| `BFF_CONFIG_DIR` | `/data/config` | Core config dir (holds `tonies.custom.json`) |
| `BFF_CUSTOM_IMG_DIR` | `/data/custom_img` | Core `www/custom_img` dir |
| `BFF_CORS_ORIGIN` | `*` | Allowed browser origin; set it to your public URL |
| `BFF_COOKIE_SECURE` | `true` | `Secure` flag on the session cookie; `false` only for plain-HTTP dev |
| `BFF_SESSION_TTL_HOURS` | `720` | Session lifetime |
| `BFF_LOGIN_MAX_FAILURES` / `BFF_LOGIN_LOCK_MINUTES` | `5` / `15` | Account lock after failed logins |
| `BFF_LOGIN_IP_MAX_FAILURES` / `BFF_LOGIN_IP_WINDOW_MINUTES` | `30` / `15` | Per-IP rate limit (HTTP 429) |
| `BFF_BOX_POLL_MS` | `5000` | Poll interval for auto-assignment, `0` disables it |
| `BFF_MAX_IMAGE_BYTES` / `BFF_MAX_IMAGE_PIXELS` | 5 MiB / `4096` | Image upload limits |
| `BFF_MAX_UPLOAD_BYTES` / `BFF_UPLOAD_TIMEOUT_MS` | 2 GiB / 30 min | Library upload pass-through limits |
| `BFF_BOOTSTRAP_ADMIN_USER` | – | Creates the first admin on start, only while no admin exists |
| `BFF_BOOTSTRAP_ADMIN_PASSWORD` / `BFF_BOOTSTRAP_ADMIN_PASSWORD_FILE` | – | Its password (the `_FILE` variant suits Docker secrets) |

Admin CLI (run inside the BFF container, same environment):

```sh
bun src/cli.ts create-admin <name>     # create an admin
bun src/cli.ts reset-password <name>   # set password, clear lockout, end sessions
bun src/cli.ts list-users
```

The password comes from `BFF_ADMIN_PASSWORD` or the first line of stdin. It's
never passed as an argument, so it stays out of the shell history.

The web UI finds the BFF through `VITE_APP_TEDDYCLOUD_BFF_URL`, which is read at
build time. With the example reverse proxy, that's the public origin, e.g.
`VITE_APP_TEDDYCLOUD_BFF_URL=https://teddycloud.example.com npm run build`. If it's
empty (the default), the UI hides the BFF features and behaves like upstream.

## Running it next to TeddyCloud

Deployment has two parts:

1. **Web UI**: build this repository (`npm ci`, then
   `VITE_APP_TEDDYCLOUD_BFF_URL=https://teddycloud.example.com npm run build` in the repo root)
   and serve `dist/` under `/web`, either built into a core image the way upstream
   does it (`make web`) or served by the reverse proxy.
2. **BFF**: its own container, built from [`Dockerfile`](Dockerfile), which runs
   as the unprivileged `bun` user (uid 1000).

[`examples/docker-compose.example.yml`](examples/docker-compose.example.yml) and
[`examples/Caddyfile.example`](examples/Caddyfile.example) show a complete
setup: Caddy is the only origin for the browser, the BFF answers its own routes,
and every other request reaches the core only after `forward_auth` against the
BFF. Tonieboxes keep connecting to the core directly.

> Without the reverse proxy and `forward_auth`, the core API is unprotected,
> and the BFF's roles only apply to the BFF's own routes.

## Development

```sh
cd bff
bun install
bun run dev          # watch mode, needs a reachable core (BFF_CORE_URL)
bun test             # unit and API tests with a fake core
bun run typecheck
```

`test/e2e-live.test.ts` runs only against a live stack and is skipped unless its
environment variables are set.

## License

GPL-2.0-or-later, the same as the TeddyCloud core. See [LICENSE](LICENSE) for the
full text of the GNU General Public License, version 2:

    SPDX-License-Identifier: GPL-2.0-or-later
