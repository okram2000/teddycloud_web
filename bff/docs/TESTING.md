# Testing

How the BFF sidecar and the web UI of this fork are tested, and what the tests
cover. Security background: [SECURITY.md](SECURITY.md). Component overview:
[ARCHITECTURE.md](ARCHITECTURE.md), feature list: [FEATURES.md](FEATURES.md).

## Overview

| Layer | Where | Runs by default | Needs |
|---|---|---|---|
| BFF unit and API tests | `bff/test/*.test.ts` | yes | Bun only (hermetic) |
| BFF type check | `bff/` | yes | Bun, TypeScript (dev dependency) |
| BFF live E2E | `bff/test/e2e-live.test.ts` | no (skipped) | running BFF + real core |
| Browser E2E (Playwright) | not shipped in this repository | – | full stack with Caddy |
| Frontend build | repo root | yes | Node.js |

## BFF unit and API tests

```bash
cd bff
bun install
bun test             # all tests; the live suite is skipped
bun run typecheck    # tsc --noEmit
```

The tests are hermetic: they use a fresh in-memory SQLite database with all
migrations applied (`test/helpers/db.ts`) and temporary directories for the
files the BFF owns, login
sessions come from `test/helpers/auth.ts`, and the TeddyCloud core is replaced by
a **fake core** (`test/helpers/fake-core.ts`).

The fake core is a small Bun HTTP server that answers exactly the core
endpoints the BFF uses: tag index, boxes, settings per overlay (including
`internal.last_ruid` / `internal.last_ruid_time`, with a `placeTonie()` helper
that simulates a Tonie placed on a box), the official catalog search,
`/content/json/get|set`, library files and the upload endpoints. Like the real
core (develop `abc91d5`) it is the single writer of `tonies.custom.json`
(`toniesCustomJsonUpsert/Delete`, with the core's whole-file validation and
normalization) and of `custom_img` (`fileUpload`/`fileDelete`/`fileIndexV2` with
`special=custom_img`); it writes into the directories the test points
`BFF_CONFIG_DIR` / `BFF_CUSTOM_IMG_DIR` at, standing in for the shared volume.
It records what the BFF sends (`customJsonRequests`) and can be broken on purpose
(`failCustomJsonWrites`, or stopped entirely), which makes the refused (422),
failed and "core unavailable" (502) paths testable without a real stack.

Current result: **1260 tests in 20 files, 1250 pass, 10 skipped** (the live
suite), 0 fail.

### Test files by area

| Area | File | Tests | Covers |
|---|---|---|---|
| Core gate | `core-gate.test.ts` | 828 | `forward_auth` decision for every core route × admin, owner, foreign user, user with `library_write`, anonymous; static files, box API over HTTP (also encoded and upper-case variants), `robots.txt`, read allowlist, settings allowlist (credentials and `getIndex` admin only, `internal.ip` only for an own box), core login routes (`auth/status` for users, the rest admin only), `toniesCustomJson*`, `fileSetListened`, `special=custom_img`, own RUIDs, `overlay` restriction, query parsing like the core, uploads, triggers/certificates, path traversal; every route of the core's `server.c` has an explicit rule, one case per rule in `CORE_API_RULES`; filtered `getTagIndex`/`getBoxes`; 502 without core |
| BFF permissions | `bff-rights.test.ts` | 135 | every `/api/v2` route × admin, owner, foreign user, anonymous; list filters, unassigned Tonies, path tricks in the RUID |
| Auth | `auth-api.test.ts` | 24 | cookie flags, identical answer for wrong password and unknown user, lockout after 5 failures (also for the correct password), reset after expiry, per-IP limit across names, disabled accounts, logout, forged cookie, password change ends other sessions, user management incl. last-admin protection, Origin check, CORS with credentials, bootstrap via env and file |
| Repositories | `users-repo.test.ts`, `owners-repo.test.ts`, `notes-repo.test.ts`, `categories-repo.test.ts` | 23, 11, 7, 13 | accounts and owners, sessions stored as SHA-256 only, expiry, box ownership, events; owners and shares; notes and categories CRUD, case-insensitive name collisions, cascades |
| Migrations | `migration-v3.test.ts` | 4 | additive migration without loss of owner assignments, idempotent |
| Auto-assignment | `auto-assign.test.ts` | 21 | assignment rule, poller against the fake core (process once, re-placing, upper case, empty `ffff…` RUID, one broken overlay does not block others, concurrent polls), box/notice routes |
| Box settings | `box-settings.test.ts` | 6 | own box yes, foreign box no, only allowed fields, values land in the box overlay |
| Catalog | `catalog.test.ts` | 19 | song/Tonie overrides through the core: create, update, exact reset, `series` fallback, image validation, permissions |
| Custom Tonies | `custom-tonies-schema.test.ts`, `custom-tonies-store.test.ts` | 15, 27 | schema accepts what the core's parser and write validation accept (`series` required, `audio_id`/`hash` pairs); missing/broken file, CRUD through `toniesCustomJsonUpsert/Delete` (exactly what is sent, no reload trigger, no own backups), case-insensitive duplicates, core refusals (invalid hand-made entry, duplicate pair) and failures leave the file unchanged, unknown fields kept, 1 MiB limit, concurrent creates without lost updates |
| Images | `image-upload.test.ts` | 21 | path traversal, extension allowlist, magic bytes (HTML disguised as `.png`, WAV/AVI disguised as `.webp` are rejected), size and pixel limits (also for the gallery), upload/list/delete through the core's file API, overwrite |
| Library | `library-files.test.ts`, `library-helpers.test.ts` | 12, 10 | deleting own uploads (own yes, foreign and pre-existing no, admin all, assigned files only after confirmation), no overwriting of other users' files; query parsing like the core, path normalization, multipart file name before forwarding |
| Files and locking | `atomic-write.test.ts`, `locks.test.ts` | 10, 5 | the atomic-write helper (no longer used for core files): only old or new file visible, no temp leftovers, backup/rollback; per-key serialization, release on error, ordering |
| HTTP API | `api.test.ts` | 59 | status codes and error shape of the routes, validation (422 for missing `series`, 422 `rejected_by_core`), coupling to the core, `/health` without the core URL, `/api/info` ownership |
| Live | `e2e-live.test.ts` | 10 | see below (skipped by default) |

## Live E2E against a running stack

`test/e2e-live.test.ts` runs against a real BFF and a real TeddyCloud core. It
is skipped unless `BFF_E2E_URL` is set.

| Variable | Default | Meaning |
|---|---|---|
| `BFF_E2E_URL` | – (suite skipped) | Base URL of the BFF, e.g. `http://localhost:3001` |
| `CORE_E2E_URL` | `http://localhost` | Base URL of the core's HTTP port |
| `E2E_USER` | `e2e-admin` | Admin account the suite logs in with |
| `E2E_PASSWORD` | empty | Its password |
| `E2E_RUID` | `e0040350c0ffee01` | A synthetic test tag that must exist under `data/content/default/` |

```bash
BFF_E2E_URL=http://localhost:3001 CORE_E2E_URL=http://localhost \
E2E_USER=e2e-admin E2E_PASSWORD=... bun test test/e2e-live.test.ts
```

It checks health, that the core knows the test tag, full note and category
life cycles, a custom Tonie that becomes visible in the core's in-memory
catalog after the core's upsert, an image upload (through the core's file API) that the core then serves
byte-identical under `/custom_img/`, and concurrent creates (no lost entries,
exactly one 201 and one 409 for a duplicate). Everything it creates is prefixed
`E2E-`. Use a development stack with synthetic data only, never production.

## Browser E2E (not shipped in this repository)

The maintainers run a Playwright suite against a development stack behind Caddy
(same routing as the example `Caddyfile`). It is **not shipped in this
repository**. It covers:

- login: without a session only the login page is reachable, wrong password
  error, account menu, logout, renamed users;
- auto-assignment through the real poller, a foreign Tonie on someone's box
  (stays with its owner, notice shown), handing a Tonie over, admin reassignment;
- "my Tonies" filters, sharing a Tonie between users;
- a role smoke test (admin / user / user with a foreign Tonie) over login, own
  Tonies and boxes, audio playback, library upload and encoder, deleting own
  uploads, content assignment, model, image and name, box settings, own password;
- a security check from a user's browser session: changing another user's Tonie
  through the core or the BFF must fail;
- admin pages: user management, box owners, custom models, catalog overrides.

Development stacks usually have no real Toniebox. A small **core shim** sits
between BFF and core: it passes everything through to the real core and adds
one simulated box. For that box it answers
`/api/settings/get/internal.last_ruid` and `internal.last_ruid_time` itself and
appends the box to `/api/getBoxes`; a test "places" a Tonie by posting a RUID to
the shim, which sets a new timestamp. That is exactly the signal the BFF's
poller uses to detect a Tonie on a box.

## Frontend

There are no unit tests for the web UI. The check is the production build:

```bash
npm ci
npm run build      # tsc (type check) + vite build
```

The pre-existing Vite warning about a large main chunk is expected.

## Coverage summary

| Topic | Covered by |
|---|---|
| Gate decisions for all known core routes and roles | `core-gate.test.ts` (generated matrix) |
| Permissions on all BFF routes | `bff-rights.test.ts` (generated matrix) |
| "User A cannot change user B's Tonies" | `core-gate.test.ts`, `bff-rights.test.ts`, browser E2E |
| Login, lockout, rate limit, sessions, CSRF/Origin, CORS | `auth-api.test.ts`, `users-repo.test.ts` |
| Single writer: changes only through the core API, file unchanged when the core refuses or fails | `custom-tonies-store.test.ts`, `api.test.ts`, `catalog.test.ts`, live E2E |
| Concurrency (no lost updates, no invalid JSON) | `atomic-write.test.ts`, `custom-tonies-store.test.ts`, `locks.test.ts`, live E2E |
| Upload validation (images, multipart, library paths) | `image-upload.test.ts`, `api.test.ts`, `library-helpers.test.ts`, `library-files.test.ts` |
| Auto-assignment | `auto-assign.test.ts` (fake core), browser E2E (core shim) |

Robustness was also checked manually on a development stack: with the core
stopped, a write returns 502 and the file stays unchanged; killing the BFF
during 40 concurrent writes left valid JSON and no temp files; data in SQLite
and `tonies.custom.json` survives a stack restart.

### Not covered

- No real Toniebox: box detection is tested with the fake core and the core
  shim, not with real box traffic.
- No real audio (TAF) content in automated tests; audio, hashes and chapters
  are not exercised realistically.
- Translations are only maintained for German and English; other languages fall
  back to English.
- The example Caddy and Compose files are not tested automatically.
- The fake core mirrors the develop core's validation by hand; the live E2E
  suite is the only check against the real `toniesCustomJsonUpsert` and
  `fileUpload?special=custom_img`.
