# Security model

This document describes what the BFF sidecar protects, how, and where its
protection ends. Design background: [ADR 0001](adr/0001-bff-sidecar.md) (sidecar,
data ownership), [ADR 0002](adr/0002-user-login-and-auto-assignment.md) (login,
gate, roles), [ADR 0003](adr/0003-users-delete-own-uploads.md) (own uploads).
Component overview: [ARCHITECTURE.md](ARCHITECTURE.md).

## Threat model in one paragraph

The TeddyCloud core has **no authentication** on its web API: anyone who can
reach its HTTP port can read and change everything, including settings,
certificates and the library. This fork therefore puts the core behind a gate.
Caddy is the single origin for browsers; every request that would reach the core
is first sent to the BFF (`forward_auth` → `GET /api/v2/auth/forward`), which
decides based on the session, the role and ownership. The Tonieboxes do **not**
go through the gate: they talk to the core directly on port 443 with client
certificates (mTLS), as in upstream TeddyCloud.

```
Browser ──HTTPS──> Caddy ─┬─ /api/v2/*, /health, /api/info, filtered core routes ──> BFF ──HTTP──> core :80
                          ├─ /web/*  (static bundle)
                          └─ everything else ── forward_auth (BFF decides) ──> core :80
Toniebox ──mTLS :443──────────────────────────────────────────────────────────────> core :443
```

See [`examples/Caddyfile.example`](../examples/Caddyfile.example) and
[`examples/docker-compose.example.yml`](../examples/docker-compose.example.yml).

## Access to the core (`src/auth/core-policy.ts`)

The decision is a pure function over method, forwarded URI and user. Unknown
routes are denied, **including GET**, because the core exposes writing triggers
as GET (for example `/api/triggerWriteConfig`).

| Request | Anonymous | User | Admin |
|---|---|---|---|
| `GET`/`HEAD` `/` and `/web/*` (UI and login page) | allowed | allowed | allowed |
| Other static files (`/custom_img/*`, plugins, covers) | 401 | read only | all |
| Box API over HTTP (`/v1`, `/v2`, `/v3`, `/reverse*`) | 403 | 403 | 403 |
| Exceptions: `/v1/time`, `/reverse/v1/time`, `/reverseGeneric/*` (read) | 401 | allowed | allowed |
| `/robots.txt` | 403 (answered by Caddy) | 403 | 403 |
| Read allowlist (`/api/stats`, `/api/toniesJson`, `/api/fileIndexV2`, `/api/settings/get/*`, `/api/sse`, `/content/download/*`, `/cache/*`, …) | 401 | allowed | allowed |
| `/content/json/get|set/<ruid>`, `/api/getTagInfo` | 401 | only own or shared Tonies, `overlay` only for own boxes | allowed |
| Library upload/encode/mkdir | 401 | only with `library_write` and `special=library`, no `overlay` | allowed |
| `/api/fileDelete`, `/api/dirDelete`, `/api/fileMove` | 401 | 403 (users delete their own uploads via the BFF) | allowed |
| Anything else | 401 | 403 | allowed |

BFF endpoints outside `/api/v2/*` (`/health`, `/api/info`) are public. Inside
`/api/v2/*` only `POST /auth/login` and `GET /auth/forward` work without a session
(`src/auth/bff-policy.ts`); everything else needs a login, and a table of
admin-only routes plus ownership checks per Tonie, owner and library file applies.

`/api/getTagIndex` and `/api/getBoxes` are answered by the BFF with the core's
response shape, filtered to the user's own Tonies and boxes.

Hardening details in the gate:

- The forwarded path is URL-decoded once; `..`, `\`, NUL and a leading `//` are
  rejected, inner `//` are collapsed, so the decision is made on the path the
  core serves.
- Query parameters (`ruid`, `overlay`, `special`) are read the way the core reads
  them (substring search, fixed buffer lengths, `src/lib/core-query.ts`), so
  tricks like `?xoverlay=` or the upstream form `?ruid=X?overlay=Y` cannot make
  the gate and the core see different values.

### robots.txt

The core locks itself after any request to `/robots.txt` and stays locked until
it is restarted. Caddy answers `/robots.txt` itself and the gate never forwards
it. Never send HTTP requests to the box port either.

## Authentication and sessions

| Aspect | Implementation |
|---|---|
| Password hashing | argon2id via `Bun.password` (memory cost 19,456 KiB, time cost 2), `src/lib/passwords.ts` |
| Password policy | 10 to 256 characters; enforced on create, reset, change and bootstrap |
| Session token | 32 random bytes (base64url); the database stores only its SHA-256 |
| Cookie | `teddy_session`, `HttpOnly`, `Secure` (unless `BFF_COOKIE_SECURE=false`), `SameSite=Lax`, `Path=/` |
| Session lifetime | `BFF_SESSION_TTL_HOURS`, default 720 h (30 days), sliding: extended on use (at most once a minute) |
| Account lockout | 5 wrong passwords lock the account for 15 min (HTTP 423); configurable |
| Per-IP limit | 30 failed logins per IP in 15 min, then HTTP 429; in memory, reset on restart |
| User enumeration | unknown or disabled accounts answer like a wrong password, with the same hashing cost |
| Password change | ends all other sessions of the user |
| Disabled account | its sessions stop working immediately |
| Last admin | cannot be demoted, disabled or deleted |
| First admin | `BFF_BOOTSTRAP_ADMIN_USER` + password or password file, only while no admin exists; or `bun src/cli.ts create-admin` |

The per-IP limit uses the **first** `X-Forwarded-For` entry. Caddy replaces that
header for clients it does not trust, which makes it reliable in the example
setup. If another reverse proxy sits in front of Caddy, configure
`trusted_proxies` (with `trusted_proxies_strict`) and pass
`header_up X-Forwarded-For {client_ip}` to the BFF; otherwise a client can choose
its own "IP". The account lockout is not affected by this.

## CSRF, Origin and CORS

- `SameSite=Lax` keeps cross-site requests from carrying the cookie.
- For `POST`/`PUT`/`PATCH`/`DELETE`, a present `Origin` header must match
  `BFF_CORS_ORIGIN` (`src/auth/origin.ts`). This also covers sibling subdomains,
  which count as "same site". The gate applies the check with the **original**
  method of the core request.
- Requests without an `Origin` header pass (browsers always send one on writing
  requests; this keeps `curl` and internal calls possible).
- CORS allows credentials only for the configured origins. `BFF_CORS_ORIGIN`
  defaults to `*`, which mirrors any origin and disables the Origin check:
  **development only**.

## Input validation

- JSON bodies are validated with zod schemas; violations return 422.
- Requests to `/api/v2/*` larger than `BFF_MAX_IMAGE_BYTES` + 1 MiB are rejected
  with 413 (by `Content-Length`). `fileEncode` bodies are limited to 32 KiB.
- **Library uploads** (`src/lib/multipart-guard.ts`): the BFF reads the file name
  from the first multipart header before forwarding a single byte, allows exactly
  one file per request, a header of at most 16 KiB and a name of at most 200
  bytes. A user cannot overwrite an existing file they did not upload (409).
  Pass-through uploads are limited by `BFF_MAX_UPLOAD_BYTES` (default 2 GiB) and
  `BFF_UPLOAD_TIMEOUT_MS` (default 30 min).
- **Library paths** (`src/lib/library-path.ts`) are normalized; `.`, `..`,
  backslashes, NUL and control characters are rejected instead of repaired.
- **Images** (`src/lib/image-upload.ts`): `basename()` plus a character allowlist
  against path traversal, names up to 128 characters, extensions `.png`, `.jpg`,
  `.jpeg`, `.gif`, `.webp` only (no SVG), magic-byte check against the extension,
  at most `BFF_MAX_IMAGE_BYTES` (default 5 MiB). Catalog images must also be
  16 to `BFF_MAX_IMAGE_PIXELS` (default 4096) pixels per side.
- Files are written atomically (temp file + rename) and are never half visible
  to the core.

## What is not protected (known limitations)

- **Without the proxy the core is wide open.** The gate exists only in Caddy's
  `forward_auth`. Publishing the core's HTTP port (or its HTTPS web port), or
  running it on a network that untrusted clients reach, bypasses everything here.
- **Box traffic is outside the gate.** Port 443 relies on the core's own
  client-certificate handling; the BFF neither sees nor filters it.
- **The internal network is trusted.** The BFF talks to the core over plain,
  unauthenticated HTTP. Any container on that network has full core access.
- **The BFF port must not be published.** If clients reach it directly they can
  forge `X-Forwarded-For` and call `/api/v2/auth/forward` as an oracle.
- **Write mounts are broader than ownership.** The BFF mounts the whole core
  `config/` directory read-write, but only writes `tonies.custom.json` (plus its
  own database and `custom_img/`). This is enforced in code, not by the mount.
- **MQTT is not covered.** If the core is configured to use an MQTT broker, that
  traffic and the broker credentials are outside the gate; secure the broker
  separately.
- **Logged-in users see more than their own data.** By design, all users can
  read the whole library, stream any content, read core statistics and the
  `/api/sse` event stream. `/api/settings/get/*` is readable by every user for
  every overlay, so any secret stored in the core configuration is readable by
  all accounts. Only give accounts to people you trust with that.
- **`/health` is public** and returns version, schema version and the internal
  core URL.
- **The per-IP limit is in memory** and resets when the BFF restarts.
- **Origin check is skipped when the header is absent** (see above).
- **WebP check is shallow:** only the `RIFF` signature is checked, not the `WEBP`
  marker at byte 8.
- **Single instance.** Locks and the rate limiter are per process; the BFF is not
  meant to run with multiple replicas.
- **Fail closed:** if the BFF is down, `forward_auth` blocks the web UI's core
  access; the boxes keep working.

## Deployment checklist

- [ ] Only the box port (443) of the core is published; the core's HTTP port and
      the BFF port are reachable only from Caddy.
- [ ] Caddy answers `/robots.txt` and routes everything else to the core through
      `forward_auth` (start from [`Caddyfile.example`](../examples/Caddyfile.example)).
- [ ] `BFF_CORS_ORIGIN` is set to the exact public origin, for example
      `https://teddycloud.example.com:8443`; never `*` in production.
- [ ] `BFF_COOKIE_SECURE` is unset or `true`, and the site is served over HTTPS.
- [ ] With another proxy in front of Caddy: `trusted_proxies` configured and
      `X-Forwarded-For` set to `{client_ip}` for the BFF.
- [ ] The bootstrap admin password comes from a secret file, is not committed,
      and the bootstrap variables are removed after the first start.
- [ ] Regular users get accounts only if they may read core settings (see above);
      `library_write` only where needed.
- [ ] `data/bff/` is backed up (SQLite in WAL mode: use `VACUUM INTO` or stop the
      BFF, a plain file copy can be incomplete).
- [ ] An MQTT broker, if used, has its own authentication.

## Reporting issues

For ordinary bugs, open an issue in this repository's GitHub issue tracker.

For security vulnerabilities, please do **not** open a public issue. Contact the
maintainer privately first (for example through a GitHub security advisory on
this repository) and allow time for a fix before disclosure. Include the
affected version (`/api/info`), the request(s) involved and the expected versus
actual result.
