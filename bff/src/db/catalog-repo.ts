/**
 * Sicherung der Katalog-Overrides (Schema v4).
 *
 * Song-Metadaten und Bilder aendert der BFF als Eintrag in tonies.custom.json.
 * Vor der *ersten* Aenderung je Song bzw. Tonie haelt diese Tabelle fest, was
 * vorher galt - spaetere Aenderungen ueberschreiben das nicht. "Zuruecksetzen"
 * stellt genau diesen Stand wieder her und loescht die Zeile.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export type OverrideKind = "song" | "tonie";

export interface CatalogOverride {
    id: number;
    kind: OverrideKind;
    subject: string;
    model: string;
    /** Eintrag vor der ersten Aenderung; null = es gab keinen eigenen Eintrag. */
    originalEntry: Record<string, unknown> | null;
    /** Nur Tonie: tonie_model des Tags vorher; null = nicht angefasst. */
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
     * Haelt den Ursprungszustand fest - nur beim ersten Mal. Gibt es schon eine
     * Zeile, wird nur `updated_*` nachgezogen, die Sicherung bleibt unberuehrt.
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
