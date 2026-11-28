/**
 * Versionierte Schema-Migrationen.
 *
 * Jede Migration ist eine Stufe von `user_version` n-1 auf n. Migrationen werden
 * niemals nachtraeglich veraendert - Korrekturen kommen als neue Stufe dazu,
 * sonst laufen bestehende Datenbanken auseinander.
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
            -- Reason: Kategorienamen sind fuer Menschen; 'Hoerspiel' und 'hoerspiel'
            -- waeren zwei Chips mit derselben Bedeutung.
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
            -- Reason: wie bei Kategorien sind Besitzernamen fuer Menschen -
            -- 'Oma' und 'oma' sollen dieselbe Person sein.
            CREATE UNIQUE INDEX idx_owners_name ON owners (name COLLATE NOCASE);

            -- Die Zuordnung ist als n:m-Tabelle angelegt, obwohl aktuell nur ein
            -- Besitzer je Figur erlaubt ist. Die Beschraenkung steckt allein im
            -- UNIQUE-Index idx_tonie_owners_single; faellt der spaeter (per neuer
            -- Migrationsstufe), sind geteilte Figuren moeglich, ohne dass eine
            -- einzige Zeile umgeschrieben werden muss. Die Spalte role haelt schon jetzt
            -- fest, wem die Figur eigentlich gehoert, wenn spaeter mehrere
            -- Personen dranhaengen.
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
        // Rein additiv: owners und tonie_owners bleiben, wie sie sind. Ein
        // Benutzer ist ein Besitzer mit Login (users.owner_id), siehe ADR 0002.
        up: `
            CREATE TABLE users (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                username            TEXT    NOT NULL,
                password_hash       TEXT    NOT NULL,
                role                TEXT    NOT NULL CHECK (role IN ('admin', 'user')),
                -- Reason: RESTRICT statt CASCADE - ein Besitzer mit Konto darf
                -- nicht beilaeufig verschwinden; erst das Konto loeschen.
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

            -- Nur der SHA-256 des Tokens liegt hier; das Token selbst kennt nur der Browser.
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

            -- box_id ist die Overlay-ID des Cores (/api/getBoxes, Feld ID).
            CREATE TABLE box_owners (
                box_id     TEXT    PRIMARY KEY,
                owner_id   INTEGER NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
                created_at TEXT    NOT NULL
            );
            CREATE INDEX idx_box_owners_owner ON box_owners (owner_id);

            -- Zuletzt gesehener Stand je Box, damit ein BFF-Neustart kein
            -- Ereignis doppelt verarbeitet.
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
                -- Namen zum Zeitpunkt des Ereignisses, damit der Hinweis auch
                -- nach dem Loeschen eines Besitzers lesbar bleibt.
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
            -- Aenderungen an Song-Metadaten und Bildern laufen als Eintrag in
            -- tonies.custom.json. Hier steht, was davor da war, damit
            -- "Zuruecksetzen" exakt den Ursprungszustand wiederherstellt.
            --   kind 'song':  subject = '<audio_id>:<sha1>'  (TAF in der Library)
            --   kind 'tonie': subject = Tag-RUID             (Figur)
            CREATE TABLE catalog_overrides (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                kind                 TEXT    NOT NULL CHECK (kind IN ('song', 'tonie')),
                subject              TEXT    NOT NULL,
                -- Modellschluessel des verwalteten Eintrags in tonies.custom.json.
                model                TEXT    NOT NULL,
                -- Eintrag vor der ersten Aenderung (JSON); NULL = es gab keinen.
                original_entry       TEXT,
                -- Nur 'tonie': tonie_model des Tags vor der ersten Aenderung,
                -- NULL = unveraendert gelassen.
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
            -- Frei vergebener Anzeigename je Tag, unabhaengig vom Modell.
            -- Kein Eintrag = es gilt der Modellname aus dem Katalog.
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
        // Reason: in v2 vorbereitet (Spalte role, PK ueber tonie_uid + owner_id).
        // Jetzt faellt nur die Einschraenkung "ein Besitzer je Figur" - es bleibt
        // genau ein Hauptbesitzer ('primary'), dazu beliebig viele 'shared'.
        up: `
            DROP INDEX idx_tonie_owners_single;
            CREATE UNIQUE INDEX idx_tonie_owners_primary ON tonie_owners (tonie_uid) WHERE role = 'primary';
        `,
    },
    {
        version: 7,
        name: "library-eigentuemer-audit",
        up: `
            -- Wer eine Datei der Library hochgeladen hat (ADR 0003). Nur Uploads von
            -- Benutzern ab v7 stehen hier; Bestandsdateien und Admin-Uploads haben
            -- keinen Eintrag und gehoeren damit niemandem (nur Admin loescht).
            --   path: relativ zur Library, mit fuehrendem "/", ohne doppelte Slashes.
            CREATE TABLE library_files (
                path        TEXT    PRIMARY KEY,
                owner_id    INTEGER NOT NULL REFERENCES owners (id) ON DELETE CASCADE,
                uploaded_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
                via         TEXT    NOT NULL CHECK (via IN ('upload', 'pcm', 'taf', 'encode', 'admin')),
                created_at  TEXT    NOT NULL
            );
            CREATE INDEX idx_library_files_owner ON library_files (owner_id);

            -- Protokoll folgenreicher Aenderungen (Loeschen, Uploads, Zuweisungen).
            -- username bleibt stehen, auch wenn das Konto spaeter geloescht wird.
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
