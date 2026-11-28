/**
 * Backup of catalog overrides (schema v4).
 *
 * The BFF changes song metadata and images as an entry in tonies.custom.json.
 * Before the *first* change per song or tonie, this table records what applied
 * before - later changes do not overwrite it. "Reset" restores exactly that
 * state and deletes the row.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export type OverrideKind = "song" | "tonie";

export interface CatalogOverride {
    id: number;
    kind: OverrideKind;
    subject: string;
    model: string;
    /** Entry before the first change; null = there was no own entry. */
    originalEntry: Record<string, unknown> | null;
    /** Tonie only: the tag's previous tonie_model; null = not touched. */
    originalTonieModel: string | null;
    updatedBy: number | null;
    createdAt: string;
    updatedAt: string;
}

interface OverrideRow {
    id: number;
    kind: OverrideKind;
    subject: string;
    model: string;
    original_entry: string | null;
    original_tonie_model: string | null;
    updated_by: number | null;
    created_at: string;
    updated_at: string;
}

const toOverride = (row: OverrideRow): CatalogOverride => ({
    id: row.id,
    kind: row.kind,
    subject: row.subject,
    model: row.model,
    originalEntry: row.original_entry === null ? null : (JSON.parse(row.original_entry) as Record<string, unknown>),
    originalTonieModel: row.original_tonie_model,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

export interface RecordOverrideInput {
    kind: OverrideKind;
    subject: string;
    model: string;
    originalEntry: Record<string, unknown> | null;
    originalTonieModel?: string | null;
    userId: number | null;
}

export const catalogRepo = {
    list(db: Database = getDb()): CatalogOverride[] {
        const rows = db.query("SELECT * FROM catalog_overrides ORDER BY updated_at DESC, id DESC").all() as OverrideRow[];
        return rows.map(toOverride);
    },

    get(kind: OverrideKind, subject: string, db: Database = getDb()): CatalogOverride | null {
        const row = db
            .query("SELECT * FROM catalog_overrides WHERE kind = ? AND subject = ?")
            .get(kind, subject) as OverrideRow | null;
        return row === null ? null : toOverride(row);
    },

    /**
     * Records the original state - only the first time. If a row already
     * exists, only `updated_*` is updated; the backup stays untouched.
     */
    record(input: RecordOverrideInput, db: Database = getDb()): CatalogOverride {
        const stamp = new Date().toISOString();
        db.query(
            `INSERT INTO catalog_overrides (kind, subject, model, original_entry, original_tonie_model,
                                            updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (kind, subject) DO UPDATE SET updated_by = excluded.updated_by,
                                                       updated_at = excluded.updated_at`
        ).run(
            input.kind,
            input.subject,
            input.model,
            input.originalEntry === null ? null : JSON.stringify(input.originalEntry),
            input.originalTonieModel ?? null,
            input.userId,
            stamp,
            stamp
        );
        return this.get(input.kind, input.subject, db) as CatalogOverride;
    },

    remove(kind: OverrideKind, subject: string, db: Database = getDb()): boolean {
        return db.query("DELETE FROM catalog_overrides WHERE kind = ? AND subject = ? RETURNING id").get(kind, subject) !== null;
    },
};
