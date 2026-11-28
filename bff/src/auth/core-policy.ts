/**
 * Access rules for the raw core API behind Caddy `forward_auth`
 * (ADR 0002, decision 2).
 *
 * For every request to the core, Caddy calls GET /api/v2/auth/forward and
 * passes method and URI in X-Forwarded-Method / X-Forwarded-Uri. This pure
 * function decides. Principle: **allowlist for users**, everything unknown
 * is 403 - including GET, because the core offers writing triggers as GET
 * (/api/triggerWriteConfig, /api/toniesJsonUpdate ...).
 */

import type { User } from "../db/users-repo.ts";
import { coreQueryGet, coreQueryString } from "../lib/core-query.ts";

export type CoreDecision = { allow: true } | { allow: false; status: 401 | 403; reason: string };

const ALLOW: CoreDecision = { allow: true };
const deny = (status: 401 | 403, reason: string): CoreDecision => ({ allow: false, status, reason });

/**
 * Box API and cloud reverse proxy: the core also answers them on the
 * web port, without a client certificate. There is no reason for that via Caddy.
 */
const BOX_API = /^\/(v1|v2|v3)(\/|$)|^\/reverse/i;

/**
 * Without login only the UI itself (login page and its assets). Everything
 * else static (custom_img, plugins, library covers) only after login.
 */
const ANON_STATIC = /^\/$|^\/web(\/|$)/i;

/**
 * The core locks itself on every access to /robots.txt until restarted
 * (security_mit.onRobotsTxt). Caddy answers it itself; here it never reaches the core.
 */
const CORE_LOCK_TRIGGERS = /^\/robots\.txt$/i;

/** API-like paths; everything else is static delivery (UI, images). */
const API_SPACE = /^\/(api|content|cache)(\/|$)/i;

/** Read-only core endpoints that every logged-in user needs. */
const USER_READ_EXACT = new Set([
    "/api/stats",
    "/api/toniesJson",
    "/api/toniesCustomJson",
    "/api/toniesJsonSearch",
    "/api/tonieboxesJson",
    "/api/tonieboxesCustomJson",
    "/api/fileIndex",
    "/api/fileIndexV2",
    "/api/settings/getIndex",
    "/api/sse",
    "/api/plugins/get",
    // Reason: the core matches by prefix ("/api/plugins/get"); the UI actually
    // calls this longer form (TeddyCloudContext.fetchPlugins).
    "/api/plugins/getPlugins",
    "/api/cacheStats",
]);

const USER_READ_PREFIX = [
    "/api/settings/get/",
    // Music stays available to everyone: audio, library downloads, cache images.
    "/content/download/",
    "/cache/",
];

/** Uploads into the library - only with the library_write permission (ADR 0002). */
const LIBRARY_WRITE = new Set(["/api/fileUpload", "/api/pcmUpload", "/api/tafUpload", "/api/dirCreate", "/api/fileEncode"]);

/**
 * Deleting and moving in the library: the path is in the body, which
 * forward_auth does not see. Users therefore delete their own files via the
 * BFF (DELETE /api/v2/library/file, ADR 0003), which checks the owner.
 */
const LIBRARY_DELETE = new Set(["/api/fileDelete", "/api/dirDelete", "/api/fileMove"]);

/**
 * Exception to the box API block: the status indicator in the header queries the
 * time from the core and (via reverse proxy) from the Tonie cloud. Read-only.
 */
const STATUS_PROBES = new Set(["/v1/time", "/reverse/v1/time"]);

/**
 * Fixed target list in the core (src/src/handler_reverse.c:64: GitHub releases,
 * MAC vendors) - not an open proxy. The UI uses it for the update notice
 * and box detection.
 */
const REVERSE_GENERIC = /^\/reverseGeneric\/[A-Za-z0-9_]+(\/[^/]*)?$/;

const CONTENT_JSON = /^\/content\/json\/(get|set)\/([0-9a-f]{16})$/i;

/** All owners of a figure: primary and co-owners (shared Tonies). */
export type TonieOwnerLookup = (ruid: string) => number[];
/** Owner of a box (owner ID or null); the box ID is also the core's overlay ID. */
export type BoxOwnerLookup = (boxId: string) => number | null;

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

/**
 * Parses the forwarded URI.
 *
 * @returns null if it cannot be decoded cleanly or contains path tricks.
 */
export const parseForwardedUri = (uri: string): { path: string; query: URLSearchParams; rawQuery: string } | null => {
    if (!uri.startsWith("/")) return null;
    const [rawPath = "", rawQuery = ""] = uri.split(/\?(.*)/s, 2);
    let path: string;
    try {
        path = decodeURIComponent(rawPath);
    } catch {
        return null;
    }
    // Reason: the core canonicalizes paths itself, but the decision here must
    // be made on exactly the path the core ends up serving.
    if (path.includes("..") || path.includes("\\") || path.includes("\0") || path.startsWith("//")) return null;
    // Reason: the upstream library builds play URLs as "/content/" + path + "/" + name,
    // so in the root directory "/content//File.taf". The core collapses double
    // slashes - so the decision is made on the collapsed form.
    return { path: path.replace(/\/{2,}/g, "/"), query: new URLSearchParams(rawQuery), rawQuery };
};

/**
 * Decides on a request to the core.
 *
 * @param method Original HTTP method.
 * @param uri Original URI including query (X-Forwarded-Uri).
 * @param user Logged-in user, or null.
 * @param lookup Owners of a figure (primary and co-owners).
 * @param boxLookup Owner of a box (owner ID or null).
 */
export const coreDecision = (
    method: string,
    uri: string,
    user: User | null,
    lookup: TonieOwnerLookup,
    boxLookup: BoxOwnerLookup = () => null
): CoreDecision => {
    const verb = method.toUpperCase();
    const parsed = parseForwardedUri(uri);
    if (parsed === null) return deny(403, "Invalid path.");
    const { path, rawQuery } = parsed;
    // Reason: the core reads special/overlay/ruid via strstr (lib/core-query.ts) -
    // the decision is made on exactly the values the core uses.
    const overlay = coreQueryString(rawQuery, "overlay", 16);
    const special = coreQueryString(rawQuery, "special", 16);
    const foreignOverlay = overlay !== "" && boxLookup(overlay) !== user?.ownerId;

    if ((STATUS_PROBES.has(path) || REVERSE_GENERIC.test(path)) && isRead(verb)) {
        return user === null ? deny(401, "Please log in first.") : ALLOW;
    }
    if (BOX_API.test(path)) return deny(403, "Box API only via mTLS on port 443.");
    if (CORE_LOCK_TRIGGERS.test(path)) return deny(403, "Locks the core - only Caddy answers robots.txt.");

    if (!API_SPACE.test(path)) {
        // Reason: an anonymous scanner once reached the core through this rule.
        if (isRead(verb) && ANON_STATIC.test(path)) return ALLOW;
        if (user === null) return deny(401, "Please log in first.");
        if (isRead(verb)) return ALLOW;
        return user.role === "admin" ? ALLOW : deny(403, "Admins only.");
    }

    if (user === null) return deny(401, "Please log in first.");
    if (user.role === "admin") return ALLOW;

    const ownsTonie = (ruid: string): boolean => lookup(ruid.toLowerCase()).includes(user.ownerId);

    const contentJson = CONTENT_JSON.exec(path);
    if (contentJson !== null) {
        const [, action, ruid = ""] = contentJson;
        if (action === "get" && !isRead(verb)) return deny(403, "Method not allowed.");
        if (action === "set" && verb !== "POST") return deny(403, "Method not allowed.");
        // Reason: overlay selects a box's settings and thus possibly a different
        // content directory. The Tonie page always sends the selected box - so only
        // one's own box is allowed; other boxes remain an admin matter.
        if (foreignOverlay) return deny(403, "overlay only for your own boxes.");
        return ownsTonie(ruid) ? ALLOW : deny(403, "This figure does not belong to you.");
    }

    if (isRead(verb)) {
        if (path === "/api/getTagInfo") {
            // Reason: the upstream frontend appends the overlay with a second "?"
            // (?ruid=X?overlay=Y). The core reads ruid into a 17-byte buffer, so it
            // takes exactly the first 16 characters, and finds overlay via strstr
            // even after the "?" - coreQueryGet replicates both.
            const ruid = coreQueryGet(rawQuery, "ruid", 17)?.value ?? "";
            if (foreignOverlay) return deny(403, "overlay only for your own boxes.");
            return /^[0-9a-f]{16}$/i.test(ruid) && ownsTonie(ruid) ? ALLOW : deny(403, "This figure does not belong to you.");
        }
        if (USER_READ_EXACT.has(path)) return ALLOW;
        if (USER_READ_PREFIX.some((prefix) => path.startsWith(prefix))) return ALLOW;
        // Read-only delivery of content files (audio streaming in the player).
        if (/^\/content\/(?!json\/(get|set)\/)/.test(path)) return ALLOW;
        return deny(403, "Admins only.");
    }

    if (verb === "POST" && LIBRARY_WRITE.has(path)) {
        if (!user.libraryWrite) return deny(403, "Uploading to the library is not enabled for you.");
        if (special !== "library" || coreQueryGet(rawQuery, "overlay", 16) !== null) {
            return deny(403, "Uploads only into the library.");
        }
        return ALLOW;
    }

    if (LIBRARY_DELETE.has(path)) {
        return deny(403, "Delete your own files only via the library view of the admin UI.");
    }
    return deny(403, "Admins only.");
};
