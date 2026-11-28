/**
 * Repository fuer die Eigentuemer von Library-Dateien (ADR 0003).
 *
 * Ein Eintrag entsteht nur, wenn ein Benutzer ueber den BFF hochlaedt oder
 * encodiert. Kein Eintrag = die Datei gehoert niemandem, loeschen darf nur der
 * Admin. Pfade kommen immer normalisiert an (lib/library-path.ts).
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export type LibraryUploadVia = "upload" | "pcm" | "taf" | "encode" | "admin";

export interface LibraryFile {
    path: string;
    ownerId: number;
    ownerName: string;
    uploadedBy: number | null;
    via: LibraryUploadVia;
    createdAt: string;
}

interface LibraryFileRow {
    path: string;
    owner_id: number;
    owner_name: string;
    uploaded_by: number | null;
    via: LibraryUploadVia;
    created_at: string;
}

const SELECT = `SELECT f.path, f.owner_id, o.name AS owner_name, f.uploaded_by, f.via, f.created_at
                FROM library_files f JOIN owners o ON o.id = f.owner_id`;

const toFile = (row: LibraryFileRow): LibraryFile => ({
    path: row.path,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    uploadedBy: row.uploaded_by,
    via: row.via,
    createdAt: row.created_at,
});

/** "%" und "_" sind in LIKE Platzhalter - Dateinamen duerfen sie enthalten. */
const likeEscape = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`);

export const libraryFilesRepo = {
    get(path: string, db: Database = getDb()): LibraryFile | null {
        const row = db.query(`${SELECT} WHERE f.path = ?`).get(path);
        return row === null ? null : toFile(row as LibraryFileRow);
    },

    /** Besitzer einer Datei oder null (Bestand, Admin-Upload, unbekannt). */
    ownerOf(path: string, db: Database = getDb()): number | null {
        return this.get(path, db)?.ownerId ?? null;
    },

    /**
     * Dateien direkt in einem Verzeichnis (nicht rekursiv).
     *
     * @param ownerId Nur Dateien dieses Besitzers; undefined = alle.
     */
    listInDir(dir: string, ownerId?: number, db: Database = getDb()): LibraryFile[] {
        const prefix = dir === "/" ? "/" : `${dir}/`;
        // Reason: direkte Kinder = nach dem Praefix kommt kein weiterer Slash.
        const params: (string | number)[] = [`${likeEscape(prefix)}%`, prefix.length + 1];
        if (ownerId !== undefined) params.push(ownerId);
        const rows = db
            .query(
                `${SELECT} WHERE f.path LIKE ? ESCAPE '\\' AND instr(substr(f.path, ?), '/') = 0
                 ${ownerId === undefined ? "" : "AND f.owner_id = ?"} ORDER BY f.path`
            )
            .all(...params);
        return (rows as LibraryFileRow[]).map(toFile);
    },

    /** Traegt den Eigentuemer ein; ein erneuter Upload desselben Pfads ersetzt den Eintrag. */
    record(path: string, ownerId: number, userId: number | null, via: LibraryUploadVia, db: Database = getDb()): void {
        db.query(
            `INSERT INTO library_files (path, owner_id, uploaded_by, via, created_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (path) DO UPDATE SET owner_id = excluded.owner_id, uploaded_by = excluded.uploaded_by,
             via = excluded.via, created_at = excluded.created_at`
        ).run(path, ownerId, userId, via, new Date().toISOString());
    },

    /** Datei verschoben/umbenannt: der Eintrag wandert mit. */
    move(from: string, to: string, db: Database = getDb()): void {
        db.transaction(() => {
            db.query("DELETE FROM library_files WHERE path = ?").run(to);
            db.query("UPDATE library_files SET path = ? WHERE path = ?").run(to, from);
        })();
    },

    remove(path: string, db: Database = getDb()): boolean {
        return db.query("DELETE FROM library_files WHERE path = ?").run(path).changes > 0;
    },
};
