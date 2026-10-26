/**
 * Anmeldung und eigenes Konto (ADR 0002).
 *
 *   POST /api/v2/auth/login      Benutzername + Passwort -> Session-Cookie
 *   POST /api/v2/auth/logout     Session beenden
 *   GET  /api/v2/auth/me         Wer bin ich? (401 ohne Login)
 *   POST /api/v2/auth/password   Eigenes Passwort aendern
 */

import { Hono } from "hono";
import { z } from "zod";
import { usersRepo } from "../db/users-repo.ts";
import { sessionsRepo } from "../db/sessions-repo.ts";
import { hashPassword, verifyPassword, passwordPolicyError, MAX_PASSWORD_LENGTH } from "../lib/passwords.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, httpError } from "../lib/http-errors.ts";
import { login } from "../auth/login.ts";
import {
    clearSessionCookie,
    clientIp,
    currentUser,
    setSessionCookie,
    type AppEnv,
} from "../auth/session.ts";

const loginSchema = z.object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

const passwordSchema = z.object({
    currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
    newPassword: z.string().max(MAX_PASSWORD_LENGTH),
});

export const authRoutes = new Hono<AppEnv>();

authRoutes.post("/auth/login", async (c) => {
    const input = await parseBody(c, loginSchema);
    const result = await login(input.username, input.password, {
        ip: clientIp(c),
        userAgent: c.req.header("user-agent") ?? null,
    });

    if (!result.ok) {
        if (result.reason === "rate_limited") {
            throw httpError(429, "rate_limited", "Zu viele Fehlversuche. Bitte spaeter erneut versuchen.");
        }
        if (result.reason === "locked") {
            throw httpError(423, "account_locked", "Konto voruebergehend gesperrt.", {
                lockedUntil: result.lockedUntil,
            });
        }
        throw httpError(401, "invalid_credentials", "Benutzername oder Passwort falsch.");
    }

    setSessionCookie(c, result.token);
    return c.json({ user: result.user });
});

authRoutes.post("/auth/logout", (c) => {
    const token = c.get("sessionToken");
    if (token !== null) sessionsRepo.removeByToken(token);
    clearSessionCookie(c);
    return c.body(null, 204);
});

authRoutes.get("/auth/me", (c) => c.json({ user: currentUser(c) }));

authRoutes.post("/auth/password", async (c) => {
    const user = currentUser(c);
    const input = await parseBody(c, passwordSchema);

    const policy = passwordPolicyError(input.newPassword);
    if (policy !== null) throw badRequest(policy);

    const secret = usersRepo.getWithSecret(user.id);
    if (secret === null || !(await verifyPassword(input.currentPassword, secret.passwordHash))) {
        throw httpError(403, "wrong_password", "Das aktuelle Passwort stimmt nicht.");
    }

    usersRepo.update(user.id, { passwordHash: await hashPassword(input.newPassword) });
    // Reason: wer sein Passwort aendert, weil es bekannt wurde, will alle
    // anderen Geraete abmelden - die eigene Sitzung bleibt bestehen.
    sessionsRepo.removeForUser(user.id, c.get("session")?.tokenHash ?? null);
    return c.body(null, 204);
});
