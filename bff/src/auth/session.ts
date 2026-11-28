/**
 * Session cookie and user context (ADR 0002, decision 1).
 *
 * `loadSession` runs for every request and puts the logged-in user into the
 * Hono context - but enforces nothing. Enforcement happens in `requireLogin`
 * or via the permission table (bff-policy.ts).
 */

import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { config } from "../config.ts";
import { sessionsRepo, type Session } from "../db/sessions-repo.ts";
import { usersRepo, type User } from "../db/users-repo.ts";
import { httpError } from "../lib/http-errors.ts";

export interface AppEnv {
    Variables: {
        user: User | null;
        session: Session | null;
        sessionToken: string | null;
    };
}

/** The logged-in user, or null. */
export const optionalUser = (c: Context): User | null => (c as Context<AppEnv>).get("user") ?? null;

/**
 * The logged-in user.
 *
 * @throws 401 if nobody is logged in.
 */
export const currentUser = (c: Context): User => {
    const user = optionalUser(c);
    if (user === null) throw unauthorized();
    return user;
};

export const unauthorized = () => httpError(401, "unauthorized", "Please log in first.");
export const forbidden = (message = "You lack the permissions for this.") => httpError(403, "forbidden", message);

export const isAdmin = (user: User | null): boolean => user !== null && user.role === "admin";

/**
 * Reads the cookie and resolves it to a session and user.
 *
 * Disabled accounts count as not logged in; their session is removed.
 */
export const resolveSession = (token: string | undefined): { user: User; session: Session } | null => {
    if (token === undefined || token === "") return null;
    const session = sessionsRepo.findValid(token);
    if (session === null) return null;
    const user = usersRepo.get(session.userId);
    if (user === null || user.disabled) {
        sessionsRepo.removeByToken(token);
        return null;
    }
    sessionsRepo.touch(session, config.auth.sessionTtlMs);
    return { user, session };
};

export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
    const token = getCookie(c, config.auth.cookieName);
    const resolved = resolveSession(token);
    c.set("user", resolved?.user ?? null);
    c.set("session", resolved?.session ?? null);
    c.set("sessionToken", resolved === null ? null : (token ?? null));
    await next();
};

export const requireLogin: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (c.get("user") === null) throw unauthorized();
    await next();
};

export const setSessionCookie = (c: Context, token: string): void => {
    setCookie(c, config.auth.cookieName, token, {
        httpOnly: true,
        secure: config.auth.cookieSecure,
        sameSite: "Lax",
        path: "/",
        maxAge: Math.floor(config.auth.sessionTtlMs / 1000),
    });
};

export const clearSessionCookie = (c: Context): void => {
    deleteCookie(c, config.auth.cookieName, { path: "/", secure: config.auth.cookieSecure });
};

/**
 * Client IP for the rate limit.
 *
 * Reason: behind Caddy the real client is in the first X-Forwarded-For entry
 * (Caddy replaces the header as long as the sender is not a trusted_proxy).
 * Without a proxy (tests, dev) there is no header - then "direct" counts.
 */
export const clientIp = (c: Context): string => {
    const forwarded = c.req.header("x-forwarded-for");
    const first = forwarded?.split(",")[0]?.trim();
    return first === undefined || first === "" ? "direct" : first;
};
