/**
 * Repository for categories and their n:m assignment to figures.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Category {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Number of assigned figures. Only filled by list(). */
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

/** SQLite reports violations of the UNIQUE index as SQLITE_CONSTRAINT_UNIQUE. */
export class DuplicateCategoryError extends Error {
    constructor(name: string) {
        super(`A category named '${name}' already exists.`);
        this.name = "DuplicateCategoryError";
    }
}

const isUniqueViolation = (err: unknown): boolean =>
    err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

export const categoriesRepo = {
    /** All categories alphabetically, each with the number of assigned figures. */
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
     * Creates a category.
     *
     * @throws DuplicateCategoryError if the name (case-insensitive) already exists.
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
     * Renames and/or recolors a category.
     *
     * @returns The changed category, or null if it does not exist.
     * @throws DuplicateCategoryError on a name collision.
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
     * Deletes a category. Assignments are removed via ON DELETE CASCADE.
     *
     * @returns true if a row was actually removed.
     */
    remove(id: number, db: Database = getDb()): boolean {
        const row = db.query("DELETE FROM categories WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /** Categories of a figure. */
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

    /** Figures of a category (RUIDs only - the frontend fetches the details from the core). */
    listToniesForCategory(categoryId: number, db: Database = getDb()): string[] {
        const rows = db
            .query("SELECT tonie_uid FROM tonie_categories WHERE category_id = ? ORDER BY tonie_uid")
            .all(categoryId) as { tonie_uid: string }[];
        return rows.map((row) => row.tonie_uid);
    },

    /**
     * Assigns a figure to a category. A duplicate assignment is not an error.
     *
     * @returns true if the assignment was new.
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
     * Removes an assignment.
     *
     * @returns true if the assignment existed.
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
     * Sets a figure's categories to exactly this list.
     *
     * @param categoryIds Target state.
     * @returns The categories after the change.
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
