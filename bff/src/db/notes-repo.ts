/**
 * Repository fuer Notizen an Figuren.
 *
 * Reine Datenschicht: kein HTTP, keine Validierung ausser dem, was SQLite selbst
 * erzwingt. Damit ist sie ohne laufenden Stack testbar.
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
     * Alle Notizen einer Figur, aelteste zuerst.
     *
     * @param tonieUid Kanonische RUID.
     */
    listByTonie(tonieUid: string, db: Database = getDb()): Note[] {
        const rows = db
            .query("SELECT * FROM notes WHERE tonie_uid = ? ORDER BY created_at ASC, id ASC")
            .all(tonieUid) as NoteRow[];
        return rows.map(toNote);
    },

    /**
     * Legt eine Notiz an.
     *
     * @returns Die angelegte Notiz inklusive vergebener id.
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
     * Aendert den Text einer Notiz.
     *
     * @returns Die geaenderte Notiz, oder null wenn es sie nicht gibt.
     */
    update(id: number, body: string, db: Database = getDb()): Note | null {
        const row = db
            .query("UPDATE notes SET body = ?, updated_at = ? WHERE id = ? RETURNING *")
            .get(body, now(), id) as NoteRow | null;
        return row === null ? null : toNote(row);
    },

    /**
     * Loescht eine Notiz.
     *
     * @returns true, wenn tatsaechlich eine Zeile entfernt wurde.
     */
    remove(id: number, db: Database = getDb()): boolean {
        const row = db.query("DELETE FROM notes WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /** Loescht alle Notizen einer Figur. Nur fuer Aufraeumzwecke. */
    removeByTonie(tonieUid: string, db: Database = getDb()): number {
        const rows = db.query("DELETE FROM notes WHERE tonie_uid = ? RETURNING id").all(tonieUid) as { id: number }[];
        return rows.length;
    },
};
