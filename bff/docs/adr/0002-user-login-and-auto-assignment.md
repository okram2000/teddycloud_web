# ADR 0002 — Users with login, Tonie/box ownership and automatic assignment

- **Status:** proposed (2026-10-26), pending approval by the maintainer
- **Context:** [ADR 0001](0001-bff-sidecar.md)
- **Scope:** BFF (`bff/`), web frontend, Caddy reverse proxy in front of the deployment.
  The C core remains unchanged (zero upstream delta).

## Context

Until now, the UI in a typical deployment was protected only by a shared Caddy
basic auth. The owner assignment from schema v2 (`owners`, `tonie_owners`) is
"multi-user light": free-form names without accounts. What is required now is real
accounts with roles, ownership of Tonies **and** boxes, and automatic assignment of
new Tonies to the owner of the box they are first placed on.

## Decision 1 — Users live in the BFF, as an extension of owners

- New table `users` (migration v3) with `owner_id UNIQUE → owners(id)`.
  **A user *is* an owner with a login.** Tonie assignment stays in
  `tonie_owners`; nothing is rewritten, the migration is purely additive.
  Owners without an account ("Grandma") remain possible; only the admin sees their Tonies.
- When a user is deleted, their owner record with all Tonies and boxes is kept
  (no data loss); an owner with an account cannot be deleted while the account
  exists (409).
- Roles: `admin` (everything) and `user` (own Tonies/boxes). Additional permission
  `library_write` (see below).
- Passwords: **argon2id** via `Bun.password` (built in, no dependency),
  minimum length 10. For an unknown username a hash is still verified so that the
  response time reveals nothing.
- Sessions: 32 random bytes as cookie `teddy_session`, **HttpOnly, Secure,
  SameSite=Lax, Path=/**; the DB stores only the SHA-256 of the token. Lifetime 30
  days, sliding renewal on use. Logout, deactivation, deletion and password change
  end the sessions (on changing one's own password, all except the current one).
- Failed attempts: 5 wrong passwords lock the account for 15 min (the admin can
  unlock it); additionally 30 failed attempts per client IP within 15 min → 429.
- CSRF: SameSite=Lax plus an Origin check on all state-changing methods (BFF and
  `forward_auth`), because Lax does not block sibling subdomains of the same parent
  domain (e.g. `*.example.com`).
- Bootstrap: no default password. The first admin is created via
  `bun src/cli.ts create-admin <name>` (password via stdin or
  `BFF_ADMIN_PASSWORD`) or at startup via `BFF_BOOTSTRAP_ADMIN_USER` +
  `BFF_BOOTSTRAP_ADMIN_PASSWORD[_FILE]` — only as long as no admin exists yet.

### Music and library

The library and content remain **readable** for every logged-in user and assignable
to any of their own Tonies (`POST /content/json/set/<own RUID>`).
**Delete, move, delete folder: admin only** — the library is shared, and a deletion
affects everyone else's Tonies. **Upload/encode/create folder:** admin or users with
the `library_write` permission. Rationale: uploading is additive and does no harm to
other people's Tonies, but costs disk space — the admin grants the permission
deliberately (e.g. to parents, not to children).

### Other BFF permissions

| Area | Admin | User |
|---|---|---|
| Manage users | yes | own password only |
| Owners (`owners`) | all | sees only themselves |
| Set/reassign Tonie owner | yes | no (new Tonies arrive via the box) |
| Assign notes, categories | all Tonies | own Tonies only |
| Create categories | yes | yes; rename/delete admin only (globally shared) |
| `tonies.custom.json`, `custom_img` | write | read only (global catalog) |
| Boxes | all, set owner | own only, read |
| Assignment notices | all | those concerning own Tonies or boxes |

## Decision 2 — Core API via Caddy `forward_auth` against the BFF

```
Browser ──> Caddy ──┬─ /api/v2/*, /health, /api/getTagIndex, /api/getBoxes ──> BFF
                    └─ everything else ── forward_auth bff:/api/v2/auth/forward ──> Core:80
```

- The BFF decides for **every** core request based on method, path, query and
  session (`bff/src/auth/core-policy.ts`, a pure function, fully tested):
  - static files (`/web/…`, `/custom_img/…`, `/plugins/…`, `/favicon.ico` …)
    via GET without login, so the login page can load;
  - box API `/v1/`, `/v2/`, `/v3/`, `/reverse*` over HTTP: **always 403** — the
    core also answers them on port 80, without a client certificate;
  - admin: everything else;
  - user: a **whitelist** of read-only endpoints (catalogs, library index,
    reading settings, SSE, audio), `content/json/{get,set}` only for own RUIDs
    and without `overlay`, uploads only with `library_write` and `special=library`.
    Everything not on the list (including all `GET /api/trigger*`,
    `toniesJsonUpdate`, writing settings, certificates, ESP32) is 403.
- `/api/getTagIndex` and `/api/getBoxes` are answered by the BFF itself (same
  response shape, fetched from the core and **filtered by ownership**). A user
  therefore cannot see other people's Tonies even via the raw API.
- **Basic auth is dropped.** It would be a second, shared login in front of the
  personal one, and every core route is now secured individually. Anyone who wants
  an outer layer can keep it as an access list on an upstream reverse proxy; the
  BFF does not need it.
- Box traffic (mTLS on 443) does not go through Caddy and is unaffected.
- **Dev stack:** without the proxy, the core remains directly reachable (port 80);
  for security testing there is the Compose service `proxy` with the same Caddy logic.

Alternatives: core write routes for admins only (too coarse — users must be able
to assign content); proxy all core calls through the BFF (duplicate implementation
of upload/streaming, SSE slots, extra effort with no gain).

## Decision 3 — Event source "Tonie on box": polling `last_ruid`

Investigated in the core source:

| Source | Box ID? | Stock box? | Assessment |
|---|---|---|---|
| SSE `/api/sse`, event `TagValid` (`toniebox_state.c:36`) | **no**, only the UID | only with RTNL | unusable: which box remains unknown; also limited slots |
| MQTT `TagValid` (`mqtt_sendBoxEvent`) | yes | only with RTNL | MQTT is often disabled; requires an additional broker |
| Logs | indirectly | yes | fragile, format not stable |
| **Box overlay `internal.last_ruid` + `last_ruid_time`** | **yes** | **yes** | set in `setLastRuid` (`handler.c:1062`) by RTNL **and** by the cloud requests claim/content (`handler_cloud.c:377,475`) |

Every `BFF_BOX_POLL_MS` (default 5 s) the BFF queries `GET /api/getBoxes` and, per
box, `GET /api/settings/get/internal.last_ruid?overlay=<ID>` and
`…/internal.last_ruid_time`, and compares them with the last seen state
(`box_state` in SQLite). A changed timestamp is an event.

Rationale: the only source with a box reference that works **for all box types**
without an additional service; the state lives in the core, so a BFF restart misses
at most intermediate states, never the latest one; read-only calls, no intervention
in the core. Cost: up to 5 s delay, and if someone places two Tonies within one
interval, only the last one triggers anything — uncritical for "a new Tonie gets
assigned", as it will be detected the next time it is placed.

**Rules:** Tonie without owner + box with owner → the Tonie gets the box owner
(`auto_assigned`). Tonie already belongs to someone else → **do not reassign**,
only an event `foreign_tonie` ("Tonie of X was on box of Y"); repeated occurrences
increment a counter instead of creating new rows. Admin reassignment creates
`reassigned`. Box without owner → nothing.

## Consequences

- Existing deployments need a bootstrap admin and a new Caddyfile; basic auth is
  dropped.
- The BFF is now security-relevant: if it fails, `forward_auth` returns errors and
  the core is locked behind Caddy (fail closed). Box traffic continues.
- Without Caddy (dev stack, port 80) the core remains open — there is no real data
  there.
