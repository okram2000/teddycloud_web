/**
 * Own library files (ADR 0003).
 *
 *   GET    /api/v2/library/files?dir=/folder        Owner entries in the directory
 *   GET    /api/v2/library/file/usage?path=/a.taf   who owns it, which Tonies play it
 *   DELETE /api/v2/library/file?path=/a.taf[&unassign=1]
 *   PUT    /api/v2/library/file/owner?path=/a.taf   { ownerId: number | null }   admin only
 *   GET    /api/v2/audit?limit=100                                              admin only
 *
 * Permissions: bff-policy.ts already checks the owner before the handler; here it
 * is checked once more (defense in depth). Users only see their own entries,
 * and other users' Tonies only as a count.
 */

import { Hono, type Context } from "hono";
import { z } from "zod";
import { currentUser, forbidden, isAdmin, type AppEnv } from "../auth/session.ts";
import { libraryFilesRepo } from "../db/library-files-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { auditRepo } from "../db/audit-repo.ts";
import { normalizeLibraryPath, baseName } from "../lib/library-path.ts";
import { deleteLibraryFile, fileExists, findUsages, foreignUsages, ownsFile } from "../lib/library-files.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, notFound } from "../lib/http-errors.ts";

const queryPath = (c: Context<AppEnv>, key = "path"): string => {
    const path = normalizeLibraryPath(c.req.query(key) ?? "");
    if (path === null) throw badRequest("Invalid path.");
    return path;
};

const ownerSchema = z.object({ ownerId: z.number().int().positive().nullable() }).strict();

export const libraryFilesRoutes = new Hono<AppEnv>();

libraryFilesRoutes.get("/library/files", (c) => {
    const user = currentUser(c);
    const raw = c.req.query("dir") ?? "/";
    const dir = raw.split("/").every((segment) => segment === "") ? "/" : normalizeLibraryPath(raw);
    if (dir === null) throw badRequest("Invalid directory.");
    const files = libraryFilesRepo.listInDir(dir, isAdmin(user) ? undefined : user.ownerId);
    return c.json({
        dir,
        files: files.map((file) => ({
            path: file.path,
            name: baseName(file.path),
            ownerId: file.ownerId,
            ownerName: file.ownerName,
            mine: file.ownerId === user.ownerId,
            via: file.via,
            createdAt: file.createdAt,
        })),
    });
});

libraryFilesRoutes.get("/library/file/usage", async (c) => {
    const user = currentUser(c);
    const path = queryPath(c);
    if (!(await fileExists(path))) throw notFound(`No file ${path} in the library.`);
    const owner = libraryFilesRepo.get(path);
    const usages = await findUsages(path);
    const foreign = foreignUsages(user, usages);
    const mayDelete = ownsFile(user, path);
    return c.json({
        path,
        owner: owner === null ? null : { id: owner.ownerId, name: owner.ownerName },
        canDelete: mayDelete && foreign.length === 0,
        reason: !mayDelete ? "not_owner" : foreign.length > 0 ? "used_by_foreign" : null,
        tonies: usages
            .filter((usage) => !foreign.includes(usage))
            .map(({ ruid, name }) => ({ ruid, name })),
        foreignCount: foreign.length,
    });
});

libraryFilesRoutes.delete("/library/file", async (c) => {
    const user = currentUser(c);
    const path = queryPath(c);
    if (!ownsFile(user, path)) throw forbidden("You did not upload this file.");
    const unassign = c.req.query("unassign") === "1" || c.req.query("unassign") === "true";
    const unassigned = await deleteLibraryFile(user, path, unassign);
    return c.json({ path, unassigned });
});

libraryFilesRoutes.put("/library/file/owner", async (c) => {
    const user = currentUser(c);
    const path = queryPath(c);
    const { ownerId } = await parseBody(c, ownerSchema);
    if (!(await fileExists(path))) throw notFound(`No file ${path} in the library.`);
    if (ownerId === null) {
        libraryFilesRepo.remove(path);
    } else {
        if (ownersRepo.get(ownerId) === null) throw notFound(`No owner ${ownerId}.`);
        libraryFilesRepo.record(path, ownerId, null, "admin");
    }
    auditRepo.log(user, "library.owner", path, { ownerId });
    const owner = libraryFilesRepo.get(path);
    return c.json({ path, owner: owner === null ? null : { id: owner.ownerId, name: owner.ownerName } });
});

libraryFilesRoutes.get("/audit", (c) => {
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "100", 10) || 100, 1), 1000);
    return c.json({ entries: auditRepo.list(limit) });
});
