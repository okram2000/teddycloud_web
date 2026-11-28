/**
 * Assignment rule "tonie placed on box" (ADR 0002, decision 3).
 *
 * - Tonie without owner, box with owner   -> tonie now belongs to the box owner.
 * - Tonie already belongs to someone else -> do not reassign, only log a notice.
 * - Tonie belongs to the box owner        -> nothing to do.
 * - Box without owner                     -> nothing to do.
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
 * Applies the rule for a placed tonie.
 *
 * @param boxId Overlay ID of the box.
 * @param ruid Canonical RUID (16 hex chars, lowercase).
 */
export const handlePlacement = (boxId: string, ruid: string): PlacementOutcome => {
    const db = getDb();
    // Reason: read and assign in one transaction - otherwise a concurrent
    // admin reassignment could land between the check and the write.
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
        // A co-owner (shared tonie) counts as the owner - no notice.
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
