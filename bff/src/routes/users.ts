/**
 * Benutzerverwaltung - nur fuer Admins (Rechte siehe auth/bff-policy.ts).
 *
 *   GET    /api/v2/users
 *   POST   /api/v2/users          { username, password, role, ownerId?, libraryWrite? }
 *   PATCH  /api/v2/users/:id      { username?, role?, disabled?, libraryWrite?, password?, unlock? }
 *   DELETE /api/v2/users/:id      Konto weg, Besitzer mit Tonies/Boxen bleibt
 */

import { Hono } from "hono";
import { z } from "zod";
import { usersRepo, DuplicateUserError, OwnerTakenError } from "../db/users-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { sessionsRepo } from "../db/sessions-repo.ts";
import { hashPassword, passwordPolicyError, MAX_PASSWORD_LENGTH } from "../lib/passwords.ts";
import { parseBody, parseIdParam } from "../lib/validate.ts";
import { badRequest, conflict, notFound } from "../lib/http-errors.ts";
import { currentUser, type AppEnv } from "../auth/session.ts";

/** Buchstaben (auch Umlaute), Ziffern, Punkt, Unterstrich, Bindestrich. */
const usernameSchema = z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}._-]{2,32}$/u, "2-32 Zeichen: Buchstaben, Ziffern, . _ -");

const roleSchema = z.enum(["admin", "user"]);

const createSchema = z.object({
    username: usernameSchema,
    password: z.string().max(MAX_PASSWORD_LENGTH),
    role: roleSchema.default("user"),
    ownerId: z.number().int().positive().optional(),
    libraryWrite: z.boolean().default(false),
});

const updateSchema = z
    .object({
        username: usernameSchema.optional(),
        role: roleSchema.optional(),
        disabled: z.boolean().optional(),
        libraryWrite: z.boolean().optional(),
        password: z.string().max(MAX_PASSWORD_LENGTH).optional(),
        unlock: z.boolean().optional(),
    })
    .refine((value) => Object.values(value).some((field) => field !== undefined), {
        message: "Es muss mindestens ein Feld geaendert werden",
    });

const checkPassword = (password: string): void => {
    const policy = passwordPolicyError(password);
    if (policy !== null) throw badRequest(policy);
};

export const usersRoutes = new Hono<AppEnv>();

usersRoutes.get("/users", (c) => c.json({ users: usersRepo.list() }));

usersRoutes.post("/users", async (c) => {
    const input = await parseBody(c, createSchema);
    checkPassword(input.password);
    if (input.ownerId !== undefined && ownersRepo.get(input.ownerId) === null) {
        throw notFound(`Keinen Besitzer ${input.ownerId}.`);
    }
    try {
        const user = usersRepo.create({
            username: input.username,
            passwordHash: await hashPassword(input.password),
            role: input.role,
            ownerId: input.ownerId,
            libraryWrite: input.libraryWrite,
        });
        return c.json(user, 201);
    } catch (err) {
        if (err instanceof DuplicateUserError || err instanceof OwnerTakenError) throw conflict(err.message);
        throw err;
    }
});

usersRoutes.patch("/users/:id", async (c) => {
    const id = parseIdParam(c.req.param("id"), "Benutzer-ID");
    const input = await parseBody(c, updateSchema);
    const target = usersRepo.get(id);
    if (target === null) throw notFound(`Keinen Benutzer ${id}.`);

    // Reason: der letzte aktive Admin darf sich nicht selbst aussperren -
    // sonst hilft nur noch die CLI auf dem Server.
    const losesAdmin =
        target.role === "admin" && !target.disabled && (input.role === "user" || input.disabled === true);
    if (losesAdmin && usersRepo.countActiveAdmins() <= 1) {
        throw conflict("Der letzte aktive Admin kann nicht herabgestuft oder deaktiviert werden.");
    }

    if (input.password !== undefined) checkPassword(input.password);
    let updated: ReturnType<typeof usersRepo.update>;
    try {
        updated = usersRepo.update(id, {
            username: input.username,
            role: input.role,
            disabled: input.disabled,
            libraryWrite: input.libraryWrite,
            unlock: input.unlock,
            passwordHash: input.password === undefined ? undefined : await hashPassword(input.password),
        });
    } catch (err) {
        if (err instanceof DuplicateUserError) throw conflict(err.message);
        throw err;
    }

    // Deaktivieren oder Passwort-Reset beendet alle Sitzungen des Kontos -
    // beim eigenen Konto bis auf die laufende, sonst sperrt sich der Admin aus.
    if (input.disabled === true || input.password !== undefined) {
        const keep = id === currentUser(c).id ? (c.get("session")?.tokenHash ?? null) : null;
        sessionsRepo.removeForUser(id, keep);
    }
    return c.json(updated);
});

usersRoutes.delete("/users/:id", (c) => {
    const id = parseIdParam(c.req.param("id"), "Benutzer-ID");
    if (id === currentUser(c).id) throw conflict("Das eigene Konto kann man nicht selbst loeschen.");
    const target = usersRepo.get(id);
    if (target === null) throw notFound(`Keinen Benutzer ${id}.`);
    if (target.role === "admin" && !target.disabled && usersRepo.countActiveAdmins() <= 1) {
        throw conflict("Der letzte aktive Admin kann nicht geloescht werden.");
    }
    usersRepo.remove(id);
    return c.body(null, 204);
});
