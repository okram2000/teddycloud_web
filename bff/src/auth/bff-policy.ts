/**
 * Rechte-Tabelle fuer die BFF-eigenen Routen (/api/v2/*), ADR 0002.
 *
 * Bewusst als reine Funktion ueber Methode + Pfad statt verstreuter Checks in
 * jedem Handler: so steht an einer Stelle, wer was darf, und die Tabelle laesst
 * sich ohne Server vollstaendig testen. Was nur *gefiltert* werden muss (Listen,
 * die ein Benutzer kleiner sieht), erledigen die Handler selbst.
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

/** Ohne Login erreichbar. forward verarbeitet die Session selbst. */
const PUBLIC: [string, RegExp][] = [
    ["POST", /^\/auth\/login$/],
    ["GET", /^\/auth\/forward$/],
];

const ANY = "*";
const WRITE = "WRITE";

/** Nur fuer Admins. WRITE = alles ausser GET/HEAD. */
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
    // Katalog gilt fuer alle - nur Admin. Ausnahmen: das Bild der eigenen Figur
    // (/catalog/tonies/:ruid, Besitz unten geprueft) und der Bild-Upload dafuer
    // (/catalog/images, Ziel prueft die Route).
    [ANY, /^\/catalog(?!\/tonies\/[^/]+$|\/images$)(\/.*)?$/],
    // Ausnahme: Einstellungen der eigenen Box (Besitz prueft box-settings.ts).
    [WRITE, /^\/boxes(?!\/[^/]+\/settings$)(\/.*)?$/],
    // Library: Eigentuemer zuweisen und das Audit-Log nur Admin (ADR 0003).
    ["PUT", /^\/library\/file\/owner$/],
    [ANY, /^\/audit$/],
];

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

const matches = (rule: string, method: string): boolean =>
    rule === ANY || rule === method || (rule === WRITE && !isRead(method));

/** RUID aus /tonies/:uid/... - roh, die Handler validieren das Format. */
const TONIE_SCOPED = /^\/tonies\/([^/]+)(\/.*)?$/;
const CATALOG_TONIE = /^\/catalog\/tonies\/([^/]+)$/;
const OWNER_SCOPED = /^\/owners\/(\d+)\/tonies$/;

/** Alle Besitzer einer Figur (Haupt- und Mitbesitzer) - austauschbar fuer Tests. */
export type TonieOwnerLookup = (ruid: string) => number[];
/** Eigentuemer einer Library-Datei (normalisierter Pfad) oder null. */
export type LibraryOwnerLookup = (path: string) => number | null;

const defaultLookup: TonieOwnerLookup = (ruid) => ownersRepo.ownerIdsForTonie(ruid);
const defaultLibraryLookup: LibraryOwnerLookup = (path) => libraryFilesRepo.ownerOf(path);

/**
 * Entscheidet ueber eine Anfrage an den BFF.
 *
 * @param method HTTP-Methode (gross).
 * @param path Pfad **unterhalb** von /api/v2, z. B. "/tonies/<ruid>/notes".
 * @param user Eingeloggter Benutzer oder null.
 * @param lookup Besitzer einer Figur (Haupt- und Mitbesitzer).
 * @param query Query der Anfrage (Library-Pfad beim Loeschen).
 * @param libraryLookup Eigentuemer einer Library-Datei.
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
    if (user === null) return deny(401, "Bitte zuerst anmelden.");
    if (user.role === "admin") return ALLOW;

    if (ADMIN_ONLY.some(([m, re]) => matches(m, method) && re.test(path))) {
        return deny(403, "Nur fuer Admins.");
    }

    const tonie = TONIE_SCOPED.exec(path) ?? CATALOG_TONIE.exec(path);
    if (tonie !== null) {
        const ruid = decodeURIComponent(tonie[1] ?? "").trim().toLowerCase();
        if (!lookup(ruid).includes(user.ownerId)) {
            return deny(403, "Diese Figur gehoert dir nicht.");
        }
    }

    // Eigene Uploads loeschen: nur der Eigentuemer (ADR 0003). Bestand ohne Eintrag = nur Admin.
    if (method === "DELETE" && path === "/library/file") {
        const file = normalizeLibraryPath(query.get("path") ?? "");
        if (file === null || libraryLookup(file) !== user.ownerId) {
            return deny(403, "Diese Datei hast du nicht hochgeladen.");
        }
    }

    const owner = OWNER_SCOPED.exec(path);
    if (owner !== null && Number(owner[1]) !== user.ownerId) {
        return deny(403, "Nur die eigenen Figuren.");
    }

    return ALLOW;
};

/** Middleware fuer /api/v2/* auf Basis von bffDecision. */
export const bffPolicy: MiddlewareHandler<AppEnv> = async (c, next) => {
    const path = c.req.path.replace(/^\/api\/v2/, "") || "/";
    const decision = bffDecision(c.req.method, path, c.get("user"), defaultLookup, new URL(c.req.url).searchParams);
    if (!decision.allow) {
        throw decision.status === 401 ? unauthorized() : forbidden(decision.reason);
    }
    await next();
};
