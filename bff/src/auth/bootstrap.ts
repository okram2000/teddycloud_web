/**
 * Erster Admin ohne Default-Passwort (ADR 0002).
 *
 * Beim Start: sind BFF_BOOTSTRAP_ADMIN_USER und ein Passwort gesetzt
 * (BFF_BOOTSTRAP_ADMIN_PASSWORD oder ..._PASSWORD_FILE fuer Docker-Secrets)
 * und gibt es noch **keinen** Admin, wird er angelegt. Gibt es schon einen,
 * passiert nichts - die Variablen koennen nach dem ersten Start wieder weg.
 */

import { readFileSync } from "node:fs";
import { usersRepo, type User } from "../db/users-repo.ts";
import { hashPassword, passwordPolicyError } from "../lib/passwords.ts";

export interface BootstrapResult {
    created: User | null;
    message: string;
}

const readPassword = (env: Record<string, string | undefined>): string | null => {
    const direct = env.BFF_BOOTSTRAP_ADMIN_PASSWORD;
    if (direct !== undefined && direct !== "") return direct;
    const file = env.BFF_BOOTSTRAP_ADMIN_PASSWORD_FILE;
    if (file !== undefined && file !== "") return readFileSync(file, "utf8").replace(/\r?\n$/, "");
    return null;
};

/** true, wenn es mindestens ein Admin-Konto gibt (auch deaktiviert). */
export const hasAdmin = (): boolean => usersRepo.list().some((user) => user.role === "admin");

/**
 * Legt einen Admin an.
 *
 * @throws Error bei zu schwachem Passwort oder vergebenem Namen.
 */
export const createAdmin = async (username: string, password: string): Promise<User> => {
    const policy = passwordPolicyError(password);
    if (policy !== null) throw new Error(policy);
    return usersRepo.create({ username, passwordHash: await hashPassword(password), role: "admin" });
};

export const bootstrapAdminFromEnv = async (
    env: Record<string, string | undefined> = Bun.env
): Promise<BootstrapResult> => {
    const username = env.BFF_BOOTSTRAP_ADMIN_USER?.trim();
    if (username === undefined || username === "") {
        return {
            created: null,
            message: hasAdmin() ? "Admin vorhanden." : "Kein Admin vorhanden - per CLI anlegen (bun src/cli.ts create-admin).",
        };
    }
    if (hasAdmin()) return { created: null, message: "Admin vorhanden, Bootstrap-Variablen ignoriert." };

    const password = readPassword(env);
    if (password === null) {
        return { created: null, message: "BFF_BOOTSTRAP_ADMIN_USER gesetzt, aber kein Passwort - nichts angelegt." };
    }
    const created = await createAdmin(username, password);
    return { created, message: `Bootstrap-Admin '${created.username}' angelegt.` };
};
