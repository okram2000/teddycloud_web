/**
 * Boxes: ownership (box_owners) and the last seen tonie state (box_state).
 *
 * The box ID is the core's overlay ID (`/api/getBoxes`, field `ID`). The BFF
 * does not create boxes - it only attaches ownership to what the core knows.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface BoxOwner {
    boxId: string;
    ownerId: number;
    ownerName: string;
    color: string | null;
}

export interface BoxState {
    boxId: string;
    lastRuid: string | null;
    lastRuidTime: number | null;
}

export const boxesRepo = {
    listOwners(db: Database = getDb()): BoxOwner[] {
        const rows = db
            .query(
                `SELECT b.box_id, b.owner_id, o.name AS owner_name, o.color
                 FROM box_owners b JOIN owners o ON o.id = b.owner_id ORDER BY b.box_id`
            )
            .all() as { box_id: string; owner_id: number; owner_name: string; color: string | null }[];
        return rows.map((row) => ({
            boxId: row.box_id,
            ownerId: row.owner_id,
            ownerName: row.owner_name,
            color: row.color,
        }));
    },

    getOwner(boxId: string, db: Database = getDb()): BoxOwner | null {
        return this.listOwners(db).find((entry) => entry.boxId === boxId) ?? null;
    },

    /** @param ownerId null removes the assignment. */
    setOwner(boxId: string, ownerId: number | null, db: Database = getDb()): BoxOwner | null {
        if (ownerId === null) {
            db.query("DELETE FROM box_owners WHERE box_id = ?").run(boxId);
            return null;
        }
        db.query(
            `INSERT INTO box_owners (box_id, owner_id, created_at) VALUES (?, ?, ?)
             ON CONFLICT (box_id) DO UPDATE SET owner_id = excluded.owner_id`
        ).run(boxId, ownerId, new Date().toISOString());
        return this.getOwner(boxId, db);
    },

    getState(boxId: string, db: Database = getDb()): BoxState | null {
        const row = db.query("SELECT * FROM box_state WHERE box_id = ?").get(boxId) as {
            box_id: string;
            last_ruid: string | null;
            last_ruid_time: number | null;
        } | null;
        return row === null ? null : { boxId: row.box_id, lastRuid: row.last_ruid, lastRuidTime: row.last_ruid_time };
    },

    saveState(state: BoxState, db: Database = getDb()): void {
        db.query(
            `INSERT INTO box_state (box_id, last_ruid, last_ruid_time, checked_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (box_id) DO UPDATE SET last_ruid = excluded.last_ruid,
                 last_ruid_time = excluded.last_ruid_time, checked_at = excluded.checked_at`
        ).run(state.boxId, state.lastRuid, state.lastRuidTime, new Date().toISOString());
    },
};
