# ADR 0003: Users delete their own library uploads

- **Status:** implemented in development (2026-11-01); rollout to production pending approval
- **Request:** users should be able to delete music they uploaded themselves, e.g. to
  correct mistakes.
- **Scope:** BFF (schema v7), Caddy reverse proxy (additional route), web frontend. The core
  remains unchanged.

## Context

So far ([ADR 0002](0002-user-login-and-auto-assignment.md)) only admins may delete files in
the library. Uploading, on the other hand, is allowed for all users with `library_write`.
Who uploaded a file was not stored anywhere. `forward_auth` cannot check deletions either:
the core expects the path in the body of `POST /api/fileDelete`, and `forward_auth` only sees
method, path and query.

## Decision 1: Owner per file in the BFF

- New table `library_files (path, owner_id, uploaded_by, via, created_at)`. The path is
  relative to the library and normalized (`/folder/file.taf`).
- An entry is created only when a **user** successfully uploads or encodes through the BFF
  (`via`: `upload`, `pcm`, `taf`, `encode`). Re-uploading the same file replaces the entry.
  If the admin moves a file, the entry moves with it.
- Admin uploads and all files uploaded before v7 have no entry. These files belong to no
  one, and **only the admin may delete them**.
- **Rule for pre-existing files:** no folder rule and no guessed assignment is applied, not
  even for existing user uploads. The admin can explicitly assign a pre-existing file to an
  owner (`PUT /api/v2/library/file/owner?path=…`), but only when ownership has been
  confirmed. The obvious folder rule ("a folder named after the user belongs to that user")
  was rejected because no such folder could be shown to belong to a user.

## Decision 2: Uploads go through the BFF

Caddy routes `/api/fileUpload`, `/api/pcmUpload`, `/api/tafUpload`, `/api/fileEncode` and
`/api/fileMove` to the BFF. Path and response stay those of the core; the frontend does not
notice. In doing so, the BFF checks:

- **permissions**, using the same function as `forward_auth` (`core-policy.ts`);
- **the target name, before the core writes:**
  - from the query for `pcmUpload` and `tafUpload`;
  - from the form body for `fileEncode`;
  - for `fileUpload`, from the header of the first multipart part. The rest of the body is
    streamed through unbuffered; a second part aborts the upload.
- **that nothing belonging to someone else is overwritten:** if the file already exists and
  does not belong to the user, the BFF responds with 409. The core itself overwrites without
  asking. Users may replace their own file — that is the correction.
- Only after a 2xx response from the core does the BFF record the owner and write the audit
  log.

Admin uploads via `fileUpload` are passed through unchanged, without an entry. The limit for
pass-through is 2 GiB (`BFF_MAX_UPLOAD_BYTES`); no idle timeout applies to these requests.
The BFF's own `/api/v2` routes remain limited to image size plus 1 MB.

## Decision 3: Deletion only via `DELETE /api/v2/library/file`

- **Permissions checked in two places:**
  - `bff-policy.ts` normalizes the path and checks the owner.
  - The route checks both again.
  - `core-policy.ts` explicitly blocks `fileDelete`, `dirDelete` and `fileMove` for users.
- **Path tricks** (`..`, `.`, `\`, control characters, empty) are rejected, not "repaired".
- **Safety net:**
  - `GET /api/v2/library/file/usage` lists the Tonies whose source (`lib://…`) is the file.
    Both the default view and the view of each box are checked.
  - If the file is assigned, `DELETE` without `unassign=1` responds with 409 (`in_use`). The
    UI shows the Tonies and displays a clear warning.
  - With confirmation, the BFF first clears the source of every affected Tonie. The box then
    plays the original content again. Only then does it delete the file. This way no
    reference to a deleted file is ever left behind.
  - If a **foreign** Tonie plays the file (neither owner nor co-owner), only the admin may
    delete it (409 `used_by_foreign`).
- **Audit log** `audit_log` with the actions `library.upload`, `library.delete`,
  `library.delete_failed`, `library.move` and `library.owner`. The admin reads it via
  `GET /api/v2/audit`.
- Deleting folders remains the admin's job (existing path). There is no trash or undo: that
  would not be small, because the core has no way to move files to an area outside the
  library.

## Side finding: read the query like the core does (security fix)

The core reads query parameters via `strstr` (`server_helpers.c:106`). It takes the first
occurrence of the key anywhere in the string that is followed by `=`. So for the core,
`zspecial=` already counts as `special`. `core-policy.ts` previously parsed with
`URLSearchParams`.

Consequences up to v6:
- With `?zspecial=content&special=library`, a user with upload permission could write into
  the content directory instead of the library.
- With `xoverlay=`, the check "overlay only for own boxes" could be bypassed.

Now `lib/core-query.ts` replicates the core's search, decoding and buffer limits. Decisions
for `special`, `overlay`, `ruid` and the upload names are made only on the values the core
actually uses.

## Known limitations

- **TAP playlists** containing a deleted file are not adjusted. The warning only lists
  Tonies whose source is the file directly.
- **Admin overwrites a user's file via `fileUpload`:** the entry stays with the user, because
  the name is not read for admin uploads.
- **Aborted upload with two parts:** the BFF cleans up a partially written first file.
