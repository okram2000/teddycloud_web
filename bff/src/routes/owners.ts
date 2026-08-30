/**
 * Besitzer und ihre Zuordnung zu Figuren ("Multi-User light", ohne Login).
 *
 *   /api/v2/owners                       Verwaltung
 *   /api/v2/owners/assignments           Alle Zuordnungen fuer die Uebersicht
 *   /api/v2/owners/:id/tonies            Filter "wessen Tonies"
 *   /api/v2/tonies/:uid/owner            Anzeige und Zuweisung an der Figur
 *
 * Bewusst parallel zu routes/categories.ts aufgebaut - Unterschied ist nur die
 * Kardinalitaet: eine Figur hat hoechstens *einen* Besitzer, deshalb ein
 * skalares PUT statt einer Liste.
 */

import { Hono } from "hono";
import { z } from "zod";
import { ownersRepo, DuplicateOwnerError } from "../db/owners-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { conflict, notFound } from "../lib/http-errors.ts";

/** Farben kommen als Hex aus dem Ant-Design-Picker; null = keine Farbe. */
const colorSchema = z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Farbe muss #rrggbb sein")
    .nullable();

const createSchema = z.object({
    name: z.string().trim().min(1, "Name darf nicht leer sein").max(64),
    color: colorSchema.optional().default(null),
});

const updateSchema = z
    .object({
        name: z.string().trim().min(1).max(64).optional(),
        color: colorSchema.optional(),
    })
    .refine((value) => value.name !== undefined || value.color !== undefined, {
        message: "Es muss mindestens ein Feld geaendert werden",
    });

const assignSchema = z.object({
    /** null loest die Zuordnung - "gehoert niemandem" ist ein gueltiger Zustand. */
    ownerId: z.number().int().positive().nullable(),
});

export const ownersRoutes = new Hono();

/* ---------- Verwaltung ---------- */

ownersRoutes.get("/owners", (c) => c.json({ owners: ownersRepo.list() }));

// Reason: vor "/owners/:id" registriert, damit 'assignments' nicht als ID
// interpretiert wird.
ownersRoutes.get("/owners/assignments", (c) => c.json({ assignments: ownersRepo.listAssignments() }));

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
    const id = parseIdParam(c.req.param("id"), "Besitzer-ID");
    const input = await parseBody(c, updateSchema);
    try {
        const updated = ownersRepo.update(id, input);
        if (updated === null) throw notFound(`Keinen Besitzer ${id}.`);
        return c.json(updated);
    } catch (err) {
        if (err instanceof DuplicateOwnerError) throw conflict(err.message);
        throw err;
    }
});

ownersRoutes.delete("/owners/:id", (c) => {
    const id = parseIdParam(c.req.param("id"), "Besitzer-ID");
    if (!ownersRepo.remove(id)) throw notFound(`Keinen Besitzer ${id}.`);
    return c.body(null, 204);
});

ownersRoutes.get("/owners/:id/tonies", (c) => {
    const id = parseIdParam(c.req.param("id"), "Besitzer-ID");
    if (ownersRepo.get(id) === null) throw notFound(`Keinen Besitzer ${id}.`);
    return c.json({ ownerId: id, tonieUids: ownersRepo.listToniesForOwner(id) });
});

/* ---------- Zuordnung ---------- */

ownersRoutes.get("/tonies/:uid/owner", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, owner: ownersRepo.getForTonie(ruid) });
});

ownersRoutes.put("/tonies/:uid/owner", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, assignSchema);

    if (input.ownerId !== null && ownersRepo.get(input.ownerId) === null) {
        throw notFound(`Keinen Besitzer ${input.ownerId}.`);
    }
    // Reason: wie bei Kategorien - eine Zuordnung an eine Figur, die der Core
    // nicht kennt, waere eine Karteileiche.
    await assertTonieExists(ruid);

    return c.json({ tonieUid: ruid, owner: ownersRepo.setForTonie(ruid, input.ownerId) });
});

ownersRoutes.delete("/tonies/:uid/owner", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    if (!ownersRepo.clearForTonie(ruid)) throw notFound(`Figur '${ruid}' hat keinen Besitzer.`);
    return c.body(null, 204);
});
