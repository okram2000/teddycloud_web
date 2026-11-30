# Architecture

This document describes how the BFF sidecar, the reverse proxy, the web UI of this fork
and the unmodified TeddyCloud core work together. It reflects BFF version `0.2.0` with
database schema **v7**.

Related documents:

- [README](../README.md): configuration, CLI, deployment overview
- [FEATURES.md](FEATURES.md): what users and admins can do
- [SECURITY.md](SECURITY.md): threat model, sessions, CSRF, rate limits
- [TESTING.md](TESTING.md): unit, API and end-to-end tests
- ADRs: [0001 BFF sidecar](adr/0001-bff-sidecar.md),
  [0002 user login and auto-assignment](adr/0002-user-login-and-auto-assignment.md),
  [0003 users delete their own uploads](adr/0003-users-delete-own-uploads.md)
- Examples: [docker-compose.example.yml](../examples/docker-compose.example.yml),
  [Caddyfile.example](../examples/Caddyfile.example)

## 1. Components

| Component | Technology | Origin | Responsibility |
|---|---|---|---|
| Browser | – | – | Runs the web UI; talks only to the reverse proxy |
| Reverse proxy | Caddy 2 | [`Caddyfile.example`](../examples/Caddyfile.example) | The single origin for the browser (e.g. `https://teddycloud.example.com`); routes to the BFF, the static bundle or (after `forward_auth`) the core; answers `/robots.txt` itself |
| Web bundle | React, Vite, antd | this repository (`src/`) | Upstream UI plus BFF features; a static build (`dist/`) served under `/web` |
| BFF | Bun, Hono, Zod, `bun:sqlite` | [`bff/`](..) | Login and sessions, roles, Tonie and box ownership, the permission check for every core request, notes, categories, names, catalog overrides, custom models and images, box settings for owners, library upload ownership, auto-assignment |
| TeddyCloud core | C | upstream image, **not patched** | Toniebox protocol (mTLS), content, library, encoder, catalogs, `config.ini` |
| Toniebox | – | – | Connects to the core directly on port 443 with client certificates, never through Caddy or the BFF |

The core stays unmodified on purpose: anything it cannot do lives in the BFF, anything it
can do is used through its REST API ([ADR 0001](adr/0001-bff-sidecar.md)).

```mermaid
flowchart LR
    B[Browser] -->|HTTPS| C{Caddy}
    C -->|"/robots.txt"| R[Answered by Caddy]
    C -->|"/web/*"| W[Static web bundle]
    C -->|"BFF routes"| BFF[BFF sidecar]
    C -->|"everything else"| FA["forward_auth: /api/v2/auth/forward"]
    FA -->|"2xx"| CORE[TeddyCloud core :80]
    FA -.->|"401 / 403"| B
    BFF -->|"HTTP, internal network"| CORE
    BFF --- DB[("SQLite bff.db")]
    CORE -->|"single writer"| FILES["tonies.custom.json, custom_img"]
    BFF -.->|"reads (read-only mount)"| FILES
    BOX[Toniebox] -->|"mTLS :443, direct"| CORE
```

**Fail closed:** if the BFF is down, `forward_auth` fails and Caddy does not reach the core.
Tonieboxes are unaffected because they never pass through Caddy.

## 2. Request flow

### Caddy routing

| Path | Target |
|---|---|
| `/robots.txt` | Caddy answers itself. A request for it would lock the core until restart. |
| `/api/v2/*`, `/health`, `/api/info` | BFF (its own API) |
| `/api/getTagIndex`, `/api/getBoxes` | BFF: same path and response shape as the core, filtered by ownership |
| `/api/fileUpload`, `/api/pcmUpload`, `/api/tafUpload`, `/api/fileEncode`, `/api/fileMove` | BFF: checks permissions and target, streams to the core, records the uploader ([ADR 0003](adr/0003-users-delete-own-uploads.md)) |
| `/web*` | Static bundle (`try_files` falls back to `/web/index.html`); `/` redirects to `/web/` |
| everything else | `forward_auth` to `GET /api/v2/auth/forward`, then `reverse_proxy` to the core |

For `forward_auth`, Caddy passes the original method and URI as `X-Forwarded-Method` and
`X-Forwarded-Uri` together with the original headers (session cookie, `Origin`). The BFF
answers 200 (with `X-Teddy-User` and `X-Teddy-Role` for logged-in users), 401 or 403
(`bff/src/routes/core-gate.ts`). The BFF itself reaches the core directly over the internal
network (`BFF_CORE_URL`), not through Caddy.

### Permission checks

Permissions are decided in two pure functions, both in the BFF:

1. `bff/src/auth/bff-policy.ts` for the BFF's own routes under `/api/v2`: session required
   (except login and the forward endpoint), an `ADMIN_ONLY` table, and ownership checks
   for Tonie-scoped paths (`/tonies/:uid/...`, `/catalog/tonies/:ruid`).
2. `bff/src/auth/core-policy.ts` for every core request behind `forward_auth`. Admins may
   do everything; users get an allowlist. Every API route of the core (develop `abc91d5`)
   has an explicit rule with method in `CORE_API_RULES`; anything not listed is 403,
   **including GETs**, because the core exposes writing triggers as GET
   (e.g. `/api/triggerWriteConfig`).

Summary of `core-policy.ts`:

| Category | Anonymous | User | Admin |
|---|---|---|---|
| UI shell: `/`, `/web/*` (GET/HEAD) | allowed | allowed | allowed |
| Other static files (`/custom_img/*`, plugins, covers) | 401 | read only | allowed |
| Status probes `/v1/time`, `/reverse/v1/time`, `/reverseGeneric/<target>` (GET) | 401 | allowed | allowed |
| Box API (`/v1`–`/v3`, `/reverse*`) over HTTP | 403 | 403 | 403 (only via mTLS on 443) |
| `/robots.txt` | 403 | 403 | 403 (Caddy answers it) |
| Read-only API: stats, catalogs and catalog search, file index (also `special=custom_img`), SSE, plugins list, cache stats | 401 | allowed | allowed |
| Settings read `GET /api/settings/get/<key>` | 401 | only the `USER_SETTINGS` allowlist (version, UI flags, encoder, upload timeout; `internal.ip` only for an own box); never credential-like keys | allowed |
| `GET /api/settings/getIndex` | 401 | 403 (contains `mqtt.password` and key data) | allowed |
| Core login status: `GET /api/auth/status`, `GET /api/auth/logout` | 401 | allowed (the core login stays off; the core then answers `enabled: false`) | allowed |
| Listened mark `POST /api/fileSetListened` | 401 | only `special=library`, no `overlay` | allowed |
| Audio and downloads: `/content/*` (except JSON), `/content/download/*`, `/cache/*` | 401 | read only | allowed |
| Tag data: `/api/getTagInfo`, `/content/json/get/<ruid>`, `POST /content/json/set/<ruid>` | 401 | own and shared Tonies only; `overlay` only for own boxes | allowed |
| Library uploads and encoder (`fileUpload`, `pcmUpload`, `tafUpload`, `dirCreate`, `fileEncode`) | 401 | with `library_write`, only `special=library`, no `overlay` | allowed |
| Library delete and move (`fileDelete`, `dirDelete`, `fileMove`) | 401 | 403 (users delete via the BFF, see section 6) | allowed |
| Everything else (settings writes, triggers, `toniesCustomJson*`, `auth/users/*`, `auth/enabled`, login, certificates, firmware, ...) | 401 | 403 | allowed |

Two details matter for correctness:

- Paths are decoded and normalized before the decision; `..`, `\`, NUL and a leading `//`
  are rejected, inner double slashes are collapsed the way the core does it.
- `special`, `overlay` and `ruid` are read the way the core reads them (substring search,
  buffer limits, `bff/src/lib/core-query.ts`), so the check cannot be bypassed with
  look-alike keys such as `?zspecial=` or the upstream form `?ruid=X?overlay=Y`.

### Ownership-filtered core views

| Endpoint | Behaviour for users | Implemented in |
|---|---|---|
| `GET /api/getTagIndex` | Fetched from the core, then only own and shared Tonies are kept | `routes/core-gate.ts` |
| `GET /api/getBoxes` | Only boxes owned by the user | `routes/core-gate.ts` |
| `GET /api/getTagInfo` | Not filtered but gated: allowed only for an own or shared RUID, and an `overlay` only for an own box | `auth/core-policy.ts` |

Admins get the unfiltered core responses. Unassigned Tonies are visible only to admins.

### Login and a gated core request

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as Caddy
    participant F as BFF
    participant T as TeddyCloud core
    B->>C: POST /api/v2/auth/login
    C->>F: proxied (BFF route)
    F->>F: rate limit, verify argon2id hash
    F->>F: store SHA-256 of new session token
    F-->>B: 200, Set-Cookie teddy_session (HttpOnly, SameSite=Lax)
    B->>C: GET /api/getTagInfo?ruid=... (cookie)
    C->>F: GET /api/v2/auth/forward with X-Forwarded-Method and X-Forwarded-Uri
    F->>F: load session, coreDecision()
    alt allowed
        F-->>C: 200 plus X-Teddy-User and X-Teddy-Role
        C->>T: reverse_proxy original request
        T-->>B: core response
    else denied
        F-->>C: 401 or 403
        C-->>B: 401 or 403
    end
```

Session, cookie and rate-limit details are in [SECURITY.md](SECURITY.md).

## 3. Data ownership

Who writes which file or table. Paths are the container paths from the
[compose example](../examples/docker-compose.example.yml).

| Data | Location | Writer |
|---|---|---|
| BFF database | `BFF_DATA_DIR/bff.db` (+ `-wal`, `-shm`) | BFF only |
| Custom models and managed `bff-song-*` / `bff-tonie-*` entries | `config/tonies.custom.json` | **core only** (single writer since 2026-11-30): the BFF sends changes to `POST /api/toniesCustomJsonUpsert` / `toniesCustomJsonDelete` and reads the file through a read-only mount (`BFF_CONFIG_DIR`) |
| Uploaded images | `www/custom_img/` | **core only**: the BFF checks an image and uploads it with `POST /api/fileUpload?special=custom_img`; listing and deleting use `fileIndexV2` / `fileDelete` with `special=custom_img`. The BFF needs no mount of it |
| `config.ini`, box overlays | `config/` | core only; the BFF changes box settings via `POST /api/settings/set/<key>?overlay=<box>` plus `GET /api/triggerWriteConfig` |
| Official catalog | `config/tonies.json` | core only |
| Per-tag JSON (source, `tonie_model`, ...) | `content/` | core and box; the BFF only via `POST /content/json/set/<ruid>` |
| Library | `library/` | core; uploads, encodes and moves pass through the BFF, which records owners in its database |
| Certificates, cache, firmware | `certs/`, `cache/`, `firmware/` | core only |

Rules from [ADR 0001](adr/0001-bff-sidecar.md) as amended on 2026-11-30 (core develop
`abc91d5` can write custom models and images itself):

- **Single writer = core** (`lib/custom-tonies-store.ts`): every change is
  `lock -> read the file -> compute the change -> upsert/delete through the core`. Only
  changed or new entries are sent (the core replaces an entry as a whole, so the BFF sends
  the merged entry including unknown fields); removed models go to the delete endpoint.
  The core validates the **whole** file, writes it atomically (`.tmp` + rename), keeps
  timestamped backups (`tonie_json.custom_backup_keep`) and reloads its catalog itself -
  success of the core call is success of the change. The BFF no longer calls
  `/api/toniesJsonReload`, writes no backups of its own and needs no rollback.
- **Errors:** content the core refuses (HTTP 400, e.g. an entry without `series`, duplicate
  `audio_id`+`hash` pairs, a model that differs only in case) is answered with 422
  `rejected_by_core` and the core's message; an unreachable or failing core with 502.
  Bodies larger than the core accepts (1 MiB) are refused before sending.
- **Reading** stays a read of the file, not `GET /api/toniesCustomJson`: the core answers
  `[]` for a broken file, which would hide the problem and switch off the "image in use"
  guard. A `tonies.custom.json` that is not a JSON array of objects is reported as corrupt
  (500 `corrupt_state`); the core refuses to write over it as well.
- **Locks** (`lib/locks.ts`): one in-process promise chain per file path serializes the
  BFF's own read-modify-write cycles. The core has no lock around its read-modify-write,
  so a parallel edit in upstream's custom model editor can be lost (last writer wins).
  Consequence: the BFF runs as a single instance.
- **Images** need no reload; the core serves static files fresh on every request. The core
  writes images in place, not atomically; catalog images always get a new name, so only
  replacing a gallery image of the same name can be seen half-written for a moment.
- `lib/atomic-write.ts` is no longer used for these files; it stays for tests and future use.

## 4. BFF database

SQLite in WAL mode with foreign keys on and a 5 s busy timeout (`db/database.ts`). The
current schema version is **7** (`PRAGMA user_version`), reported by `GET /health` as
`schemaVersion`.

| Table | Since | Purpose |
|---|---|---|
| `notes` | v1 | Free-text notes per Tonie |
| `categories` | v1 | Global categories (name unique, case-insensitive) |
| `tonie_categories` | v1 | Tonie ↔ category assignment |
| `owners` | v2 | People who own Tonies and boxes, with or without a login |
| `tonie_owners` | v2, v6 | Tonie ↔ owner; exactly one `primary` per Tonie, any number of `shared` (index changed in v6) |
| `users` | v3 | Login accounts (argon2id hash, role, `library_write`, lockout), each linked to one owner |
| `sessions` | v3 | Sessions, stored as SHA-256 of the token only |
| `box_owners` | v3 | Box (core overlay ID) → owner |
| `box_state` | v3 | Last seen `last_ruid` / `last_ruid_time` per box, so a restart does not replay events |
| `ownership_events` | v3 | Notices: `auto_assigned`, `foreign_tonie`, `reassigned` |
| `catalog_overrides` | v4 | State before the first song or Tonie override, used by "reset" |
| `tonie_names` | v5 | Custom display name per tag |
| `library_files` | v7 | Owner and uploader of library files uploaded by users |
| `audit_log` | v7 | Log of uploads, deletes, moves and owner changes in the library |

**Migrations** (`db/migrations.ts`) run automatically when the BFF starts. Each step
moves `user_version` from n-1 to n and runs together with the version bump in one
transaction, so an aborted start never leaves a half-migrated database. Migrations are
forward-only and never edited after release; corrections are added as new steps.

**Upgrading:**

1. Stop the BFF and back up `BFF_DATA_DIR` and `tonies.custom.json`. Because of WAL, use
   `sqlite3 bff.db "VACUUM INTO 'bff-backup.db'"` (or copy the database while the BFF is
   stopped) rather than copying a live `bff.db` alone.
2. Start the new version; the log shows each applied migration.
3. Check `GET /health` for the expected `schemaVersion`.

There are no down migrations. All steps so far are additive or relax a constraint, so an
older BFF can usually start on a newer database, but the supported rollback is restoring
the backup taken in step 1.

## 5. Roles and ownership model

- **Roles:** `admin` (everything) and `user`. The extra flag `library_write` allows a user
  to upload, encode and create folders in the library. The last active admin cannot be
  demoted or disabled. The first admin comes from `BFF_BOOTSTRAP_ADMIN_*` or the CLI.
- **Owners vs. users:** an owner is a person Tonies and boxes belong to; a user is an owner
  with a login (`users.owner_id`, unique). Owners without an account are allowed; only the
  admin sees their Tonies. When an admin creates a user without an explicit owner, the BFF
  reuses an existing owner with the same name and no account, otherwise it creates one.
  Deleting a user keeps the owner and its Tonies and boxes.
- **Box owners:** an admin assigns a box to an owner (`PUT /api/v2/boxes/:id/owner`). The
  owner sees the box and may change volume limits, slap, slap direction and LED
  (`/api/v2/boxes/:id/settings`); everything else stays on the core's admin settings page.
- **Shared Tonies:** a Tonie has one primary owner and any number of co-owners
  (`PUT /api/v2/tonies/:uid/shares`). A co-owner may do on the Tonie what the primary owner
  may do. Only an admin assigns, reassigns or shares.

### Auto-assignment

The core records `internal.last_ruid` and `internal.last_ruid_time` per box overlay whenever
a box reports a Tonie, also without custom firmware. The BFF polls these settings every
`BFF_BOX_POLL_MS` (default 5000 ms, `0` disables it; admins can trigger a pass with
`POST /api/v2/boxes/poll`). Polling passes never overlap, and a broken overlay does not
block the other boxes (`lib/box-watcher.ts`).

Rule (`lib/auto-assign.ts`, in one transaction):

| Situation | Result |
|---|---|
| Box has no owner | nothing |
| Tonie has no owner | Tonie gets the box owner, event `auto_assigned` |
| Box owner is already primary or co-owner | nothing |
| Tonie belongs to someone else | ownership unchanged, event `foreign_tonie` |

A `foreign_tonie` notice can be handed over (`POST /api/v2/ownership-events/:id/transfer`)
by the previous owner or an admin, never by the box owner alone; otherwise anyone could
claim a borrowed Tonie by placing it on their box. The handover is refused if the owner has
changed since the notice, and it records a `reassigned` event. Users see only events that
concern them and can acknowledge them.

```mermaid
sequenceDiagram
    participant X as Toniebox
    participant T as TeddyCloud core
    participant F as BFF box watcher
    participant D as SQLite
    X->>T: Tonie placed (RTNL or content request, mTLS)
    T->>T: set internal.last_ruid and last_ruid_time for the box overlay
    loop every BFF_BOX_POLL_MS
        F->>T: GET /api/getBoxes
        F->>T: GET settings internal.last_ruid and last_ruid_time per overlay
        F->>D: compare with box_state
        alt new placement
            F->>D: box owner and Tonie owners (transaction)
            alt Tonie has no owner
                F->>D: insert tonie_owners, event auto_assigned
            else Tonie belongs to someone else
                F->>D: event foreign_tonie, ownership unchanged
            end
            F->>D: save box_state
        end
    end
```

`box_state` is saved only after the rule ran; if the process dies in between, the event is
processed again, which is harmless because the rule is idempotent.

## 6. Library uploads and ownership

Details and rationale: [ADR 0003](adr/0003-users-delete-own-uploads.md).

- Caddy routes `fileUpload`, `pcmUpload`, `tafUpload`, `fileEncode` and `fileMove` to the
  BFF (`routes/library-uploads.ts`). Path and response stay those of the core, so the
  frontend needs no changes for this.
- The BFF applies the same `coreDecision()` as `forward_auth`, determines the target name
  before the core writes (query, form body, or the first multipart part header; the rest is
  streamed unbuffered), and returns 409 if a user would overwrite a file that is not theirs.
- Only after a 2xx from the core does it record the owner in `library_files` and write
  `audit_log`. Admin uploads, and all files that existed before v7, have no owner; only an
  admin deletes them or explicitly assigns an owner (`PUT /api/v2/library/file/owner`).
  `fileMove` is admin-only; the owner entry moves with the file.
- Users delete only through `DELETE /api/v2/library/file?path=...`. Ownership is checked in
  `bff-policy.ts` and again in the route; the raw `fileDelete`/`dirDelete`/`fileMove` stay
  blocked for users in `core-policy.ts`.
- If Tonies use the file as their source, the delete answers 409 `in_use` with the list of
  Tonies; the UI shows a warning. With `unassign=1` the BFF first clears those Tonies'
  sources, then deletes the file. If a Tonie the user neither owns nor co-owns plays the
  file, only an admin can delete it (409 `used_by_foreign`).

Pass-through uploads are limited by `BFF_MAX_UPLOAD_BYTES` (2 GiB) and
`BFF_UPLOAD_TIMEOUT_MS`; the BFF's own `/api/v2` routes accept at most
`BFF_MAX_IMAGE_BYTES` + 1 MiB.

## 7. Images and custom Tonie models

**Custom models** (`/api/v2/custom-tonies`, admin writes, everyone reads) are entries in
`tonies.custom.json`, validated with Zod and written through the store described in
section 3: the core writes them. `series` is required and `audio_id`/`hash` must have the
same length, as the core demands. `POST /api/v2/custom-tonies:batch` creates or upserts
many entries with a single core upsert (one write, one reload in the core), all or nothing;
the request to the core must stay under 1 MiB. Upstream's own custom model editor
(`/tonies/customeditor`) uses the same core endpoints; behind the BFF only admins may use it.

**Images** live in `custom_img/` and are referenced as `/custom_img/<file>` in an entry's
`pic` field (`lib/image-upload.ts`). The BFF runs every check below and only then uploads
the image through the core's file API (`fileUpload?special=custom_img`), which itself
accepts any file:

| Check | Gallery upload (`/api/v2/custom-images`) | Catalog image (`/api/v2/catalog/images`) |
|---|---|---|
| File name | sanitized, extension allowlist (`png`, `jpg`, `jpeg`, `gif`, `webp`), max 128 chars | generated unique name `<song-...or tonie-...>-<timestamp>-<id>.<ext>`, never overwrites |
| Content | magic bytes must match the extension (WebP: `RIFF` at 0 and `WEBP` at 8) | same |
| Size | `BFF_MAX_IMAGE_BYTES` (5 MiB) | `BFF_MAX_IMAGE_BYTES` (5 MiB) |
| Dimensions | 16 px up to `BFF_MAX_IMAGE_PIXELS` (4096) per edge | same |
| Who | admin | admin; a user only for `tonie-<ruid>` of an own Tonie |

The gallery (`GET /api/v2/custom-images`) lists every image with `usedBy`: models whose
`pic` points to it and `catalog_overrides` backups that need it for a reset. An image in use
cannot be deleted (409).

## 8. Catalog overrides

A TAF file carries no title, and the core looks up `tonies.custom.json` before the official
catalog. The BFF therefore never edits audio files or `tonies.json`; it writes its own
entries (`lib/catalog.ts`, `routes/catalog.ts`):

| Kind | Matched by | Managed model key | Who |
|---|---|---|---|
| Song metadata and cover | `audio_id` + SHA-1 hash of the TAF | `bff-song-<first 16 hash chars>` (or the existing matching entry) | admin |
| Tonie image and name | the tag's `tonie_model` | `bff-tonie-<ruid>` for a per-tag copy | admin model-wide; a user only per tag for own Tonies |

- Before the first change, the previous entry (and for Tonies the previous `tonie_model`)
  is saved in `catalog_overrides`. When a Tonie gets a per-tag model, the BFF sets the tag's
  `tonie_model` via `POST /content/json/set/<ruid>` and copies the display fields of the old
  model so the figure keeps its name.
- **Reset** (`DELETE /api/v2/catalog/songs/...` or `/catalog/tonies/:ruid`) restores exactly
  the saved state. Users can only reset their own per-tag copy. Replaced images stay on
  disk, so a reset never needs to restore a file.
- **Contribution YAML** (`POST /api/v2/catalog/contrib-yaml`, `lib/contrib-yaml.ts`) builds
  a `yaml/<article>.yaml` file in the format of the upstream tonies-json repository, with
  the `ids` entry (audio ID, hash, size, tracks) and catalog fields prefilled, ready to be
  proposed upstream by hand. Nothing is submitted automatically.

## 9. Frontend integration

| Piece | File | Role |
|---|---|---|
| BFF base URL | `src/bff/bffApi.ts` | `VITE_APP_TEDDYCLOUD_BFF_URL`, read at build time; requests use `credentials: "include"` and emit an unauthorized event on 401 |
| Feature detection | `src/bff/BffContext.tsx` | Calls `GET /api/info` once on start; `available` and `info.features` (`auth`, `owners`, `boxes`, `catalog`, `customTonies`, `libraryOwnership`, ...) decide which views appear |
| Login state | `src/bff/BffAuthContext.tsx`, `src/components/bff/auth/BffAuthGate.tsx` | If `features.auth` is set, the whole UI sits behind the BFF login page; `BffAuthGate` wraps upstream's `AuthProvider` and the core data provider so no core request is sent without a session |
| BFF views | `src/components/bff/`, `src/pages/settings/UsersPage.tsx`, `src/pages/tonies/ModelGalleryPage.tsx`, `src/pages/tonies/OwnershipEventsPage.tsx` | Users, owners, shares, notices, notes, categories, names, catalog editors, model gallery (custom models and images), library delete dialog |

**Upstream's core web login** (`src/provider/AuthProvider.tsx`) stays in place inside the
BFF gate. It starts after the BFF login. A user gets 403 for the core's `/api/auth/status`
from the gate, so the UI does not wait for a core login status while a BFF session is
active. When the core API client reports a login 401 (`teddycloud-auth-required`), the BFF
context checks its own session again: if it is gone, the BFF login page comes back,
otherwise upstream's handling applies.

**Graceful degradation:** if `VITE_APP_TEDDYCLOUD_BFF_URL` is empty (the default) or
`/api/info` does not answer, `available` is false, all BFF sections are hidden, there is no
login, and `isAdmin` is true, so the UI behaves like upstream teddycloud_web against a plain
core. With the example Caddy setup, the BFF URL and the core URL are the same public origin.
