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
];

export const latestVersion = (): number => migrations.reduce((max, m) => Math.max(max, m.version), 0);
