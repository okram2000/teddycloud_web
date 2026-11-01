/**
 * Uploads in die Library ueber den BFF (ADR 0003).
 *
 *   POST /api/fileUpload   multipart, Dateiname im Teilkopf
 *   POST /api/pcmUpload    Name/Pfad in der Query (Encoder im Browser)
 *   POST /api/tafUpload    Name/Pfad in der Query
 *   POST /api/fileEncode   Ziel im Formular-Body (Encoder auf dem Server)
 *   POST /api/fileMove     nur Admin, der Eigentuemer-Eintrag wandert mit
 *
 * Caddy leitet diese Pfade an den BFF statt an den Core - Pfad und Antwort
 * bleiben die des Cores, das Frontend merkt nichts. Grund: forward_auth sieht
 * keinen Body. Hier dagegen kennt der BFF den Zielnamen, bevor der Core
 * schreibt; er verhindert, dass ein Benutzer eine fremde Datei ueberschreibt,
 * und merkt sich nach dem Erfolg, wem die neue Datei gehoert.
 * Die Rechte selbst bleiben in core-policy.ts (dieselbe Funktion wie forward_auth).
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

/** Puffergroessen im Core (src/src/handler_api.c). */
const PATH_MAX_QUERY = 257;
const NAME_MAX_QUERY = 256;
const POST_BUFFER_SIZE = 32 * 1024;
const TARGET_MAX = 4096;

const lookupTonieOwner = (ruid: string): number[] => ownersRepo.ownerIdsForTonie(ruid);
const lookupBoxOwner = (boxId: string): number | null =>
    boxesRepo.listOwners().find((entry) => entry.boxId.toUpperCase() === boxId.toUpperCase())?.ownerId ?? null;

/** Parameter wie der Core lesen; abgeschnittene Werte lehnt der BFF ab. */
const queryValue = (raw: string, key: string, max: number, fallback: string): string => {
    const found = coreQueryGet(raw, key, max);
    if (found === null) return fallback;
    if (found.truncated) throw badRequest(`Parameter '${key}' ist zu lang oder ungueltig.`);
    return found.value;
};

const libraryPath = (dir: string, name: string): string => {
    const path = normalizeLibraryPath(`${dir}/${name}`);
    if (path === null) throw badRequest("Ungueltiger Pfad.");
    return path;
};

/** Antwort des Cores 1:1 zurueck (Text, Status). */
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
 * Bun schliesst Verbindungen nach 10 s ohne Daten (idleTimeout). Nach dem Upload
 * encodiert der Core ggf. minutenlang, bevor er antwortet - fuer diese Anfragen
 * gilt deshalb kein Leerlauf-Timeout (c.env ist unter Bun der Server).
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
    // Admin ausserhalb der Library (z. B. content) und Admin-Datei-Uploads (ggf.
    // mehrere Dateien je Anfrage): reine Durchreichung wie bisher, ohne Eintrag.
    if (isAdmin(user) && (!inLibrary || via === "upload")) {
        const body = via === "encode" ? await c.req.text() : c.req.raw.body;
        return relay(await coreClient.forward(target, { method: "POST", headers, body, duplex: "half" } as RequestInit));
    }

    let path: string;
    let body: RequestInit["body"];
    let guard: { readonly violation: string | null } | null = null;
    if (via === "encode") {
        if (Number(c.req.header("content-length") ?? 0) > POST_BUFFER_SIZE) throw httpError(413, "too_large", "Anfrage zu gross.");
        const text = await c.req.text();
        const found = coreQueryGet(text, "target", TARGET_MAX);
        if (found === null || found.truncated) throw badRequest("Ziel fehlt oder ist ungueltig.");
        path = libraryPath("/", found.value);
        body = text;
    } else {
        const dir = queryValue(raw, "path", PATH_MAX_QUERY, "/");
        if (via === "upload") {
            const boundary = boundaryOf(c.req.header("content-type"));
            if (boundary === null || c.req.raw.body === null) throw badRequest("Upload ohne multipart-Body.");
            try {
                const part = await openSingleFilePart(c.req.raw.body, boundary);
                if (part.filename.includes("/") || part.filename.includes("\\")) throw badRequest("Ungueltiger Dateiname.");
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
            // Reason: der Core hat die erste Datei evtl. schon angefangen. Sie war vorher
            // nicht da oder gehoerte dem Benutzer (assertMayWrite) - den Rest wegraeumen.
            await coreClient.deleteLibraryFile(path).catch(() => undefined);
            libraryFilesRepo.remove(path);
            throw badRequest(guard.violation);
        }
        throw err;
    }
    if (response.ok) {
        if (isAdmin(user)) {
            // Reason: was der Admin schreibt, gehoert niemandem mehr (nur Admin loescht).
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
