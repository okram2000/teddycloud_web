/**
 * Permission table for the BFF's own routes (/api/v2/*), ADR 0002.
 *
 * Deliberately a pure function over method + path instead of scattered checks in
 * every handler: that way who may do what is stated in one place, and the table
 * can be fully tested without a server. Anything that only needs *filtering*
 * (lists a user sees a smaller version of) is handled by the handlers themselves.
 */

import type { MiddlewareHandler } from "hono";
import type { User } from "../db/users-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { libraryFilesRepo } from "../db/library-files-repo.ts";
import { normalizeLibraryPath } from "../lib/library-path.ts";
import { forbidden, unauthorized, type AppEnv } from "./session.ts";

export type PolicyDecision = { allow: true } | { allow: false; status: 401 | 403; reason: string };

const ALLOW: PolicyDecision = { allow: true };
const deny = (status: 401 | 403, reason: string): PolicyDecision => ({ allow: false, status, reason });

/** Reachable without login. forward handles the session itself. */
const PUBLIC: [string, RegExp][] = [
    ["POST", /^\/auth\/login$/],
    ["GET", /^\/auth\/forward$/],
];

const ANY = "*";
const WRITE = "WRITE";

/** Admins only. WRITE = everything except GET/HEAD. */
const ADMIN_ONLY: [string, RegExp][] = [
    [ANY, /^\/users(\/.*)?$/],
    [WRITE, /^\/owners(\/.*)?$/],
    ["PUT", /^\/tonies\/[^/]+\/owner$/],
    ["DELETE", /^\/tonies\/[^/]+\/owner$/],
    ["PUT", /^\/tonies\/[^/]+\/shares$/],
    ["PATCH", /^\/categories\/[^/]+$/],
    ["DELETE", /^\/categories\/[^/]+$/],
    [WRITE, /^\/custom-tonies(:batch|\/.*)?$/],
    [WRITE, /^\/custom-images(\/.*)?$/],
    // The catalog applies to everyone - admin only. Exceptions: the image of one's
    // own figure (/catalog/tonies/:ruid, ownership checked below) and the image
    // upload for it (/catalog/images, the route checks the target).
    [ANY, /^\/catalog(?!\/tonies\/[^/]+$|\/images$)(\/.*)?$/],
    // Exception: settings of one's own box (box-settings.ts checks ownership).
    [WRITE, /^\/boxes(?!\/[^/]+\/settings$)(\/.*)?$/],
    // Library: assigning an owner and the audit log are admin only (ADR 0003).
    ["PUT", /^\/library\/file\/owner$/],
    [ANY, /^\/audit$/],
];

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

const matches = (rule: string, method: string): boolean =>
    rule === ANY || rule === method || (rule === WRITE && !isRead(method));

/** RUID from /tonies/:uid/... - raw, the handlers validate the format. */
const TONIE_SCOPED = /^\/tonies\/([^/]+)(\/.*)?$/;
const CATALOG_TONIE = /^\/catalog\/tonies\/([^/]+)$/;
const OWNER_SCOPED = /^\/owners\/(\d+)\/tonies$/;

/** All owners of a figure (primary and co-owners) - swappable for tests. */
export type TonieOwnerLookup = (ruid: string) => number[];
/** Owner of a library file (normalized path), or null. */
export type LibraryOwnerLookup = (path: string) => number | null;

const defaultLookup: TonieOwnerLookup = (ruid) => ownersRepo.ownerIdsForTonie(ruid);
const defaultLibraryLookup: LibraryOwnerLookup = (path) => libraryFilesRepo.ownerOf(path);

/**
 * Decides on a request to the BFF.
 *
 * @param method HTTP method (uppercase).
 * @param path Path **below** /api/v2, e.g. "/tonies/<ruid>/notes".
 * @param user Logged-in user, or null.
 * @param lookup Owners of a figure (primary and co-owners).
 * @param query Query of the request (library path when deleting).
 * @param libraryLookup Owner of a library file.
 */
export const bffDecision = (
    method: string,
    path: string,
    user: User | null,
    lookup: TonieOwnerLookup = defaultLookup,
    query: URLSearchParams = new URLSearchParams(),
    libraryLookup: LibraryOwnerLookup = defaultLibraryLookup
): PolicyDecision => {
    if (method === "OPTIONS") return ALLOW;
    if (PUBLIC.some(([m, re]) => m === method && re.test(path))) return ALLOW;
    if (user === null) return deny(401, "Please log in first.");
    if (user.role === "admin") return ALLOW;

    if (ADMIN_ONLY.some(([m, re]) => matches(m, method) && re.test(path))) {
        return deny(403, "Admins only.");
    }

    const tonie = TONIE_SCOPED.exec(path) ?? CATALOG_TONIE.exec(path);
    if (tonie !== null) {
        const ruid = decodeURIComponent(tonie[1] ?? "").trim().toLowerCase();
        if (!lookup(ruid).includes(user.ownerId)) {
            return deny(403, "This figure does not belong to you.");
        }
    }

    // Deleting own uploads: owner only (ADR 0003). Existing files without an entry = admin only.
    if (method === "DELETE" && path === "/library/file") {
        const file = normalizeLibraryPath(query.get("path") ?? "");
        if (file === null || libraryLookup(file) !== user.ownerId) {
            return deny(403, "You did not upload this file.");
        }
    }

    const owner = OWNER_SCOPED.exec(path);
    if (owner !== null && Number(owner[1]) !== user.ownerId) {
        return deny(403, "Only your own figures.");
    }

    return ALLOW;
};

/** Middleware for /api/v2/* based on bffDecision. */
export const bffPolicy: MiddlewareHandler<AppEnv> = async (c, next) => {
    const path = c.req.path.replace(/^\/api\/v2/, "") || "/";
    const decision = bffDecision(c.req.method, path, c.get("user"), defaultLookup, new URL(c.req.url).searchParams);
    if (!decision.allow) {
        throw decision.status === 401 ? unauthorized() : forbidden(decision.reason);
    }
    await next();
};
