/**
 * Repository fuer Kategorien und ihre n:m-Zuordnung zu Figuren.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Category {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Anzahl zugeordneter Figuren. Nur bei list() gefuellt. */
    tonieCount?: number;
}

interface CategoryRow {
    id: number;
    name: string;
    color: string | null;
    created_at: string;
    tonie_count?: number;
}

const toCategory = (row: CategoryRow): Category => ({
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
    ...(row.tonie_count === undefined ? {} : { tonieCount: row.tonie_count }),
});

/** SQLite meldet Verstoesse gegen den UNIQUE-Index als SQLITE_CONSTRAINT_UNIQUE. */
export class DuplicateCategoryError extends Error {
    constructor(name: string) {
        super(`Es gibt bereits eine Kategorie namens '${name}'.`);
        this.name = "DuplicateCategoryError";
    }
}

const isUniqueViolation = (err: unknown): boolean =>
    err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

export const categoriesRepo = {
    /** Alle Kategorien alphabetisch, jeweils mit Anzahl zugeordneter Figuren. */
    list(db: Database = getDb()): Category[] {
        const rows = db
            .query(
                `SELECT c.*, COUNT(tc.tonie_uid) AS tonie_count
                 FROM categories c
                 LEFT JOIN tonie_categories tc ON tc.category_id = c.id
                 GROUP BY c.id
                 ORDER BY c.name COLLATE NOCASE ASC`
            )
            .all() as CategoryRow[];
        return rows.map(toCategory);
    },

    get(id: number, db: Database = getDb()): Category | null {
        const row = db.query("SELECT * FROM categories WHERE id = ?").get(id) as CategoryRow | null;
        return row === null ? null : toCategory(row);
    },

    /**
     * Legt eine Kategorie an.
     *
     * @throws DuplicateCategoryError wenn der Name (case-insensitiv) schon existiert.
     */
    create(name: string, color: string | null, db: Database = getDb()): Category {
        try {
            const row = db
                .query("INSERT INTO categories (name, color, created_at) VALUES (?, ?, ?) RETURNING *")
                .get(name, color, new Date().toISOString()) as CategoryRow;
            return toCategory(row);
        } catch (err) {
            if (isUniqueViolation(err)) throw new DuplicateCategoryError(name);
            throw err;
        }
    },

    /**
     * Benennt eine Kategorie um bzw. faerbt sie neu.
     *
     * @returns Die geaenderte Kategorie, oder null wenn es sie nicht gibt.
     * @throws DuplicateCategoryError bei Namenskollision.
     */
    update(id: number, patch: { name?: string; color?: string | null }, db: Database = getDb()): Category | null {
        const existing = this.get(id, db);
        if (existing === null) return null;

        const name = patch.name ?? existing.name;
        const color = patch.color === undefined ? existing.color : patch.color;

        try {
            const row = db
                .query("UPDATE categories SET name = ?, color = ? WHERE id = ? RETURNING *")
                .get(name, color, id) as CategoryRow | null;
            return row === null ? null : toCategory(row);
        } catch (err) {
            if (isUniqueViolation(err)) throw new DuplicateCategoryError(name);
            throw err;
        }
    },

    /**
     * Loescht eine Kategorie. Zuordnungen verschwinden per ON DELETE CASCADE mit.
     *
     * @returns true, wenn tatsaechlich eine Zeile entfernt wurde.
     */
    remove(id: number, db: Database = getDb()): boolean {
        const row = db.query("DELETE FROM categories WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /** Kategorien einer Figur. */
    listForTonie(tonieUid: string, db: Database = getDb()): Category[] {
        const rows = db
            .query(
                `SELECT c.* FROM categories c
                 JOIN tonie_categories tc ON tc.category_id = c.id
                 WHERE tc.tonie_uid = ?
                 ORDER BY c.name COLLATE NOCASE ASC`
            )
            .all(tonieUid) as CategoryRow[];
        return rows.map(toCategory);
    },

    /** Figuren einer Kategorie (nur die RUIDs - die Details holt das Frontend vom Core). */
    listToniesForCategory(categoryId: number, db: Database = getDb()): string[] {
        const rows = db
            .query("SELECT tonie_uid FROM tonie_categories WHERE category_id = ? ORDER BY tonie_uid")
            .all(categoryId) as { tonie_uid: string }[];
        return rows.map((row) => row.tonie_uid);
    },

    /**
     * Ordnet eine Figur einer Kategorie zu. Doppelte Zuordnung ist kein Fehler.
     *
     * @returns true, wenn die Zuordnung neu war.
     */
    assign(tonieUid: string, categoryId: number, db: Database = getDb()): boolean {
        const row = db
            .query(
                `INSERT INTO tonie_categories (tonie_uid, category_id, created_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT (tonie_uid, category_id) DO NOTHING
                 RETURNING tonie_uid`
            )
            .get(tonieUid, categoryId, new Date().toISOString()) as { tonie_uid: string } | null;
        return row !== null;
    },

    /**
     * Loest eine Zuordnung.
     *
     * @returns true, wenn es die Zuordnung gab.
     */
    unassign(tonieUid: string, categoryId: number, db: Database = getDb()): boolean {
        const row = db
            .query(
                `DELETE FROM tonie_categories WHERE tonie_uid = ? AND category_id = ?
                 RETURNING tonie_uid`
            )
            .get(tonieUid, categoryId) as { tonie_uid: string } | null;
        return row !== null;
    },

    /**
     * Setzt die Kategorien einer Figur auf genau diese Liste.
     *
     * @param categoryIds Zielzustand.
     * @returns Die Kategorien nach der Aenderung.
     */
    setForTonie(tonieUid: string, categoryIds: number[], db: Database = getDb()): Category[] {
        db.transaction(() => {
            db.query("DELETE FROM tonie_categories WHERE tonie_uid = ?").run(tonieUid);
            const timestamp = new Date().toISOString();
            const insert = db.query(
                `INSERT INTO tonie_categories (tonie_uid, category_id, created_at) VALUES (?, ?, ?)
                 ON CONFLICT (tonie_uid, category_id) DO NOTHING`
            );
            for (const id of categoryIds) {
                insert.run(tonieUid, id, timestamp);
            }
        })();
        return this.listForTonie(tonieUid, db);
    },
};
