/**
 * Login-Ablauf: Passwort pruefen, Sperren beachten, Session ausstellen.
 *
 * Getrennt von der Route, damit die Sperrlogik ohne HTTP testbar ist.
 */

import { config } from "../config.ts";
import { usersRepo, type User } from "../db/users-repo.ts";
import { sessionsRepo, newToken } from "../db/sessions-repo.ts";
import { verifyPassword, burnPasswordCheck } from "../lib/passwords.ts";
import { FailureLimiter } from "./rate-limit.ts";

export type LoginResult =
    | { ok: true; user: User; token: string }
    | { ok: false; reason: "invalid" | "locked" | "rate_limited"; lockedUntil?: string };

export const ipLimiter = new FailureLimiter(
    () => config.auth.ipMaxFailures,
    () => config.auth.ipWindowMs
);

/**
 * Prueft Zugangsdaten und legt bei Erfolg eine Session an.
 *
 * Reihenfolge mit Absicht: erst das IP-Limit (billig), dann die Kontosperre,
 * dann das teure Passwort-Hashing. Unbekannte Namen und deaktivierte Konten
 * antworten wie ein falsches Passwort - mit gleich langer Rechenzeit.
 */
export const login = async (
    username: string,
    password: string,
    meta: { ip: string; userAgent?: string | null }
): Promise<LoginResult> => {
    if (ipLimiter.isBlocked(meta.ip)) return { ok: false, reason: "rate_limited" };

    const user = usersRepo.findByUsername(username);
    if (user === null || user.disabled) {
        await burnPasswordCheck(password);
        ipLimiter.recordFailure(meta.ip);
        return { ok: false, reason: "invalid" };
    }

    const nowIso = new Date().toISOString();
    if (user.lockedUntil !== null) {
        if (user.lockedUntil > nowIso) return { ok: false, reason: "locked", lockedUntil: user.lockedUntil };
        // Reason: Sperre abgelaufen - Zaehler zuruecksetzen, sonst sperrte
        // schon der naechste einzelne Tippfehler wieder fuer 15 Minuten.
        usersRepo.update(user.id, { unlock: true });
    }

    if (!(await verifyPassword(password, user.passwordHash))) {
        ipLimiter.recordFailure(meta.ip);
        const lockUntil = new Date(Date.now() + config.auth.lockMs).toISOString();
        usersRepo.recordFailedLogin(user.id, config.auth.maxFailedLogins, lockUntil);
        const after = usersRepo.get(user.id);
        if (after?.lockedUntil !== null && after?.lockedUntil !== undefined && after.lockedUntil > nowIso) {
            return { ok: false, reason: "locked", lockedUntil: after.lockedUntil };
        }
        return { ok: false, reason: "invalid" };
    }

    usersRepo.recordSuccessfulLogin(user.id);
    const token = newToken();
    sessionsRepo.create(token, user.id, config.auth.sessionTtlMs, { ip: meta.ip, userAgent: meta.userAgent });
    return { ok: true, user: usersRepo.get(user.id) as User, token };
};
