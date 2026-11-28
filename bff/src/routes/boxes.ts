/**
 * Boxes and ownership notices (ADR 0002).
 *
 *   GET  /api/v2/boxes                       The core's boxes + owner + last seen Tonie
 *   PUT  /api/v2/boxes/:id/owner             { ownerId | null } - admin only
 *   POST /api/v2/boxes/poll                  Check now instead of waiting for the interval - admin only
 *   GET  /api/v2/ownership-events?open=1     Notices (users: only their own)
 *   POST /api/v2/ownership-events/:id/ack    Acknowledge a notice
 *   POST /api/v2/ownership-events/:id/transfer
 *        Foreign Tonie: hand it over to the box owner - admin or the previous
 *        owner themselves; the box owner alone may not (see below)
 */

import { Hono } from "hono";
import { z } from "zod";
import { boxesRepo } from "../db/boxes-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { eventsRepo } from "../db/events-repo.ts";
import { coreClient } from "../lib/core-client.ts";
import { pollOnce } from "../lib/box-watcher.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { conflict, notFound } from "../lib/http-errors.ts";
import { getDb } from "../db/database.ts";
import { currentUser, forbidden, isAdmin, type AppEnv } from "../auth/session.ts";

const assignSchema = z.object({
    ownerId: z.number().int().positive().nullable(),
});

export const boxesRoutes = new Hono<AppEnv>();

boxesRoutes.get("/boxes", async (c) => {
    const user = currentUser(c);
    const owners = new Map(boxesRepo.listOwners().map((entry) => [entry.boxId, entry]));
    const boxes = (await coreClient.getBoxes()).map((box) => {
        const owner = owners.get(box.ID) ?? null;
        const state = boxesRepo.getState(box.ID);
        return {
            id: box.ID,
            name: box.boxName,
            commonName: box.commonName,
            model: box.boxModel,
            owner: owner === null ? null : { id: owner.ownerId, name: owner.ownerName, color: owner.color },
            lastRuid: state?.lastRuid ?? null,
            lastRuidTime: state?.lastRuidTime ?? null,
        };
    });
    const visible = isAdmin(user) ? boxes : boxes.filter((box) => box.owner?.id === user.ownerId);
    return c.json({ boxes: visible });
});

boxesRoutes.put("/boxes/:id/owner", async (c) => {
    const boxId = c.req.param("id");
    const input = await parseBody(c, assignSchema);
    if (input.ownerId !== null && ownersRepo.get(input.ownerId) === null) {
        throw notFound(`No owner ${input.ownerId}.`);
    }
    // Reason: as with figures - ownership of a box the core doesn't know
    // would be a dead record.
    const known = (await coreClient.getBoxes()).some((box) => box.ID === boxId);
    if (!known) throw notFound(`The core knows no box '${boxId}'.`);

    const owner = boxesRepo.setOwner(boxId, input.ownerId);
    return c.json({
        boxId,
        owner: owner === null ? null : { id: owner.ownerId, name: owner.ownerName, color: owner.color },
    });
});

boxesRoutes.post("/boxes/poll", async (c) => c.json({ results: await pollOnce() }));

boxesRoutes.get("/ownership-events", (c) => {
    const user = currentUser(c);
    const openOnly = c.req.query("open") === "1" || c.req.query("open") === "true";
    const events = eventsRepo.list({ openOnly, ownerId: isAdmin(user) ? undefined : user.ownerId });
    return c.json({ events });
});

boxesRoutes.post("/ownership-events/:id/ack", (c) => {
    const user = currentUser(c);
    const id = parseIdParam(c.req.param("id"), "event ID");
    const event = eventsRepo.get(id);
    if (event === null) throw notFound(`No event ${id}.`);
    const involved = event.tonieOwnerId === user.ownerId || event.boxOwnerId === user.ownerId;
    if (!isAdmin(user) && !involved) throw forbidden("This notice does not concern you.");
    return c.json(eventsRepo.acknowledge(id));
});

boxesRoutes.post("/ownership-events/:id/transfer", (c) => {
    const user = currentUser(c);
    const id = parseIdParam(c.req.param("id"), "event ID");
    const result = getDb().transaction(() => {
        const event = eventsRepo.get(id);
        if (event === null) throw notFound(`No event ${id}.`);
        if (event.kind !== "foreign_tonie" || event.boxOwnerId === null) {
            throw conflict("Only a foreign Tonie on a box can be handed over.");
        }
        const current = ownersRepo.getForTonie(event.tonieUid);
        // Reason: between the notice and the click an admin may already have
        // reassigned it - then "hand over" would be a change nobody actually saw.
        if (current === null || current.id !== event.tonieOwnerId) {
            throw conflict("The Tonie has a different owner by now.");
        }
        // Reason: only the previous owner hands over. If the box owner could take
        // over, anyone could claim any borrowed Tonie just by placing it on their box.
        if (!isAdmin(user) && current.id !== user.ownerId) {
            throw forbidden("Only the previous owner or an admin can hand it over.");
        }
        const owner = ownersRepo.setForTonie(event.tonieUid, event.boxOwnerId);
        eventsRepo.record({
            kind: "reassigned",
            tonieUid: event.tonieUid,
            tonieOwner: owner === null ? null : { id: owner.id, name: owner.name },
            boxOwner: { id: current.id, name: current.name },
            actorUserId: user.id,
        });
        eventsRepo.acknowledge(id);
        return { tonieUid: event.tonieUid, owner };
    })();
    return c.json(result);
});
