# Security model

This document describes what the BFF sidecar protects, how, and where its
protection ends. Design background: [ADR 0001](adr/0001-bff-sidecar.md) (sidecar,
data ownership), [ADR 0002](adr/0002-user-login-and-auto-assignment.md) (login,
gate, roles), [ADR 0003](adr/0003-users-delete-own-uploads.md) (own uploads).
Component overview: [ARCHITECTURE.md](ARCHITECTURE.md).

## Threat model in one paragraph

The TeddyCloud core has **no authentication** on its web API by default: anyone
who can reach its HTTP port can read and change everything, including settings,
certificates and the library. (Core develop has an optional web login, but
without roles or ownership; it stays off behind the BFF, see the checklist.) This fork therefore puts the core behind a gate.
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

The decision is a pure function over method, forwarded URI and user. Every API
route of the core's route table (`src/server.c`, core develop `abc91d5`) and
every core call of the develop web has an explicit rule with its method in
`CORE_API_RULES`; `test/core-gate.test.ts` checks that no core route is missing.
Unknown routes are denied, **including GET**, because the core exposes writing
triggers as GET (for example `/api/triggerWriteConfig`).

| Request | Anonymous | User | Admin |
|---|---|---|---|
| `GET`/`HEAD` `/` and `/web/*` (UI and login page) | allowed | allowed | allowed |
| Other static files (`/custom_img/*`, plugins, covers) | 401 | read only | all |
| Box API over HTTP (`/v1`, `/v2`, `/v3`, `/reverse*`) | 403 | 403 | 403 |
| Exceptions: `/v1/time`, `/reverse/v1/time`, `/reverseGeneric/*` (read) | 401 | allowed | allowed |
| `/robots.txt` | 403 (answered by Caddy) | 403 | 403 |
| Read allowlist (`GET` `/api/stats`, `/api/toniesJson`, `/api/toniesJsonSearch`, `/api/toniesCustomJson`, `/api/tonieboxes*Json`, `/api/fileIndex`, `/api/fileIndexV2` (any root, also `special=custom_img`), `/api/sse`, `/api/cacheStats`, `/api/plugins/get*`, `/content/*` audio, `/content/download/*`, `/cache/*`) | 401 | allowed | allowed |
| `GET /api/settings/get/<key>` | 401 | only the keys in `USER_SETTINGS` (version, UI flags, encoder, upload timeout, `cloud.enabled`, `core.allowNewBox`; `internal.ip` only with the user's own box as `overlay`); never credential-like keys | allowed |
| `GET /api/settings/getIndex` | 401 | 403 (it returns all non-secret values, with `nolevel`/`internal` also `mqtt.password` and key data) | allowed |
| `GET /api/auth/status`, `GET /api/auth/logout` (core web login) | 401 | allowed (status is harmless; with the core login off the core answers `enabled: false`) | allowed |
| `/content/json/get|set/<ruid>`, `/api/getTagInfo` | 401 | only own or shared Tonies, `overlay` only for own boxes | allowed |
| Library upload/encode/mkdir | 401 | only with `library_write` and `special=library`, no `overlay` | allowed |
| `POST /api/fileSetListened` | 401 | only `special=library`, no `overlay` | allowed |
| `/api/fileDelete`, `/api/dirDelete`, `/api/fileMove` (also `special=custom_img`) | 401 | 403 (users delete their own uploads via the BFF) | allowed |
| `/api/toniesCustomJson{Upsert,Delete,Rename}`, `/api/auth/{login,refresh-token,users/*,enabled}`, settings writes, triggers, certificates, firmware, `/content/json/<file>` | 401 | 403 | allowed |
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
  `.jpeg`, `.gif`, `.webp` only (no SVG), magic-byte check against the extension
  (WebP: `RIFF` at byte 0 **and** `WEBP` at byte 8), at most
  `BFF_MAX_IMAGE_BYTES` (default 5 MiB), and 16 to `BFF_MAX_IMAGE_PIXELS`
  (default 4096) pixels per side - for gallery and catalog images alike. Only
  after all checks does the image go to the core (`fileUpload?special=custom_img`),
  which itself checks nothing.
- **Custom models** are validated with zod (including the core's own rules:
  non-empty `series`, `audio_id`/`hash` pairs of equal length) before they are
  sent to the core's `toniesCustomJsonUpsert`. The core validates the whole file
  again; content it refuses comes back as 422 `rejected_by_core`.
- `tonies.custom.json` is written by the core atomically (temp file + rename,
  timestamped backups). Images are written by the core in place: while an image
  of the same name is being replaced, a reader may briefly get a partial file.

## Fixed (2026-11-30)

- **Users read core settings with secrets:** `/api/settings/get/*` is now admin
  only except for an explicit allowlist (`USER_SETTINGS` in
  `src/auth/core-policy.ts`), and `/api/settings/getIndex` is admin only.
- **`/health` showed the internal core URL:** it now reports only
  `core.reachable`.
- **Shallow WebP check:** the `WEBP` marker at byte 8 is checked as well.
- **Gallery uploads had no pixel limit:** they now get the same 16 to
  `BFF_MAX_IMAGE_PIXELS` check as catalog images.
- **New develop routes had no explicit rule** (`/api/auth/*`,
  `/api/fileSetListened`, `/api/toniesCustomJson*`): each has one now, see the
  table above.
- **Two writers for `tonies.custom.json` and `custom_img/`:** the core is the
  single writer; the BFF needs no write mount for them any more.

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
- **The BFF still reads the whole `config/` directory.** It mounts the core's
  `config/` read-only to read `tonies.custom.json`, so a compromised BFF can read
  `config.ini` (including `mqtt.password`) - but no longer write it.
- **The core's custom-model writes have no lock.** The BFF serializes its own
  read-modify-write; a parallel edit in the core's own UI (or a direct API call
  by an admin) can still be lost, last writer wins.
- **One invalid entry blocks all custom-model writes.** The core validates the
  whole file on every write, so a hand-made entry it refuses (e.g. without
  `series`) must be fixed before anything else can be saved (422 with the core's
  message naming the index).
- **MQTT is not covered.** If the core is configured to use an MQTT broker, that
  traffic and the broker credentials are outside the gate; secure the broker
  separately.
- **Logged-in users see more than their own data.** By design, all users can
  read the whole library, stream any content, list `custom_img`, read the
  whole catalog (also `toniesCustomJson`), core statistics and the `/api/sse`
  event stream, and mark library files as listened (shared state, not per user).
- **`/health` is public** and returns status, version and schema version.
- **The per-IP limit is in memory** and resets when the BFF restarts.
- **Origin check is skipped when the header is absent** (see above).
- **Image checks read headers only.** Type, magic bytes and dimensions come from
  the file header; the BFF does not decode the image.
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
- [ ] The core's own web login (`frontend.web_auth_enabled`) stays off: behind
      the gate the core sees requests without a core session and would answer 401.
- [ ] `library_write` only where needed.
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
