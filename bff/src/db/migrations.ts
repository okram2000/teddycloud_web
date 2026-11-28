/**
 * Versioned schema migrations.
 *
 * Each migration is a step from `user_version` n-1 to n. Migrations are never
 * changed after the fact - corrections are added as a new step, otherwise
 * existing databases would diverge.
 */

export interface Migration {
    version: number;
    name: string;
    up: string;
}

export const migrations: Migration[] = [
    {
        version: 1,
        name: "notes-und-kategorien",
        up: `
            CREATE TABLE notes (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                tonie_uid   TEXT    NOT NULL,
                body        TEXT    NOT NULL,
                created_at  TEXT    NOT NULL,
                updated_at  TEXT    NOT NULL
            );
            CREATE INDEX idx_notes_tonie_uid ON notes (tonie_uid);

            CREATE TABLE categories (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT    NOT NULL,
                color       TEXT,
                created_at  TEXT    NOT NULL
            );
            -- Reason: category names are for humans; 'Audiobook' and 'audiobook'
            -- would be two chips with the same meaning.
            CREATE UNIQUE INDEX idx_categories_name ON categories (name COLLATE NOCASE);

            CREATE TABLE tonie_categories (
                tonie_uid   TEXT    NOT NULL,
                category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
                created_at  TEXT    NOT NULL,
                PRIMARY KEY (tonie_uid, category_id)
            );
            CREATE INDEX idx_tonie_categories_category ON tonie_categories (category_id);
        `,
    },
    {
        version: 2,
        name: "besitzer",
        up: `
            CREATE TABLE owners (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT    NOT NULL,
                color       TEXT,
                created_at  TEXT    NOT NULL
            );
            -- Reason: as with categories, owner names are for humans -
            -- 'Grandma' and 'grandma' should be the same person.
            CREATE UNIQUE INDEX idx_owners_name ON owners (name COLLATE NOCASE);

            -- The assignment is modeled as an n:m table even though currently only
            -- one owner per figure is allowed. The restriction lives solely in the
            -- UNIQUE index idx_tonie_owners_single; if it is dropped later (via a
            -- new migration step), shared figures become possible without
            -- rewriting a single row. The role column already records who
            -- actually owns the figure once several people are attached to it.
            CREATE TABLE tonie_owners (
                tonie_uid   TEXT    NOT NULL,
                owner_id    INTEGER NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
                role        TEXT    NOT NULL DEFAULT 'primary',
                created_at  TEXT    NOT NULL,
                PRIMARY KEY (tonie_uid, owner_id)
            );
            CREATE UNIQUE INDEX idx_tonie_owners_single ON tonie_owners (tonie_uid);
            CREATE INDEX idx_tonie_owners_owner ON tonie_owners (owner_id);
        `,
    },
    {
        version: 3,
        name: "benutzer-boxen-ereignisse",
        // Purely additive: owners and tonie_owners stay as they are. A user is
        // an owner with a login (users.owner_id), see ADR 0002.
        up: `
            CREATE TABLE users (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                username            TEXT    NOT NULL,
                password_hash       TEXT    NOT NULL,
                role                TEXT    NOT NULL CHECK (role IN ('admin', 'user')),
                -- Reason: RESTRICT instead of CASCADE - an owner with an account
                -- must not vanish incidentally; delete the account first.
                owner_id            INTEGER NOT NULL REFERENCES owners (id) ON DELETE RESTRICT,
                disabled            INTEGER NOT NULL DEFAULT 0,
                library_write       INTEGER NOT NULL DEFAULT 0,
                failed_logins       INTEGER NOT NULL DEFAULT 0,
                locked_until        TEXT,
                last_login_at       TEXT,
                password_changed_at TEXT    NOT NULL,
                created_at          TEXT    NOT NULL,
                updated_at          TEXT    NOT NULL
            );
            CREATE UNIQUE INDEX idx_users_username ON users (username COLLATE NOCASE);
            CREATE UNIQUE INDEX idx_users_owner ON users (owner_id);

            -- Only the token's SHA-256 is stored here; only the browser knows the token itself.
            CREATE TABLE sessions (
                token_hash   TEXT    PRIMARY KEY,
                user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                created_at   TEXT    NOT NULL,
                expires_at   TEXT    NOT NULL,
                last_seen_at TEXT    NOT NULL,
                user_agent   TEXT,
                ip           TEXT
            );
            CREATE INDEX idx_sessions_user ON sessions (user_id);

            -- box_id is the core's overlay ID (/api/getBoxes, field ID).
            CREATE TABLE box_owners (
                box_id     TEXT    PRIMARY KEY,
                owner_id   INTEGER NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
                created_at TEXT    NOT NULL
            );
            CREATE INDEX idx_box_owners_owner ON box_owners (owner_id);

            -- Last seen state per box, so that a BFF restart does not process
            -- an event twice.
            CREATE TABLE box_state (
                box_id         TEXT    PRIMARY KEY,
                last_ruid      TEXT,
                last_ruid_time INTEGER,
                checked_at     TEXT    NOT NULL
            );

            CREATE TABLE ownership_events (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                kind           TEXT    NOT NULL CHECK (kind IN ('auto_assigned', 'foreign_tonie', 'reassigned')),
                tonie_uid      TEXT    NOT NULL,
                box_id         TEXT,
                tonie_owner_id INTEGER REFERENCES owners (id) ON DELETE SET NULL,
                box_owner_id   INTEGER REFERENCES owners (id) ON DELETE SET NULL,
                actor_user_id  INTEGER REFERENCES users (id) ON DELETE SET NULL,
                -- Names at the time of the event, so the notice stays readable
                -- even after an owner has been deleted.
                tonie_owner_name TEXT,
                box_owner_name   TEXT,
                occurrences    INTEGER NOT NULL DEFAULT 1,
                first_at       TEXT    NOT NULL,
                last_at        TEXT    NOT NULL,
                acknowledged_at TEXT
            );
            CREATE INDEX idx_events_tonie ON ownership_events (tonie_uid);
            CREATE INDEX idx_events_open ON ownership_events (acknowledged_at, last_at);
        `,
    },
    {
        version: 4,
        name: "katalog-overrides",
        up: `
            -- Changes to song metadata and images are stored as an entry in
            -- tonies.custom.json. This records what was there before, so that
            -- "reset" restores exactly the original state.
            --   kind 'song':  subject = '<audio_id>:<sha1>'  (TAF in the library)
            --   kind 'tonie': subject = tag RUID             (figure)
            CREATE TABLE catalog_overrides (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                kind                 TEXT    NOT NULL CHECK (kind IN ('song', 'tonie')),
                subject              TEXT    NOT NULL,
                -- Model key of the managed entry in tonies.custom.json.
                model                TEXT    NOT NULL,
                -- Entry before the first change (JSON); NULL = there was none.
                original_entry       TEXT,
                -- 'tonie' only: the tag's tonie_model before the first change,
                -- NULL = left unchanged.
                original_tonie_model TEXT,
                updated_by           INTEGER REFERENCES users (id) ON DELETE SET NULL,
                created_at           TEXT    NOT NULL,
                updated_at           TEXT    NOT NULL
            );
            CREATE UNIQUE INDEX idx_catalog_overrides_subject ON catalog_overrides (kind, subject);
        `,
    },
    {
        version: 5,
        name: "tonie-namen",
        up: `
            -- Freely chosen display name per tag, independent of the model.
            -- No entry = the model name from the catalog applies.
            CREATE TABLE tonie_names (
                tonie_uid   TEXT    PRIMARY KEY,
                name        TEXT    NOT NULL,
                updated_by  INTEGER REFERENCES users (id) ON DELETE SET NULL,
                updated_at  TEXT    NOT NULL
            );
        `,
    },
    {
        version: 6,
        name: "geteilte-tonies",
        // Reason: prepared in v2 (role column, PK over tonie_uid + owner_id).
        // Now only the "one owner per figure" restriction is dropped - there is
        // still exactly one primary owner ('primary'), plus any number of 'shared'.
        up: `
            DROP INDEX idx_tonie_owners_single;
            CREATE UNIQUE INDEX idx_tonie_owners_primary ON tonie_owners (tonie_uid) WHERE role = 'primary';
        `,
    },
    {
        version: 7,
        name: "library-eigentuemer-audit",
        up: `
            -- Who uploaded a library file (ADR 0003). Only user uploads from v7 on
            -- are stored here; pre-existing files and admin uploads have no entry
            -- and therefore belong to nobody (only the admin deletes them).
            --   path: relative to the library, with a leading "/", no duplicate slashes.
            CREATE TABLE library_files (
                path        TEXT    PRIMARY KEY,
                owner_id    INTEGER NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
                uploaded_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
                via         TEXT    NOT NULL CHECK (via IN ('upload', 'pcm', 'taf', 'encode', 'admin')),
                created_at  TEXT    NOT NULL
            );
            CREATE INDEX idx_library_files_owner ON library_files (owner_id);

            -- Log of consequential changes (deletes, uploads, assignments).
            -- username is kept even if the account is deleted later.
            CREATE TABLE audit_log (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id     INTEGER REFERENCES users (id) ON DELETE SET NULL,
                username    TEXT    NOT NULL,
                action      TEXT    NOT NULL,
                subject     TEXT    NOT NULL,
                detail      TEXT,
                created_at  TEXT    NOT NULL
            );
            CREATE INDEX idx_audit_log_created ON audit_log (created_at);
        `,
    },
];

export const latestVersion = (): number => migrations.reduce((max, m) => Math.max(max, m.version), 0);
