/**
 * Origin-Pruefung fuer schreibende Anfragen (CSRF-Schutz, ADR 0002).
 *
 * SameSite=Lax haelt fremde Sites ab, aber nicht Geschwister-Subdomains
 * derselben Domain (alles unter example.com gilt als "same site"). Deshalb muss
 * bei POST/PUT/PATCH/DELETE ein mitgeschickter Origin zur Konfiguration passen.
 */

import type { MiddlewareHandler } from "hono";
import { config } from "../config.ts";
import { httpError } from "../lib/http-errors.ts";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Erlaubte Origins aus BFF_CORS_ORIGIN (kommagetrennt); "*" = alle (nur Dev). */
export const allowedOrigins = (): string[] | "*" => {
    const raw = config.corsOrigin.trim();
    if (raw === "*") return "*";
    return raw
        .split(",")
        .map((entry) => entry.trim().replace(/\/+$/, ""))
        .filter((entry) => entry !== "");
};

/**
 * @param method HTTP-Methode.
 * @param origin Origin-Header oder undefined.
 * @returns true, wenn die Anfrage passieren darf.
 */
export const originAllowed = (method: string, origin: string | undefined): boolean => {
    if (SAFE.has(method.toUpperCase())) return true;
    // Reason: ohne Origin-Header kommt die Anfrage nicht aus einem Browser-
    // Kontext einer fremden Seite (Browser senden ihn bei schreibenden fetch-
    // und Formular-Anfragen immer) - curl und Caddy-intern bleiben moeglich.
    if (origin === undefined || origin === "") return true;
    const allowed = allowedOrigins();
    return allowed === "*" || allowed.includes(origin.replace(/\/+$/, ""));
};

export const originGuard: MiddlewareHandler = async (c, next) => {
    if (!originAllowed(c.req.method, c.req.header("origin"))) {
        throw httpError(403, "origin_rejected", "Anfrage von fremdem Origin abgewiesen.");
    }
    await next();
};
