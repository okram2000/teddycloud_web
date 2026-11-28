/**
 * Origin check for write requests (CSRF protection, ADR 0002).
 *
 * SameSite=Lax keeps foreign sites out, but not sibling subdomains of the
 * same domain (everything under example.com counts as "same site"). Therefore,
 * for POST/PUT/PATCH/DELETE a provided Origin must match the configuration.
 */

import type { MiddlewareHandler } from "hono";
import { config } from "../config.ts";
import { httpError } from "../lib/http-errors.ts";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Allowed origins from BFF_CORS_ORIGIN (comma-separated); "*" = all (dev only). */
export const allowedOrigins = (): string[] | "*" => {
    const raw = config.corsOrigin.trim();
    if (raw === "*") return "*";
    return raw
        .split(",")
        .map((entry) => entry.trim().replace(/\/+$/, ""))
        .filter((entry) => entry !== "");
};

/**
 * @param method HTTP method.
 * @param origin Origin header, or undefined.
 * @returns true if the request may pass.
 */
export const originAllowed = (method: string, origin: string | undefined): boolean => {
    if (SAFE.has(method.toUpperCase())) return true;
    // Reason: without an Origin header the request does not come from a foreign
    // page's browser context (browsers always send it on writing fetch and
    // form requests) - curl and Caddy-internal calls remain possible.
    if (origin === undefined || origin === "") return true;
    const allowed = allowedOrigins();
    return allowed === "*" || allowed.includes(origin.replace(/\/+$/, ""));
};

export const originGuard: MiddlewareHandler = async (c, next) => {
    if (!originAllowed(c.req.method, c.req.header("origin"))) {
        throw httpError(403, "origin_rejected", "Request from foreign origin rejected.");
    }
    await next();
};
