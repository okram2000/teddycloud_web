/**
 * Anzeigenamen von Figuren, unabhaengig vom Modell (Fallback = Modellname).
 *
 *   GET /api/v2/tonie-names          Alle Namen (Benutzer: nur eigene Figuren)
 *   GET /api/v2/tonies/:uid/name     Name einer Figur oder null
 *   PUT /api/v2/tonies/:uid/name     { name } - leer = Name entfernen
 *
 * Rechte: Admin und Besitzer der Figur (bff-policy.ts, /tonies/:uid/...).
 */

import { Hono } from "hono";
import { z } from "zod";
import { tonieNamesRepo } from "../db/tonie-names-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody } from "../lib/validate.ts";
import { currentUser, isAdmin, type AppEnv } from "../auth/session.ts";

const nameSchema = z.object({
    name: z.string().trim().max(80, "Hoechstens 80 Zeichen."),
});

export const tonieNamesRoutes = new Hono<AppEnv>();

tonieNamesRoutes.get("/tonie-names", (c) => {
    const user = currentUser(c);
    return c.json({ names: tonieNamesRepo.list(isAdmin(user) ? undefined : user.ownerId) });
});

tonieNamesRoutes.get("/tonies/:uid/name", (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    return c.json({ tonieUid: ruid, name: tonieNamesRepo.get(ruid)?.name ?? null });
});

tonieNamesRoutes.put("/tonies/:uid/name", async (c) => {
    const ruid = normalizeRuid(c.req.param("uid"));
    const input = await parseBody(c, nameSchema);
    await assertTonieExists(ruid);
    const saved = tonieNamesRepo.set(ruid, input.name, currentUser(c).id);
    return c.json({ tonieUid: ruid, name: saved?.name ?? null });
});
