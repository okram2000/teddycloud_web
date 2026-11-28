/**
 * Display names of figures, independent of the model (fallback = model name).
 *
 *   GET /api/v2/tonie-names          All names (users: only their own figures)
 *   GET /api/v2/tonies/:uid/name     Name of a figure, or null
 *   PUT /api/v2/tonies/:uid/name     { name } - empty = remove the name
 *
 * Permissions: admin and owner of the figure (bff-policy.ts, /tonies/:uid/...).
 */

import { Hono } from "hono";
import { z } from "zod";
import { tonieNamesRepo } from "../db/tonie-names-repo.ts";
import { normalizeRuid, assertTonieExists } from "../lib/tonie-uid.ts";
import { parseBody } from "../lib/validate.ts";
import { currentUser, isAdmin, type AppEnv } from "../auth/session.ts";

const nameSchema = z.object({
    name: z.string().trim().max(80, "At most 80 characters."),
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
