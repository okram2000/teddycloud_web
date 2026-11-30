# ADR 0001 — BFF sidecar instead of extending the C core

- **Status:** accepted (2026-08-04); amended 2026-11-30 (single writer = core, single origin)
- **Scope:** development environment. Production deployments are not affected by this decision.

## Context

The web frontend (this repository, `src/`) is meant to gain features that need
backend state (notes, categories, custom Tonie models, TAF metadata). The C core
cannot provide this today:

- Routing is a **static table** (teddycloud core `src/server.c:104-181`) with prefix
  matching; unknown URIs fall through to static file serving — no hooks, no proxy.
- `tonies.custom.json` has **no write path**; the core reads it once at startup
  (`toniesJson.c:34-62`) and at most creates it as `[]`. That is why the existing
  editor in the frontend only outputs a fragment for copy-paste
  (`src/components/tonies/ToniesCustomJsonEditor.tsx:197`).
- There is no storage at all for user-defined data (notes, tags, categories).

## Decision

An **additive BFF sidecar** in `bff/` (a separate top-level directory, **not** inside
the C core's `src/`, so the upstream delta of the C fork stays at zero), built with
**Bun + Hono + Zod**, running as its own container in the same Compose stack, with
its own origin/port.

The sidecar is an *adapter*, not a second source of truth: it exclusively owns a
few files and delegates everything else to the core API.

## Alternatives

| Option | Why not |
|---|---|
| **Extend the C core** | Cyclone environment, handler table plus hand-written cJSON; every line is merge debt against upstream. No payoff for form-style CRUD. |
| **Frontend only (localStorage)** | Notes/categories would be per browser, not per household. Custom Tonies would remain copy-paste. |
| **Node + Fastify** | Equivalent and with a broader ecosystem, but more setup (build step, `tsx`/`tsc`). Remains the fallback if Bun causes problems in operation. |
| **Deno + Oak** | No advantage over Bun, smaller ecosystem for SQLite. |

## Guardrails (binding)

1. **Ownership boundaries.** The sidecar writes only:
   `data/config/tonies.custom.json`,
   `data/www/custom_img/**`, `data/bff/**` (its own SQLite + backups).
   Everything else goes **only through the core API**, never through the bind mount.
   (The original list also named `data/config/tonieboxes.custom.json`; it was reserved,
   never written, and is dropped.)

   > **Amendment 2026-11-30:** core develop (`abc91d5`) can write custom models
   > (`POST /api/toniesCustomJsonUpsert|Delete|Rename`: validation, atomic write,
   > timestamped backups, catalog reload) and images (`special=custom_img` for
   > `fileUpload`/`fileDelete`/`fileIndexV2`). The core is now the **single writer** of
   > `tonies.custom.json` and `custom_img/**`; the sidecar sends its changes through
   > these endpoints and writes only `data/bff/**` itself. It reads `tonies.custom.json`
   > through a read-only mount and needs no `custom_img` mount. The BFF keeps its
   > admin checks, its Zod validation, all image checks (the core checks none) and the
   > "image in use" guard.
2. **Never write `config.ini` directly** — use `POST /api/settings/set/<key>` plus
   `GET /api/triggerWriteConfig`. Reason: the core rewrites the file non-atomically
   from RAM using `TRUNC` (`settings.c:782`) and drops unknown keys in the process
   (`settings.c:969-1010`).
3. **Atomic writes everywhere** *(since 2026-11-30 done by the core for
   `tonies.custom.json`; the BFF writes only its own database)*: `write(tmp)` → `fsync(file)` → `rename()` →
   `fsync(dir)`, with tmp always in the target directory. Never truncate in place.
4. **The reload trigger is part of write success** *(superseded 2026-11-30: the core
   reloads its catalog itself after `toniesCustomJsonUpsert/Delete`; success of that
   call is success of the change, the BFF no longer calls `/api/toniesJsonReload`)*. Every write to
   `*.custom.json` is followed by `GET /api/toniesJsonReload`. If the trigger fails,
   the write counts as failed: roll back to the backup, respond with 502.
5. **One lock per file, in-process.** All writes are serialized through a
   path-mutex map. Consequence: **no horizontal scaling** of the sidecar.
   (Since 2026-11-30 the lock serializes the BFF's own read-modify-write in front of the
   core API. The core has no lock of its own: a parallel edit in upstream's custom
   model editor can still be lost, last writer wins.)
6. **`content/*.json` only via `POST /content/json/set/`.** The box writes the
   same files (`handler.c:950,1177`), and the core has no protection there
   against other processes.
7. **Separate origin, no `/api/v2` on the core port.** The core serves unknown
   paths as static files; a shared origin would require a reverse proxy, which
   the stack does not have. The frontend gets
   `VITE_APP_TEDDYCLOUD_BFF_URL` as a second base URL.

   > **Note 2026-11-30:** the deployment now uses a **single origin through Caddy**
   > (`examples/Caddyfile.example`): `/api/v2/*`, `/health`, `/api/info` and the
   > filtered core routes go to the BFF, `/web*` is the static bundle, everything else
   > reaches the core after `forward_auth` (ADR 0002). `VITE_APP_TEDDYCLOUD_BFF_URL` is
   > then the same public origin as the core URL; the two-origin setup remains possible
   > for development.
8. **Permissions:** all directories under `data/` are owned by the unprivileged
   host user (e.g. 1000:1000); only the *files* in `data/config` are owned by `root`
   (the core runs as root). Since `rename()` only needs write permission on the
   **directory**, the sidecar runs unprivileged as `${UID}:${GID}` — like the `web`
   service. No web service running as root.

## Consequences

- **Positive:** the C fork stays at zero delta; features are built in TypeScript next
  to the frontend; SQLite gives notes/categories a schema the core would never have had.
- **Negative:** a second origin ⇒ CORS configuration in the sidecar; two processes
  instead of one; the sidecar must know the core (reload trigger) ⇒ startup order and
  an error path for when the core is down.
- **Open for later:** nginx/Caddy as a fifth service if a single origin is desired
  (`/api/v2/*` → BFF, rest → core). Until then, two origins by design.
