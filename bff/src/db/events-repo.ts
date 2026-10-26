/**
 * Protokoll der Besitz-Ereignisse: automatische Zuordnung, fremder Tonie auf
 * einer Box, Umhaengen durch den Admin. Die UI zeigt offene Eintraege als
 * Hinweis an, bis sie bestaetigt werden.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

/**
 * - auto_assigned: Tonie ohne Besitzer stand auf Box -> tonieOwner = boxOwner = Box-Besitzer.
 * - foreign_tonie: Tonie von tonieOwner stand auf Box von boxOwner, nichts geaendert.
 * - reassigned:    Admin hat umgehaengt; tonieOwner = neuer Besitzer (null = keiner),
 *                  boxOwner = **vorheriger** Besitzer, boxId leer. So sehen beide
 *                  Beteiligten den Eintrag ueber denselben Besitzer-Filter.
 */
export type EventKind = "auto_assigned" | "foreign_tonie" | "reassigned";

export interface OwnershipEvent {
    id: number;
    kind: EventKind;
    tonieUid: string;
    boxId: string | null;
    tonieOwnerId: number | null;
    tonieOwnerName: string | null;
    boxOwnerId: number | null;
    boxOwnerName: string | null;
    actorUserId: number | null;
    occurrences: number;
    firstAt: string;
    lastAt: string;
    acknowledgedAt: string | null;
}

interface EventRow {
    id: number;
    kind: EventKind;
    tonie_uid: string;
    box_id: string | null;
    tonie_owner_id: number | null;
    tonie_owner_name: string | null;
    box_owner_id: number | null;
    box_owner_name: string | null;
    actor_user_id: number | null;
    occurrences: number;
    first_at: string;
    last_at: string;
    acknowledged_at: string | null;
}

const toEvent = (row: EventRow): OwnershipEvent => ({
    id: row.id,
    kind: row.kind,
    tonieUid: row.tonie_uid,
    boxId: row.box_id,
    tonieOwnerId: row.tonie_owner_id,
    tonieOwnerName: row.tonie_owner_name,
    boxOwnerId: row.box_owner_id,
    boxOwnerName: row.box_owner_name,
    actorUserId: row.actor_user_id,
    occurrences: row.occurrences,
    firstAt: row.first_at,
    lastAt: row.last_at,
    acknowledgedAt: row.acknowledged_at,
});

export interface RecordEventInput {
    kind: EventKind;
    tonieUid: string;
    boxId?: string | null;
    tonieOwner?: { id: number; name: string } | null;
    boxOwner?: { id: number; name: string } | null;
    actorUserId?: number | null;
}

export interface ListEventsFilter {
    /** Nur Ereignisse, die diesen Besitzer betreffen (als Tonie- oder Box-Besitzer). */
    ownerId?: number;
    openOnly?: boolean;
    limit?: number;
}

export const eventsRepo = {
    /**
     * Protokolliert ein Ereignis.
     *
     * Reason: ein Kind stellt denselben fremden Tonie gern zehnmal hintereinander
     * auf dieselbe Box. Statt zehn Hinweisen zaehlt ein offener Eintrag gleicher
     * Art (Tonie + Box) hoch.
     */
    record(input: RecordEventInput, db: Database = getDb()): OwnershipEvent {
        const stamp = new Date().toISOString();
        if (input.kind === "foreign_tonie") {
            const open = db
                .query(
                    `SELECT id FROM ownership_events
                     WHERE kind = 'foreign_tonie' AND tonie_uid = ? AND box_id IS ? AND acknowledged_at IS NULL
                     ORDER BY id DESC LIMIT 1`
                )
                .get(input.tonieUid, input.boxId ?? null) as { id: number } | null;
            if (open !== null) {
                const row = db
                    .query(
                        `UPDATE ownership_events SET occurrences = occurrences + 1, last_at = ?
                         WHERE id = ? RETURNING *`
                    )
                    .get(stamp, open.id) as EventRow;
                return toEvent(row);
            }
        }
        const row = db
            .query(
                `INSERT INTO ownership_events (kind, tonie_uid, box_id, tonie_owner_id, tonie_owner_name,
                     box_owner_id, box_owner_name, actor_user_id, first_at, last_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                input.kind,
                input.tonieUid,
                input.boxId ?? null,
                input.tonieOwner?.id ?? null,
                input.tonieOwner?.name ?? null,
                input.boxOwner?.id ?? null,
                input.boxOwner?.name ?? null,
                input.actorUserId ?? null,
                stamp,
                stamp
            ) as EventRow;
        return toEvent(row);
    },

    list(filter: ListEventsFilter = {}, db: Database = getDb()): OwnershipEvent[] {
        const where: string[] = [];
        const values: (number | string)[] = [];
        if (filter.ownerId !== undefined) {
            where.push("(tonie_owner_id = ? OR box_owner_id = ?)");
            values.push(filter.ownerId, filter.ownerId);
        }
        if (filter.openOnly) where.push("acknowledged_at IS NULL");
        values.push(filter.limit ?? 100);
        const rows = db
            .query(
                `SELECT * FROM ownership_events ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY last_at DESC, id DESC LIMIT ?`
            )
            .all(...values) as EventRow[];
        return rows.map(toEvent);
    },

    get(id: number, db: Database = getDb()): OwnershipEvent | null {
        const row = db.query("SELECT * FROM ownership_events WHERE id = ?").get(id) as EventRow | null;
        return row === null ? null : toEvent(row);
    },

    acknowledge(id: number, db: Database = getDb()): OwnershipEvent | null {
        const row = db
            .query(
                "UPDATE ownership_events SET acknowledged_at = COALESCE(acknowledged_at, ?) WHERE id = ? RETURNING *"
            )
            .get(new Date().toISOString(), id) as EventRow | null;
        return row === null ? null : toEvent(row);
    },
};
