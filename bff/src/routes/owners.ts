/**
 * Owners and their assignment to figures.
 *
 * Since ADR 0002 with permissions: only admins write and reassign
 * (auth/bff-policy.ts); a user only sees themselves and their figures.
 *
 *   /api/v2/owners                       Management
 *   /api/v2/owners/assignments           All assignments for the overview
 *   /api/v2/owners/:id/tonies            Filter "whose Tonies"
 *   /api/v2/tonies/:uid/owner            Display and assignment on the figure
 *   /api/v2/tonies/:uid/shares           Co-owners (shared Tonies, schema v6)
 *
 * Deliberately structured in parallel to routes/categories.ts. A figure has at most
 * *one* primary owner (scalar PUT); co-owners are added as a list and may do the
 * same on the figure as the primary owner. Only the admin may share.
 */

import { Hono } from "hono";
import { z } from "zod";
import { ownersRepo, DuplicateOwnerError } from "../db/owners-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { conflict, notFound } from "../lib/http-errors.ts";
import { OwnerHasAccountError } from "../db/owners-repo.ts";
import { eventsRepo } from "../db/events-repo.ts";
import { currentUser, isAdmin, type AppEnv } from "../auth/session.ts";

/** Colors arrive as hex from the Ant Design picker; null = no color. */
const colorSchema = z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be #rrggbb")
    .nullable();

const createSchema = z.object({
    name: z.string().trim().min(1, "Name must not be empty").max(64),
    color: colorSchema.optional().default(null),
});

const updateSchema = z
    .object({
        name: z.string().trim().min(1).max(64).optional(),
        color: colorSchema.optional(),
    })
    .refine((value) => value.name !== undefined || value.color !== undefined, {
        message: "At least one field must be changed",
    });

const assignSchema = z.object({
    /** null removes the assignment - "belongs to nobody" is a valid state. */
    ownerId: z.number().int().positive().nullable(),
});

export const ownersRoutes = new Hono<AppEnv>();

/* ---------- Management ---------- */

ownersRoutes.get("/owners", (c) => {
    const user = currentUser(c);
    const owners = ownersRepo.list();
    return c.json({ owners: isAdmin(user) ? owners : owners.filter((owner) => owner.id === user.ownerId) });
});

// Reason: registered before "/owners/:id" so that 'assignments' is not
// interpreted as an ID.
ownersRoutes.get("/owners/assignments", (c) => {
    const user = currentUser(c);
    return c.json({ assignments: ownersRepo.listAssignments(undefined, isAdmin(user) ? undefined : user.ownerId) });
});

ownersRoutes.post("/owners", async (c) => {
    const input = await parseBody(c, createSchema);
    try {
        return c.json(ownersRepo.create(input.name, input.color), 201);
    } catch (err) {
        if (err instanceof DuplicateOwnerError) throw conflict(err.message);
        throw err;
    }
});

ownersRoutes.patch("/owners/:id", async (c) => {
    const id = parseIdParam(c.req.param("id"), "owner ID");
    const input = await parseBody(c, updateSchema);
    try {
        const updated = ownersRepo.update(id, input);
        if (updated === null) throw notFound(`No owner ${id}.`);
        return c.json(updated);
    } catch (err) {
        if (err instanceof DuplicateOwnerError) throw conflict(err.message);
        throw err;
    }
});

ownersRoutes.delete("/owners/:id", (c) => {
    const id = parseIdParam(c.req.param("id"), "owner ID");
    try {
        if (!ownersRepo.remove(id)) throw notFound(`No owner ${id}.`);
    } catch (err) {
        if (err instanceof OwnerHasAccountError) throw conflict(err.message);
        throw err;
    }
    return c.body(null, 204);
});

ownersRoutes.get("/owners/:id/tonies", (c) => {
    const id = parseIdParam(c.req.param("id"), "owner ID");
    if (ownersRepo.get(id) === null) throw notFound(`No owner ${id}.`);
    return c.json({ ownerId: id, tonieUids: ownersRepo.listToniesForOwner(id) });
});

/* ---------- Assignment ---------- */

ownersRoutes.get("/tonies/:uid/owner", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, owner: ownersRepo.getForTonie(ruid) });
});

ownersRoutes.put("/tonies/:uid/owner", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, assignSchema);

    if (input.ownerId !== null && ownersRepo.get(input.ownerId) === null) {
        throw notFound(`No owner ${input.ownerId}.`);
    }
    // Reason: as with categories - an assignment to a figure the core doesn't
    // know would be a dead record.
    await assertTonieExists(ruid);

    const previous = ownersRepo.getForTonie(ruid);
    const owner = ownersRepo.setForTonie(ruid, input.ownerId);
    // Reason: reassigning is the admin's way to handle "X's Tonie was on Y's
    // box" - it is logged so it stays traceable who did it.
    if (previous !== null && previous.id !== owner?.id) {
        eventsRepo.record({
            kind: "reassigned",
            tonieUid: ruid,
            tonieOwner: owner === null ? null : { id: owner.id, name: owner.name },
            boxOwner: { id: previous.id, name: previous.name },
            actorUserId: currentUser(c).id,
        });
    }
    return c.json({ tonieUid: ruid, owner });
});

ownersRoutes.delete("/tonies/:uid/owner", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    if (!ownersRepo.clearForTonie(ruid)) throw notFound(`Figure '${ruid}' has no owner.`);
    return c.body(null, 204);
});

const sharesSchema = z.object({
    ownerIds: z.array(z.number().int().positive()).max(50),
});

ownersRoutes.get("/tonies/:uid/shares", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, owner: ownersRepo.getForTonie(ruid), shares: ownersRepo.listSharesForTonie(ruid) });
});

ownersRoutes.put("/tonies/:uid/shares", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, sharesSchema);
    for (const id of input.ownerIds) {
        if (ownersRepo.get(id) === null) throw notFound(`No owner ${id}.`);
    }
    if (ownersRepo.getForTonie(ruid) === null && input.ownerIds.length > 0) {
        throw conflict("Assign an owner first, then share.");
    }
    return c.json({ tonieUid: ruid, owner: ownersRepo.getForTonie(ruid), shares: ownersRepo.setSharesForTonie(ruid, input.ownerIds) });
});
