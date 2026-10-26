/**
 * Session-Cookie und Benutzerkontext (ADR 0002, Entscheidung 1).
 *
 * `loadSession` laeuft fuer jede Anfrage und legt den eingeloggten Benutzer in
 * den Hono-Kontext - erzwingt aber nichts. Erzwungen wird in `requireLogin`
 * bzw. ueber die Rechte-Tabelle (bff-policy.ts).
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

/** Der eingeloggte Benutzer oder null. */
export const optionalUser = (c: Context): User | null => (c as Context<AppEnv>).get("user") ?? null;

/**
 * Der eingeloggte Benutzer.
 *
 * @throws 401, wenn niemand eingeloggt ist.
 */
export const currentUser = (c: Context): User => {
    const user = optionalUser(c);
    if (user === null) throw unauthorized();
    return user;
};

export const unauthorized = () => httpError(401, "unauthorized", "Bitte zuerst anmelden.");
export const forbidden = (message = "Dafuer fehlen die Rechte.") => httpError(403, "forbidden", message);

export const isAdmin = (user: User | null): boolean => user !== null && user.role === "admin";

/**
 * Liest das Cookie und loest es zu Session und Benutzer auf.
 *
 * Deaktivierte Konten gelten als nicht eingeloggt, ihre Session wird entfernt.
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
 * Client-IP fuer das Rate-Limit.
 *
 * Reason: hinter Caddy steht der echte Client im ersten X-Forwarded-For-Eintrag
 * (Caddy ersetzt den Header, solange der Absender kein trusted_proxy ist).
 * Ohne Proxy (Tests, Dev) gibt es keinen Header - dann zaehlt "direct".
 */
export const clientIp = (c: Context): string => {
    const forwarded = c.req.header("x-forwarded-for");
    const first = forwarded?.split(",")[0]?.trim();
    return first === undefined || first === "" ? "direct" : first;
};
