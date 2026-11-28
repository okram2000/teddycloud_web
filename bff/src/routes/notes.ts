/**
 * Notizen an Figuren: /api/v2/tonies/:uid/notes
 *
 * Die Daten liegen ausschliesslich in der BFF-eigenen SQLite (Leitplanke 1) -
 * der C-Core hat dafuer kein Feld und erfaehrt davon nichts.
 */

import { Hono } from "hono";
import { z } from "zod";
import { notesRepo } from "../db/notes-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { notFound } from "../lib/http-errors.ts";

const bodySchema = z.object({
    body: z.string().trim().min(1, "Eine leere Notiz ergibt keinen Sinn.").max(10_000),
});

export const notesRoutes = new Hono();

notesRoutes.get("/tonies/:uid/notes", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, notes: notesRepo.listByTonie(ruid) });
});

notesRoutes.post("/tonies/:uid/notes", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, bodySchema);
    // Reason: erst anlegen, wenn der Core die Figur kennt - sonst sammeln sich
    // Notizen zu Tippfehlern an.
    await assertTonieExists(ruid);
    return c.json(notesRepo.create(ruid, input.body), 201);
});

notesRoutes.patch("/tonies/:uid/notes/:noteId", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const noteId = parseIdParam(c.req.param("noteId"), "Notiz-ID");
    const input = await parseBody(c, bodySchema);

    const existing = notesRepo.get(noteId);
    if (existing === null || existing.tonieUid !== ruid) {
        throw notFound(`Keine Notiz ${noteId} an Figur '${ruid}'.`);
    }

    return c.json(notesRepo.update(noteId, input.body));
});

notesRoutes.delete("/tonies/:uid/notes/:noteId", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const noteId = parseIdParam(c.req.param("noteId"), "Notiz-ID");

    const existing = notesRepo.get(noteId);
    if (existing === null || existing.tonieUid !== ruid) {
        throw notFound(`Keine Notiz ${noteId} an Figur '${ruid}'.`);
    }

    notesRepo.remove(noteId);
    return c.body(null, 204);
});
