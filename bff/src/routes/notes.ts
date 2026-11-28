/**
 * Notes on figures: /api/v2/tonies/:uid/notes
 *
 * The data lives exclusively in the BFF's own SQLite (guardrail 1) -
 * the C core has no field for it and knows nothing about it.
 */

import { Hono } from "hono";
import { z } from "zod";
import { notesRepo } from "../db/notes-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { notFound } from "../lib/http-errors.ts";

const bodySchema = z.object({
    body: z.string().trim().min(1, "An empty note makes no sense.").max(10_000),
});

export const notesRoutes = new Hono();

notesRoutes.get("/tonies/:uid/notes", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, notes: notesRepo.listByTonie(ruid) });
});

notesRoutes.post("/tonies/:uid/notes", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, bodySchema);
    // Reason: only create once the core knows the figure - otherwise notes
    // for typos would pile up.
    await assertTonieExists(ruid);
    return c.json(notesRepo.create(ruid, input.body), 201);
});

notesRoutes.patch("/tonies/:uid/notes/:noteId", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const noteId = parseIdParam(c.req.param("noteId"), "note ID");
    const input = await parseBody(c, bodySchema);

    const existing = notesRepo.get(noteId);
    if (existing === null || existing.tonieUid !== ruid) {
        throw notFound(`No note ${noteId} on figure '${ruid}'.`);
    }

    return c.json(notesRepo.update(noteId, input.body));
});

notesRoutes.delete("/tonies/:uid/notes/:noteId", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const noteId = parseIdParam(c.req.param("noteId"), "note ID");

    const existing = notesRepo.get(noteId);
    if (existing === null || existing.tonieUid !== ruid) {
        throw notFound(`No note ${noteId} on figure '${ruid}'.`);
    }

    notesRepo.remove(noteId);
    return c.body(null, 204);
});
