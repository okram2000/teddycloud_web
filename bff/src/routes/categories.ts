/**
 * Categories and their assignment to figures.
 *
 *   /api/v2/categories                       Management
 *   /api/v2/categories/:id/tonies            Filter for the overview
 *   /api/v2/tonies/:uid/categories           Chips on the detail page
 */

import { Hono } from "hono";
import { z } from "zod";
import { categoriesRepo, DuplicateCategoryError } from "../db/categories-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { conflict, notFound, badRequest } from "../lib/http-errors.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { currentUser, isAdmin } from "../auth/session.ts";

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
    categoryIds: z.array(z.number().int().positive()).max(64),
});

export const categoriesRoutes = new Hono();

/* ---------- Management ---------- */

categoriesRoutes.get("/categories", (c) => c.json({ categories: categoriesRepo.list() }));

categoriesRoutes.post("/categories", async (c) => {
    const input = await parseBody(c, createSchema);
    try {
        return c.json(categoriesRepo.create(input.name, input.color), 201);
    } catch (err) {
        if (err instanceof DuplicateCategoryError) throw conflict(err.message);
        throw err;
    }
});

categoriesRoutes.patch("/categories/:id", async (c) => {
    const id = parseIdParam(c.req.param("id"), "category ID");
    const input = await parseBody(c, updateSchema);
    try {
        const updated = categoriesRepo.update(id, input);
        if (updated === null) throw notFound(`No category ${id}.`);
        return c.json(updated);
    } catch (err) {
        if (err instanceof DuplicateCategoryError) throw conflict(err.message);
        throw err;
    }
});

categoriesRoutes.delete("/categories/:id", (c) => {
    const id = parseIdParam(c.req.param("id"), "category ID");
    if (!categoriesRepo.remove(id)) throw notFound(`No category ${id}.`);
    return c.body(null, 204);
});

categoriesRoutes.get("/categories/:id/tonies", (c) => {
    const id = parseIdParam(c.req.param("id"), "category ID");
    if (categoriesRepo.get(id) === null) throw notFound(`No category ${id}.`);
    const user = currentUser(c);
    const uids = categoriesRepo.listToniesForCategory(id);
    if (isAdmin(user)) return c.json({ categoryId: id, tonieUids: uids });
    // Reason: categories are global, their figures are not - a user only sees
    // their own figures in them.
    const own = new Set(ownersRepo.listToniesForOwner(user.ownerId));
    return c.json({ categoryId: id, tonieUids: uids.filter((uid) => own.has(uid)) });
});

/* ---------- Assignment ---------- */

categoriesRoutes.get("/tonies/:uid/categories", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, categories: categoriesRepo.listForTonie(ruid) });
});

categoriesRoutes.put("/tonies/:uid/categories", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, assignSchema);
    await assertTonieExists(ruid);

    // Reason: unknown IDs would surface as FK errors - better to check up front
    // and tell the frontend which ID does not exist.
    const unknown = input.categoryIds.filter((id) => categoriesRepo.get(id) === null);
    if (unknown.length > 0) {
        throw badRequest(`Unknown category IDs: ${unknown.join(", ")}`);
    }

    return c.json({ tonieUid: ruid, categories: categoriesRepo.setForTonie(ruid, input.categoryIds) });
});

categoriesRoutes.post("/tonies/:uid/categories/:categoryId", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const categoryId = parseIdParam(c.req.param("categoryId"), "category ID");
    if (categoriesRepo.get(categoryId) === null) throw notFound(`No category ${categoryId}.`);
    await assertTonieExists(ruid);

    categoriesRepo.assign(ruid, categoryId);
    return c.json({ tonieUid: ruid, categories: categoriesRepo.listForTonie(ruid) }, 201);
});

categoriesRoutes.delete("/tonies/:uid/categories/:categoryId", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const categoryId = parseIdParam(c.req.param("categoryId"), "category ID");
    if (!categoriesRepo.unassign(ruid, categoryId)) {
        throw notFound(`Figure '${ruid}' is not in category ${categoryId}.`);
    }
    return c.body(null, 204);
});
