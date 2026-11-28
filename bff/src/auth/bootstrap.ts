/**
 * First admin without a default password (ADR 0002).
 *
 * On startup: if BFF_BOOTSTRAP_ADMIN_USER and a password are set
 * (BFF_BOOTSTRAP_ADMIN_PASSWORD or ..._PASSWORD_FILE for Docker secrets)
 * and there is **no** admin yet, it is created. If one already exists,
 * nothing happens - the variables can be removed after the first start.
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

/** true if at least one admin account exists (including disabled ones). */
export const hasAdmin = (): boolean => usersRepo.list().some((user) => user.role === "admin");

/**
 * Creates an admin.
 *
 * @throws Error if the password is too weak or the name is taken.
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
            message: hasAdmin() ? "Admin exists." : "No admin exists - create one via the CLI (bun src/cli.ts create-admin).",
        };
    }
    if (hasAdmin()) return { created: null, message: "Admin exists, bootstrap variables ignored." };

    const password = readPassword(env);
    if (password === null) {
        return { created: null, message: "BFF_BOOTSTRAP_ADMIN_USER is set but no password - nothing created." };
    }
    const created = await createAdmin(username, password);
    return { created, message: `Bootstrap admin '${created.username}' created.` };
};
