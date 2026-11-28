/**
 * Repository for notes on figures.
 *
 * Pure data layer: no HTTP, no validation beyond what SQLite itself enforces.
 * That makes it testable without a running stack.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Note {
    id: number;
    tonieUid: string;
    body: string;
    createdAt: string;
    updatedAt: string;
}

interface NoteRow {
    id: number;
    tonie_uid: string;
    body: string;
    created_at: string;
    updated_at: string;
}

const toNote = (row: NoteRow): Note => ({
    id: row.id,
    tonieUid: row.tonie_uid,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const now = (): string => new Date().toISOString();

export const notesRepo = {
    /**
     * All notes of a figure, oldest first.
     *
     * @param tonieUid Canonical RUID.
     */
    listByTonie(tonieUid: string, db: Database = getDb()): Note[] {
        const rows = db
            .query("SELECT * FROM notes WHERE tonie_uid = ? ORDER BY created_at ASC, id ASC")
            .all(tonieUid) as NoteRow[];
        return rows.map(toNote);
    },

    /**
     * Creates a note.
     *
     * @returns The created note including its assigned id.
     */
    create(tonieUid: string, body: string, db: Database = getDb()): Note {
        const timestamp = now();
        const row = db
            .query(
                `INSERT INTO notes (tonie_uid, body, created_at, updated_at)
                 VALUES (?, ?, ?, ?) RETURNING *`
            )
            .get(tonieUid, body, timestamp, timestamp) as NoteRow;
        return toNote(row);
    },

    get(id: number, db: Database = getDb()): Note | null {
        const row = db.query("SELECT * FROM notes WHERE id = ?").get(id) as NoteRow | null;
        return row === null ? null : toNote(row);
    },

    /**
     * Changes the text of a note.
     *
     * @returns The changed note, or null if it does not exist.
     */
    update(id: number, body: string, db: Database = getDb()): Note | null {
        const row = db
            .query("UPDATE notes SET body = ?, updated_at = ? WHERE id = ? RETURNING *")
            .get(body, now(), id) as NoteRow | null;
        return row === null ? null : toNote(row);
    },

    /**
     * Deletes a note.
     *
     * @returns true if a row was actually removed.
     */
    remove(id: number, db: Database = getDb()): boolean {
        const row = db.query("DELETE FROM notes WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /** Deletes all notes of a figure. For cleanup purposes only. */
    removeByTonie(tonieUid: string, db: Database = getDb()): number {
        const rows = db.query("DELETE FROM notes WHERE tonie_uid = ? RETURNING id").all(tonieUid) as { id: number }[];
        return rows.length;
    },
};
