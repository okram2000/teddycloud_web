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

/**
 * Who may call a core API route (API space: /api, /content, /cache):
 *
 * - user          every logged-in user
 * - admin         admins only (also the answer for everything not listed)
 * - ownTonie      the figure in the path/ruid belongs to the user (owner or co-owner)
 * - libraryWrite  admin, or a user with library_write, and only into special=library
 * - libraryRead   every user, but only with special=library and without overlay
 * - settingsRead  every user for the keys in USER_SETTINGS, admin for all others
 */
export type CoreAccess = "user" | "admin" | "ownTonie" | "libraryWrite" | "libraryRead" | "settingsRead";

export interface CoreRule {
    /** GET also covers HEAD. */
    method: "GET" | "POST";
    path: string;
    /** true = matched by prefix, like the core's route table (strncmp). */
    prefix?: boolean;
    access: CoreAccess;
}

/**
 * Every API route of the core's route table (src/server.c, core develop
 * abc91d5) plus the calls the develop web makes, each with an explicit rule.
 * The first match wins, so longer prefixes come first. Anything not listed
 * (or with another method) is admin only - including GET, because the core
 * offers writing triggers as GET. Admins pass every rule.
 */
export const CORE_API_RULES: readonly CoreRule[] = [
    // --- catalog, status, read-only lists ---
    { method: "GET", path: "/api/stats", access: "user" },
    { method: "GET", path: "/api/toniesJson", access: "user" },
    { method: "GET", path: "/api/toniesJsonSearch", access: "user" },
    { method: "GET", path: "/api/toniesCustomJson", access: "user" },
    { method: "GET", path: "/api/tonieboxesJson", access: "user" },
    { method: "GET", path: "/api/tonieboxesCustomJson", access: "user" },
    { method: "GET", path: "/api/fileIndex", access: "user" },
    // Any root, including special=custom_img (images are served to every user anyway).
    { method: "GET", path: "/api/fileIndexV2", access: "user" },
    { method: "GET", path: "/api/sse", access: "user" },
    { method: "GET", path: "/api/cacheStats", access: "user" },
    { method: "GET", path: "/api/plugins/get", access: "user" },
    // Reason: the core matches by prefix ("/api/plugins/get"); the UI actually
    // calls this longer form (TeddyCloudContext.fetchPlugins).
    { method: "GET", path: "/api/plugins/getPlugins", access: "user" },
    // --- catalog writes: raw only for admins (users edit through the BFF) ---
    { method: "GET", path: "/api/toniesJsonUpdate", access: "admin" },
    { method: "GET", path: "/api/toniesJsonReload", access: "admin" },
    { method: "POST", path: "/api/toniesCustomJsonUpsert", access: "admin" },
    { method: "POST", path: "/api/toniesCustomJsonDelete", access: "admin" },
    { method: "POST", path: "/api/toniesCustomJsonRename", access: "admin" },
    // --- core web login (stays off while the BFF runs) ---
    // Reason: the develop web asks for the status on every start, for every
    // role. With the core login off the core answers {enabled:false,...}, so
    // the UI shows no second login. Harmless status information.
    { method: "GET", path: "/api/auth/status", access: "user" },
    // Clears only the caller's own core session cookie.
    { method: "GET", path: "/api/auth/logout", access: "user" },
    { method: "POST", path: "/api/auth/login", access: "admin" },
    { method: "POST", path: "/api/auth/refresh-token", access: "admin" },
    { method: "GET", path: "/api/auth/users/get", access: "admin" },
    { method: "POST", path: "/api/auth/users/create", access: "admin" },
    { method: "POST", path: "/api/auth/users/delete", access: "admin" },
    { method: "POST", path: "/api/auth/users/updatePassword", access: "admin" },
    { method: "POST", path: "/api/auth/enabled", access: "admin" },
    // --- settings: credentials live here (mqtt.password, key data, ...) ---
    { method: "GET", path: "/api/settings/get/", prefix: true, access: "settingsRead" },
    // Reason: the index returns the values of all non-secret options - with
    // nolevel/internal also mqtt.password and the server key data.
    { method: "GET", path: "/api/settings/getIndex", access: "admin" },
    { method: "POST", path: "/api/settings/set/", prefix: true, access: "admin" },
    { method: "POST", path: "/api/settings/reset/", prefix: true, access: "admin" },
    { method: "POST", path: "/api/settings/removeOverlay", access: "admin" },
    // --- triggers (writeConfig, restart, exit, ...), all GET in the core ---
    { method: "GET", path: "/api/trigger", prefix: true, access: "admin" },
    // --- tags and boxes (Caddy sends getTagIndex/getBoxes to the BFF's filtered versions) ---
    { method: "GET", path: "/api/getTagIndex", access: "admin" },
    { method: "GET", path: "/api/getBoxes", access: "admin" },
    { method: "GET", path: "/api/getTagInfo", access: "ownTonie" },
    { method: "POST", path: "/api/assignUnknown", access: "admin" },
    // --- library: uploads with library_write; delete/move via the BFF (ADR 0003) ---
    { method: "POST", path: "/api/fileUpload", access: "libraryWrite" },
    { method: "POST", path: "/api/pcmUpload", access: "libraryWrite" },
    { method: "POST", path: "/api/tafUpload", access: "libraryWrite" },
    { method: "POST", path: "/api/dirCreate", access: "libraryWrite" },
    { method: "POST", path: "/api/fileEncode", access: "libraryWrite" },
    // Listened mark of a library file (shared library metadata, not per user).
    { method: "POST", path: "/api/fileSetListened", access: "libraryRead" },
    // Reason: the path is in the body, which forward_auth does not see. Users
    // delete their own files through the BFF (DELETE /api/v2/library/file).
    { method: "POST", path: "/api/fileDelete", access: "admin" },
    { method: "POST", path: "/api/dirDelete", access: "admin" },
    { method: "POST", path: "/api/fileMove", access: "admin" },
    { method: "POST", path: "/api/migrateContent2Lib", access: "admin" },
    { method: "POST", path: "/api/cacheFlush", access: "admin" },
    // --- certificates and firmware ---
    { method: "POST", path: "/api/uploadCert", access: "admin" },
    { method: "GET", path: "/api/getFile/ca.der", access: "admin" },
    { method: "GET", path: "/api/getFile/c2.der", access: "admin" },
    { method: "POST", path: "/api/esp32/uploadFirmware", access: "admin" },
    { method: "POST", path: "/api/esp32/extractCerts", access: "admin" },
    { method: "GET", path: "/api/esp32/patchFirmware", access: "admin" },
    // --- content and cache ---
    { method: "GET", path: "/content/json/get/", prefix: true, access: "ownTonie" },
    { method: "POST", path: "/content/json/set/", prefix: true, access: "ownTonie" },
    // Reason: raw files of the content directory (any tag's sidecar JSON); the
    // web never calls it.
    { method: "GET", path: "/content/json/", prefix: true, access: "admin" },
    // Music stays available to everyone: audio, library downloads, cache images.
    { method: "GET", path: "/content/download/", prefix: true, access: "user" },
    { method: "GET", path: "/content/", prefix: true, access: "user" },
    { method: "GET", path: "/cache/", prefix: true, access: "user" },
];

/**
 * Settings the develop web reads in normal user flows
 * (apiGetTeddyCloudSettingRaw in src/, web develop ac9ca67b). Box controls
 * (volume, LED, slap) are not here: users change them through the BFF's box
 * settings.
 */
export const USER_SETTINGS: ReadonlySet<string> = new Set([
    // version display and the frontend/backend version check (every page)
    "internal.version.v_long",
    "internal.version.id",
    "internal.version.git_sha_short",
    "internal.version.git_sha",
    "internal.version_web.git_sha",
    "frontend.ignore_web_version_mismatch",
    // UI behaviour
    "frontend.split_model_content",
    "frontend.confirm_audioplayer_close",
    "frontend.check_cc3200_cfw",
    "cloud.enabled",
    "core.allowNewBox",
    // uploads and the browser encoder (users with library_write)
    "core.file_upload_timeout_ms",
    "encode.use_frontend",
    "encode.bitrate",
    "debug.web.pcm_encode_console_url",
    // security notice in the header (global, status only)
    "internal.security_mit.incident",
    // box card status of one's own box - only with the user's own box as overlay
    "internal.ip",
    "internal.online",
    "internal.last_connection",
    "internal.last_ruid",
    "internal.last_ruid_time",
    "internal.boxCertStatus",
    "internal.toniebox_firmware.boxIC",
    "boxVersion",
    "toniebox.api_access",
    // content directory: globally (default dir, a folder name) and per own box
    "core.contentdir",
]);

/**
 * Never for users, even if someone adds such a key to USER_SETTINGS by
 * mistake: credentials and key material (mqtt.password, core.*.data.key, ...).
 */
// Reason: matches key material by segment (".key", "_key", ".data.", "cert.")
// so status keys such as internal.boxCertStatus stay possible.
const SECRET_SETTING = /pass|secret|token|credential|auth|private|(^|[._])(key|cert|certs|data)([._]|$)|_key\b/i;

/** Settings that belong to one box: only with the user's own box as overlay. */
const BOX_SETTINGS: ReadonlySet<string> = new Set([
    "internal.ip",
    "internal.online",
    "internal.last_connection",
    "internal.last_ruid",
    "internal.last_ruid_time",
    "internal.boxCertStatus",
    "internal.toniebox_firmware.boxIC",
    "boxVersion",
    "toniebox.api_access",
]);

/** Whether a user (non-admin) may read this core setting. */
export const isUserSetting = (key: string): boolean => USER_SETTINGS.has(key) && !SECRET_SETTING.test(key);

/** The rule the gate applies to an API-space request (undefined = admin only). Exported for tests. */
export const ruleFor = (verb: string, path: string): CoreRule | undefined =>
    CORE_API_RULES.find(
        (rule) =>
            (rule.method === "GET" ? isRead(verb) : verb === rule.method) &&
            (rule.prefix === true ? path.startsWith(rule.path) : path === rule.path)
    );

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
    const rule = ruleFor(verb, path);
    if (rule === undefined) return deny(403, "Admins only.");

    switch (rule.access) {
        case "user":
            return ALLOW;
        case "admin":
            return deny(403, "Admins only.");
        case "ownTonie": {
            if (path === "/api/getTagInfo") {
                // Reason: the upstream frontend appends the overlay with a second "?"
                // (?ruid=X?overlay=Y). The core reads ruid into a 17-byte buffer, so it
                // takes exactly the first 16 characters, and finds overlay via strstr
                // even after the "?" - coreQueryGet replicates both.
                const ruid = coreQueryGet(rawQuery, "ruid", 17)?.value ?? "";
                if (foreignOverlay) return deny(403, "overlay only for your own boxes.");
                return /^[0-9a-f]{16}$/i.test(ruid) && ownsTonie(ruid)
                    ? ALLOW
                    : deny(403, "This figure does not belong to you.");
            }
            const contentJson = CONTENT_JSON.exec(path);
            if (contentJson === null) return deny(403, "Admins only.");
            const ruid = contentJson[2] ?? "";
            // Reason: overlay selects a box's settings and thus possibly a different
            // content directory. The Tonie page always sends the selected box - so only
            // one's own box is allowed; other boxes remain an admin matter.
            if (foreignOverlay) return deny(403, "overlay only for your own boxes.");
            return ownsTonie(ruid) ? ALLOW : deny(403, "This figure does not belong to you.");
        }
        case "libraryWrite":
            if (!user.libraryWrite) return deny(403, "Uploading to the library is not enabled for you.");
            if (special !== "library" || coreQueryGet(rawQuery, "overlay", 16) !== null) {
                return deny(403, "Uploads only into the library.");
            }
            return ALLOW;
        case "libraryRead":
            if (special !== "library" || coreQueryGet(rawQuery, "overlay", 16) !== null) {
                return deny(403, "Only for library files.");
            }
            return ALLOW;
        case "settingsRead": {
            const key = path.slice("/api/settings/get/".length);
            if (!isUserSetting(key)) return deny(403, "This setting is for admins only.");
            if (foreignOverlay) return deny(403, "overlay only for your own boxes.");
            if (BOX_SETTINGS.has(key) && overlay === "") return deny(403, "Only together with your own box.");
            return ALLOW;
        }
    }
};
