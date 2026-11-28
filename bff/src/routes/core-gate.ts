/**
 * Protection of the raw core API (ADR 0002, decision 2).
 *
 *   GET /api/v2/auth/forward   Target of Caddy forward_auth for every core request
 *   GET /api/getTagIndex       like the core, but filtered by ownership
 *   GET /api/getBoxes          like the core, but filtered by box ownership
 *
 * The two filtered endpoints keep the core's path and response shape -
 * Caddy routes them to the BFF instead of the core; the frontend doesn't notice.
 */

import { Hono } from "hono";
import { coreDecision } from "../auth/core-policy.ts";
import { originAllowed } from "../auth/origin.ts";
import { currentUser, forbidden, isAdmin, unauthorized, type AppEnv } from "../auth/session.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { boxesRepo } from "../db/boxes-repo.ts";
import { coreClient } from "../lib/core-client.ts";
import { httpError } from "../lib/http-errors.ts";

const lookupTonieOwner = (ruid: string): number[] => ownersRepo.ownerIdsForTonie(ruid);
const lookupBoxOwner = (boxId: string): number | null =>
    boxesRepo.listOwners().find((entry) => entry.boxId.toUpperCase() === boxId.toUpperCase())?.ownerId ?? null;

export const coreGateRoutes = new Hono<AppEnv>();

coreGateRoutes.get("/api/v2/auth/forward", (c) => {
    const method = c.req.header("x-forwarded-method") ?? "";
    const uri = c.req.header("x-forwarded-uri") ?? "";
    if (method === "" || uri === "") {
        throw httpError(400, "bad_forward", "X-Forwarded-Method and X-Forwarded-Uri are missing.");
    }
    // Reason: Caddy passes the original headers through - including Origin. The
    // CSRF check here must use the *original* method, since the forward call
    // itself is always a GET.
    if (!originAllowed(method, c.req.header("origin"))) {
        throw httpError(403, "origin_rejected", "Request from foreign origin rejected.");
    }

    const user = c.get("user");
    const decision = coreDecision(method, uri, user, lookupTonieOwner, lookupBoxOwner);
    if (!decision.allow) {
        throw decision.status === 401 ? unauthorized() : forbidden(decision.reason);
    }
    if (user !== null) {
        c.header("X-Teddy-User", user.username);
        c.header("X-Teddy-Role", user.role);
    }
    return c.body(null, 200);
});

coreGateRoutes.get("/api/getTagIndex", async (c) => {
    const user = currentUser(c);
    const query = new URL(c.req.url).search;
    const body = await coreClient.getRawJson<{ tags?: { ruid?: string }[] }>(`/api/getTagIndex${query}`);
    if (isAdmin(user)) return c.json(body);

    // Only the admin sees unassigned figures and those of others.
    const own = new Set(ownersRepo.listToniesForOwner(user.ownerId));
    return c.json({ ...body, tags: (body.tags ?? []).filter((tag) => own.has((tag.ruid ?? "").toLowerCase())) });
});

coreGateRoutes.get("/api/getBoxes", async (c) => {
    const user = currentUser(c);
    const body = await coreClient.getRawJson<{ boxes?: { ID?: string }[] }>("/api/getBoxes");
    if (isAdmin(user)) return c.json(body);

    const own = new Set(
        boxesRepo
            .listOwners()
            .filter((entry) => entry.ownerId === user.ownerId)
            .map((entry) => entry.boxId)
    );
    return c.json({ ...body, boxes: (body.boxes ?? []).filter((box) => own.has(box.ID ?? "")) });
});
