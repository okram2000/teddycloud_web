/**
 * Boxen und Besitz-Hinweise (ADR 0002).
 *
 *   GET  /api/v2/boxes                       Boxen des Cores + Besitzer + zuletzt gesehener Tonie
 *   PUT  /api/v2/boxes/:id/owner             { ownerId | null } - nur Admin
 *   POST /api/v2/boxes/poll                  Sofort pruefen statt auf das Intervall warten - nur Admin
 *   GET  /api/v2/ownership-events?open=1     Hinweise (Benutzer: nur die eigenen)
 *   POST /api/v2/ownership-events/:id/ack    Hinweis bestaetigen
 *   POST /api/v2/ownership-events/:id/transfer
 *        Fremder Tonie: an den Box-Besitzer abgeben - Admin oder der bisherige
 *        Besitzer selbst; der Box-Besitzer allein darf es nicht (siehe unten)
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
        throw notFound(`Keinen Besitzer ${input.ownerId}.`);
    }
    // Reason: wie bei Figuren - Besitz an einer Box, die der Core nicht kennt,
    // waere eine Karteileiche.
    const known = (await coreClient.getBoxes()).some((box) => box.ID === boxId);
    if (!known) throw notFound(`Der Core kennt keine Box '${boxId}'.`);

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
    const id = parseIdParam(c.req.param("id"), "Ereignis-ID");
    const event = eventsRepo.get(id);
    if (event === null) throw notFound(`Kein Ereignis ${id}.`);
    const involved = event.tonieOwnerId === user.ownerId || event.boxOwnerId === user.ownerId;
    if (!isAdmin(user) && !involved) throw forbidden("Dieser Hinweis betrifft dich nicht.");
    return c.json(eventsRepo.acknowledge(id));
});

boxesRoutes.post("/ownership-events/:id/transfer", (c) => {
    const user = currentUser(c);
    const id = parseIdParam(c.req.param("id"), "Ereignis-ID");
    const result = getDb().transaction(() => {
        const event = eventsRepo.get(id);
        if (event === null) throw notFound(`Kein Ereignis ${id}.`);
        if (event.kind !== "foreign_tonie" || event.boxOwnerId === null) {
            throw conflict("Nur ein fremder Tonie auf einer Box kann abgegeben werden.");
        }
        const current = ownersRepo.getForTonie(event.tonieUid);
        // Reason: zwischen Meldung und Klick kann ein Admin schon umgehaengt
        // haben - dann waere "abgeben" ein Wechsel, den niemand so gesehen hat.
        if (current === null || current.id !== event.tonieOwnerId) {
            throw conflict("Der Tonie hat inzwischen einen anderen Besitzer.");
        }
        // Reason: nur der bisherige Besitzer gibt ab. Duerfte der Box-Besitzer
        // uebernehmen, koennte man jeden geliehenen Tonie durch Auflegen an sich ziehen.
        if (!isAdmin(user) && current.id !== user.ownerId) {
            throw forbidden("Abgeben kann nur der bisherige Besitzer oder ein Admin.");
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
