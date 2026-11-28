/**
 * Zugriffsregeln fuer die rohe Core-API hinter Caddy `forward_auth`
 * (ADR 0002, Entscheidung 2).
 *
 * Caddy fragt fuer jede Anfrage an den Core GET /api/v2/auth/forward und
 * reicht Methode und URI in X-Forwarded-Method / X-Forwarded-Uri mit. Diese
 * reine Funktion entscheidet. Grundsatz: **Whitelist fuer Benutzer**, alles
 * Unbekannte ist 403 - auch GET, weil der Core schreibende Trigger als GET
 * anbietet (/api/triggerWriteConfig, /api/toniesJsonUpdate ...).
 */

import type { User } from "../db/users-repo.ts";
import { coreQueryGet, coreQueryString } from "../lib/core-query.ts";

export type CoreDecision = { allow: true } | { allow: false; status: 401 | 403; reason: string };

const ALLOW: CoreDecision = { allow: true };
const deny = (status: 401 | 403, reason: string): CoreDecision => ({ allow: false, status, reason });

/**
 * Box-API und Cloud-Reverse-Proxy: der Core beantwortet sie auch auf dem
 * Web-Port, ohne Client-Zertifikat. Ueber Caddy gibt es dafuer keinen Grund.
 */
const BOX_API = /^\/(v1|v2|v3)(\/|$)|^\/reverse/i;

/**
 * Ohne Login nur die Oberflaeche selbst (Login-Seite und ihre Assets). Alles
 * andere Statische (custom_img, Plugins, Bibliotheks-Cover) erst nach Login.
 */
const ANON_STATIC = /^\/$|^\/web(\/|$)/i;

/**
 * Der Core sperrt sich bei jedem Zugriff auf /robots.txt bis zum Neustart
 * (security_mit.onRobotsTxt). Caddy beantwortet ihn selbst; hier landet er nie beim Core.
 */
const CORE_LOCK_TRIGGERS = /^\/robots\.txt$/i;

/** Pfade mit API-Charakter; alles andere ist statische Auslieferung (UI, Bilder). */
const API_SPACE = /^\/(api|content|cache)(\/|$)/i;

/** Lesende Core-Endpunkte, die jeder eingeloggte Benutzer braucht. */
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
    // Reason: der Core matcht per Praefix ("/api/plugins/get"); die UI ruft
    // tatsaechlich diese laengere Form auf (TeddyCloudContext.fetchPlugins).
    "/api/plugins/getPlugins",
    "/api/cacheStats",
]);

const USER_READ_PREFIX = [
    "/api/settings/get/",
    // Musik bleibt fuer alle: Audio, Library-Downloads, Cache-Bilder.
    "/content/download/",
    "/cache/",
];

/** Uploads in die Library - nur mit dem Recht library_write (ADR 0002). */
const LIBRARY_WRITE = new Set(["/api/fileUpload", "/api/pcmUpload", "/api/tafUpload", "/api/dirCreate", "/api/fileEncode"]);

/**
 * Loeschen und Verschieben in der Library: der Pfad steht im Body, den
 * forward_auth nicht sieht. Benutzer loeschen eigene Dateien deshalb ueber den
 * BFF (DELETE /api/v2/library/file, ADR 0003), der den Eigentuemer prueft.
 */
const LIBRARY_DELETE = new Set(["/api/fileDelete", "/api/dirDelete", "/api/fileMove"]);

/**
 * Ausnahme von der Box-API-Sperre: die Statusanzeige im Header fragt die Zeit
 * vom Core und (per Reverse-Proxy) von der Tonie-Cloud ab. Rein lesend.
 */
const STATUS_PROBES = new Set(["/v1/time", "/reverse/v1/time"]);

/**
 * Feste Zielliste im Core (src/src/handler_reverse.c:64: GitHub-Versionen,
 * MAC-Hersteller) - kein offener Proxy. Die UI nutzt sie fuer den
 * Update-Hinweis und die Box-Erkennung.
 */
const REVERSE_GENERIC = /^\/reverseGeneric\/[A-Za-z0-9_]+(\/[^/]*)?$/;

const CONTENT_JSON = /^\/content\/json\/(get|set)\/([0-9a-f]{16})$/i;

/** Alle Besitzer einer Figur: Haupt- und Mitbesitzer (geteilte Tonies). */
export type TonieOwnerLookup = (ruid: string) => number[];
/** Besitzer einer Box (Owner-ID oder null); die Box-ID ist zugleich die Overlay-ID des Cores. */
export type BoxOwnerLookup = (boxId: string) => number | null;

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

/**
 * Zerlegt die weitergereichte URI.
 *
 * @returns null, wenn sie nicht sauber dekodierbar ist oder Pfad-Tricks enthaelt.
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
    // Reason: der Core kanonisiert Pfade selbst, aber die Entscheidung hier
    // muss auf genau dem Pfad fallen, den der Core am Ende bedient.
    if (path.includes("..") || path.includes("\\") || path.includes("\0") || path.startsWith("//")) return null;
    // Reason: die Upstream-Library baut Play-URLs als "/content/" + path + "/" + name,
    // im Wurzelverzeichnis also "/content//Datei.taf". Der Core fasst doppelte
    // Slashes zusammen - entschieden wird deshalb ueber die zusammengefasste Form.
    return { path: path.replace(/\/{2,}/g, "/"), query: new URLSearchParams(rawQuery), rawQuery };
};

/**
 * Entscheidet ueber eine Anfrage an den Core.
 *
 * @param method Urspruengliche HTTP-Methode.
 * @param uri Urspruengliche URI inkl. Query (X-Forwarded-Uri).
 * @param user Eingeloggter Benutzer oder null.
 * @param lookup Besitzer einer Figur (Haupt- und Mitbesitzer).
 * @param boxLookup Besitzer einer Box (Owner-ID oder null).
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
    if (parsed === null) return deny(403, "Ungueltiger Pfad.");
    const { path, rawQuery } = parsed;
    // Reason: special/overlay/ruid liest der Core per strstr (lib/core-query.ts) -
    // entschieden wird ueber genau die Werte, die der Core verwendet.
    const overlay = coreQueryString(rawQuery, "overlay", 16);
    const special = coreQueryString(rawQuery, "special", 16);
    const foreignOverlay = overlay !== "" && boxLookup(overlay) !== user?.ownerId;

    if ((STATUS_PROBES.has(path) || REVERSE_GENERIC.test(path)) && isRead(verb)) {
        return user === null ? deny(401, "Bitte zuerst anmelden.") : ALLOW;
    }
    if (BOX_API.test(path)) return deny(403, "Box-API nur ueber mTLS auf Port 443.");
    if (CORE_LOCK_TRIGGERS.test(path)) return deny(403, "Sperrt den Core - nur Caddy beantwortet robots.txt.");

    if (!API_SPACE.test(path)) {
        // Reason: anonym erreichte am 27.10. ein Scanner ueber diese Regel den Core.
        if (isRead(verb) && ANON_STATIC.test(path)) return ALLOW;
        if (user === null) return deny(401, "Bitte zuerst anmelden.");
        if (isRead(verb)) return ALLOW;
        return user.role === "admin" ? ALLOW : deny(403, "Nur fuer Admins.");
    }

    if (user === null) return deny(401, "Bitte zuerst anmelden.");
    if (user.role === "admin") return ALLOW;

    const ownsTonie = (ruid: string): boolean => lookup(ruid.toLowerCase()).includes(user.ownerId);

    const contentJson = CONTENT_JSON.exec(path);
    if (contentJson !== null) {
        const [, action, ruid = ""] = contentJson;
        if (action === "get" && !isRead(verb)) return deny(403, "Methode nicht erlaubt.");
        if (action === "set" && verb !== "POST") return deny(403, "Methode nicht erlaubt.");
        // Reason: overlay waehlt die Einstellungen einer Box und damit ggf. ein
        // anderes Content-Verzeichnis. Die Tonie-Seite schickt die gewaehlte Box
        // immer mit - erlaubt ist deshalb nur die eigene, fremde bleiben Admin-Sache.
        if (foreignOverlay) return deny(403, "overlay nur fuer eigene Boxen.");
        return ownsTonie(ruid) ? ALLOW : deny(403, "Diese Figur gehoert dir nicht.");
    }

    if (isRead(verb)) {
        if (path === "/api/getTagInfo") {
            // Reason: das Upstream-Frontend haengt das Overlay mit einem zweiten "?"
            // an (?ruid=X?overlay=Y). Der Core liest ruid in einen 17-Byte-Puffer,
            // nimmt also genau die ersten 16 Zeichen, und findet overlay per strstr
            // auch hinter dem "?" - coreQueryGet bildet beides nach.
            const ruid = coreQueryGet(rawQuery, "ruid", 17)?.value ?? "";
            if (foreignOverlay) return deny(403, "overlay nur fuer eigene Boxen.");
            return /^[0-9a-f]{16}$/i.test(ruid) && ownsTonie(ruid) ? ALLOW : deny(403, "Diese Figur gehoert dir nicht.");
        }
        if (USER_READ_EXACT.has(path)) return ALLOW;
        if (USER_READ_PREFIX.some((prefix) => path.startsWith(prefix))) return ALLOW;
        // Reine Lese-Auslieferung von Content-Dateien (Audio-Streaming im Player).
        if (/^\/content\/(?!json\/(get|set)\/)/.test(path)) return ALLOW;
        return deny(403, "Nur fuer Admins.");
    }

    if (verb === "POST" && LIBRARY_WRITE.has(path)) {
        if (!user.libraryWrite) return deny(403, "Hochladen in die Library ist nicht freigegeben.");
        if (special !== "library" || coreQueryGet(rawQuery, "overlay", 16) !== null) {
            return deny(403, "Uploads nur in die Library.");
        }
        return ALLOW;
    }

    if (LIBRARY_DELETE.has(path)) {
        return deny(403, "Eigene Dateien loeschen nur ueber die Library-Ansicht des BFF.");
    }
    return deny(403, "Nur fuer Admins.");
};
