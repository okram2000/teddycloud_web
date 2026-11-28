/**
 * Repository for freely chosen display names of figures.
 *
 * Pure data layer like notes-repo.ts. In the UI the name replaces the model
 * name; without an entry the catalog still applies.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface TonieName {
    tonieUid: string;
    name: string;
    updatedAt: string;
}

interface TonieNameRow {
    tonie_uid: string;
    name: string;
    updated_at: string;
}

const toName = (row: TonieNameRow): TonieName => ({ tonieUid: row.tonie_uid, name: row.name, updatedAt: row.updated_at });

export const tonieNamesRepo = {
    /**
     * All names, optionally only for the figures of one owner.
     *
     * @param ownerId Only figures of this owner; undefined = all.
     */
    list(ownerId?: number, db: Database = getDb()): TonieName[] {
        const rows =
            ownerId === undefined
                ? db.query("SELECT tonie_uid, name, updated_at FROM tonie_names ORDER BY tonie_uid").all()
                : db
                      .query(
                          `SELECT n.tonie_uid, n.name, n.updated_at FROM tonie_names n
                           JOIN tonie_owners o ON o.tonie_uid = n.tonie_uid
                           WHERE o.owner_id = ? ORDER BY n.tonie_uid`
                      )
                      .all(ownerId);
        return (rows as TonieNameRow[]).map(toName);
    },

    get(tonieUid: string, db: Database = getDb()): TonieName | null {
        const row = db.query("SELECT tonie_uid, name, updated_at FROM tonie_names WHERE tonie_uid = ?").get(tonieUid);
        return row === null ? null : toName(row as TonieNameRow);
    },

    /** Sets the name; an empty name deletes it (falls back to the model name). */
    set(tonieUid: string, name: string, userId: number | null, db: Database = getDb()): TonieName | null {
        if (name === "") {
            db.query("DELETE FROM tonie_names WHERE tonie_uid = ?").run(tonieUid);
            return null;
        }
        db.query(
            `INSERT INTO tonie_names (tonie_uid, name, updated_by, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (tonie_uid) DO UPDATE SET name = excluded.name, updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        ).run(tonieUid, name, userId, new Date().toISOString());
        return this.get(tonieUid, db);
    },
};
