/**
 * Uploads into the library via the BFF (ADR 0003).
 *
 *   POST /api/fileUpload   multipart, file name in the part header
 *   POST /api/pcmUpload    name/path in the query (encoder in the browser)
 *   POST /api/tafUpload    name/path in the query
 *   POST /api/fileEncode   target in the form body (encoder on the server)
 *   POST /api/fileMove     admin only, the owner entry moves along
 *
 * Caddy routes these paths to the BFF instead of the core - path and response
 * stay those of the core; the frontend doesn't notice. Reason: forward_auth sees
 * no body. Here, by contrast, the BFF knows the target name before the core
 * writes; it prevents a user from overwriting someone else's file, and after
 * success it records who owns the new file.
 * The permissions themselves stay in core-policy.ts (the same function as forward_auth).
 */

import { Hono, type Context } from "hono";
import { coreDecision } from "../auth/core-policy.ts";
import { currentUser, forbidden, isAdmin, type AppEnv } from "../auth/session.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { boxesRepo } from "../db/boxes-repo.ts";
import { libraryFilesRepo, type LibraryUploadVia } from "../db/library-files-repo.ts";
import { auditRepo } from "../db/audit-repo.ts";
import { coreClient } from "../lib/core-client.ts";
import { coreQueryGet, coreQueryString } from "../lib/core-query.ts";
import { normalizeLibraryPath } from "../lib/library-path.ts";
import { assertMayWrite } from "../lib/library-files.ts";
import { boundaryOf, MultipartError, openSingleFilePart } from "../lib/multipart-guard.ts";
import { badRequest, httpError } from "../lib/http-errors.ts";

/** Buffer sizes in the core (src/src/handler_api.c). */
const PATH_MAX_QUERY = 257;
const NAME_MAX_QUERY = 256;
const POST_BUFFER_SIZE = 32 * 1024;
const TARGET_MAX = 4096;

const lookupTonieOwner = (ruid: string): number[] => ownersRepo.ownerIdsForTonie(ruid);
const lookupBoxOwner = (boxId: string): number | null =>
    boxesRepo.listOwners().find((entry) => entry.boxId.toUpperCase() === boxId.toUpperCase())?.ownerId ?? null;

/** Read parameters the way the core does; the BFF rejects truncated values. */
const queryValue = (raw: string, key: string, max: number, fallback: string): string => {
    const found = coreQueryGet(raw, key, max);
    if (found === null) return fallback;
    if (found.truncated) throw badRequest(`Parameter '${key}' is too long or invalid.`);
    return found.value;
};

const libraryPath = (dir: string, name: string): string => {
    const path = normalizeLibraryPath(`${dir}/${name}`);
    if (path === null) throw badRequest("Invalid path.");
    return path;
};

/** Return the core's response 1:1 (text, status). */
const relay = (response: Response): Response =>
    new Response(response.body, {
        status: response.status,
        headers: { "Content-Type": response.headers.get("content-type") ?? "text/plain; charset=utf-8" },
    });

const forwardHeaders = (c: Context<AppEnv>): Record<string, string> => {
    const headers: Record<string, string> = {};
    for (const name of ["content-type", "content-length"]) {
        const value = c.req.header(name);
        if (value !== undefined) headers[name] = value;
    }
    return headers;
};

/**
 * Bun closes connections after 10 s without data (idleTimeout). After the upload
 * the core may encode for minutes before answering - so these requests get
 * no idle timeout (under Bun, c.env is the server).
 */
const keepAlive = (c: Context<AppEnv>): void => {
    (c.env as { timeout?: (request: Request, seconds: number) => void } | undefined)?.timeout?.(c.req.raw, 0);
};

export const libraryUploadRoutes = new Hono<AppEnv>();

const handleUpload = (via: Exclude<LibraryUploadVia, "admin">) => async (c: Context<AppEnv>) => {
    const user = currentUser(c);
    keepAlive(c);
    const url = new URL(c.req.url);
    const target = url.pathname + url.search;
    const raw = url.search.slice(1);
    const decision = coreDecision("POST", target, user, lookupTonieOwner, lookupBoxOwner);
    if (!decision.allow) throw forbidden(decision.reason);

    const inLibrary = coreQueryString(raw, "special", 16) === "library";
    const headers = forwardHeaders(c);
    // Admin outside the library (e.g. content) and admin file uploads (possibly
    // several files per request): plain pass-through as before, without an entry.
    if (isAdmin(user) && (!inLibrary || via === "upload")) {
        const body = via === "encode" ? await c.req.text() : c.req.raw.body;
        return relay(await coreClient.forward(target, { method: "POST", headers, body, duplex: "half" } as RequestInit));
    }

    let path: string;
    let body: RequestInit["body"];
    let guard: { readonly violation: string | null } | null = null;
    if (via === "encode") {
        if (Number(c.req.header("content-length") ?? 0) > POST_BUFFER_SIZE) throw httpError(413, "too_large", "Request too large.");
        const text = await c.req.text();
        const found = coreQueryGet(text, "target", TARGET_MAX);
        if (found === null || found.truncated) throw badRequest("Target is missing or invalid.");
        path = libraryPath("/", found.value);
        body = text;
    } else {
        const dir = queryValue(raw, "path", PATH_MAX_QUERY, "/");
        if (via === "upload") {
            const boundary = boundaryOf(c.req.header("content-type"));
            if (boundary === null || c.req.raw.body === null) throw badRequest("Upload without a multipart body.");
            try {
                const part = await openSingleFilePart(c.req.raw.body, boundary);
                if (part.filename.includes("/") || part.filename.includes("\\")) throw badRequest("Invalid file name.");
                path = libraryPath(dir, part.filename);
                body = part.stream;
                guard = part;
            } catch (err) {
                if (err instanceof MultipartError) throw badRequest(err.message);
                throw err;
            }
        } else {
            const name = queryValue(raw, "name", NAME_MAX_QUERY, via === "pcm" ? "unnamed" : "unnamed.taf");
            path = libraryPath(dir, name);
            body = c.req.raw.body;
        }
        await assertMayWrite(user, path);
    }

    let response: Response;
    try {
        response = await coreClient.forward(target, { method: "POST", headers, body, duplex: "half" } as RequestInit);
    } catch (err) {
        if (guard?.violation) {
            // Reason: the core may already have started writing the first file. It either
            // didn't exist before or belonged to the user (assertMayWrite) - clean up the rest.
            await coreClient.deleteLibraryFile(path).catch(() => undefined);
            libraryFilesRepo.remove(path);
            throw badRequest(guard.violation);
        }
        throw err;
    }
    if (response.ok) {
        if (isAdmin(user)) {
            // Reason: whatever the admin writes no longer belongs to anyone (only the admin deletes it).
            libraryFilesRepo.remove(path);
        } else {
            libraryFilesRepo.record(path, user.ownerId, user.id, via);
            auditRepo.log(user, "library.upload", path, { via });
        }
    }
    return relay(response);
};

libraryUploadRoutes.post("/api/fileUpload", handleUpload("upload"));
libraryUploadRoutes.post("/api/pcmUpload", handleUpload("pcm"));
libraryUploadRoutes.post("/api/tafUpload", handleUpload("taf"));
libraryUploadRoutes.post("/api/fileEncode", handleUpload("encode"));

libraryUploadRoutes.post("/api/fileMove", async (c) => {
    const user = currentUser(c);
    const url = new URL(c.req.url);
    const target = url.pathname + url.search;
    const decision = coreDecision("POST", target, user, lookupTonieOwner, lookupBoxOwner);
    if (!decision.allow) throw forbidden(decision.reason);

    const text = await c.req.text();
    const response = await coreClient.forward(target, { method: "POST", headers: forwardHeaders(c), body: text });
    if (response.ok && coreQueryString(url.search.slice(1), "special", 16) === "library") {
        const from = normalizeLibraryPath(coreQueryGet(text, "source", 259)?.value ?? "");
        const to = normalizeLibraryPath(coreQueryGet(text, "target", 259)?.value ?? "");
        if (from !== null && to !== null) {
            libraryFilesRepo.move(from, to);
            auditRepo.log(user, "library.move", from, { to });
        }
    }
    return relay(response);
});
