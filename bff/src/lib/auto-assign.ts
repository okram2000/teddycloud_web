/**
 * Zuordnungsregel "Tonie auf Box" (ADR 0002, Entscheidung 3).
 *
 * - Tonie ohne Besitzer, Box mit Besitzer -> Tonie gehoert ab jetzt dem Box-Besitzer.
 * - Tonie gehoert schon jemand anderem   -> nichts umhaengen, nur Hinweis protokollieren.
 * - Tonie gehoert dem Box-Besitzer       -> nichts zu tun.
 * - Box ohne Besitzer                    -> nichts zu tun.
 */

import { getDb } from "../db/database.ts";
import { boxesRepo } from "../db/boxes-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { eventsRepo, type OwnershipEvent } from "../db/events-repo.ts";

export type PlacementOutcome =
    | { action: "assigned"; event: OwnershipEvent }
    | { action: "foreign"; event: OwnershipEvent }
    | { action: "already_own" }
    | { action: "box_unowned" };

/**
 * Wendet die Regel fuer einen aufgelegten Tonie an.
 *
 * @param boxId Overlay-ID der Box.
 * @param ruid Kanonische RUID (16 Hex, klein).
 */
export const handlePlacement = (boxId: string, ruid: string): PlacementOutcome => {
    const db = getDb();
    // Reason: Lesen und Zuordnen in einer Transaktion - sonst koennte ein
    // gleichzeitiges Admin-Umhaengen zwischen Pruefung und Schreiben landen.
    return db.transaction((): PlacementOutcome => {
        const boxOwner = boxesRepo.getOwner(boxId, db);
        if (boxOwner === null) return { action: "box_unowned" };

        const tonieOwner = ownersRepo.getForTonie(ruid, db);
        const box = { id: boxOwner.ownerId, name: boxOwner.ownerName };

        if (tonieOwner === null) {
            ownersRepo.setForTonie(ruid, boxOwner.ownerId, db);
            const event = eventsRepo.record(
                { kind: "auto_assigned", tonieUid: ruid, boxId, tonieOwner: box, boxOwner: box },
                db
            );
            return { action: "assigned", event };
        }
        // Mitbesitzer (geteilter Tonie) zaehlt wie der eigene - kein Hinweis.
        if (ownersRepo.ownerIdsForTonie(ruid, db).includes(boxOwner.ownerId)) return { action: "already_own" };

        const event = eventsRepo.record(
            {
                kind: "foreign_tonie",
                tonieUid: ruid,
                boxId,
                tonieOwner: { id: tonieOwner.id, name: tonieOwner.name },
                boxOwner: box,
            },
            db
        );
        return { action: "foreign", event };
    })();
};
