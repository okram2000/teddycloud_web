/**
 * Repository for user accounts.
 *
 * A user is an owner with a login (ADR 0002): every account is linked to
 * exactly one record in `owners`, through which tonies and boxes are assigned
 * as well. If an account is created without an existing owner, the owner is
 * created along with it.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export type Role = "admin" | "user";

export interface User {
    id: number;
    username: string;
    role: Role;
    ownerId: number;
    /** Name of the linked owner (shown in lists and notices). */
    ownerName: string;
    disabled: boolean;
    libraryWrite: boolean;
    lockedUntil: string | null;
    lastLoginAt: string | null;
    createdAt: string;
    updatedAt: string;
}

/** Internal only: with hash and counter for the login path. */
export interface UserWithSecret extends User {
    passwordHash: string;
    failedLogins: number;
}

interface UserRow {
    id: number;
    username: string;
    password_hash: string;
    role: Role;
    owner_id: number;
    owner_name: string;
    disabled: number;
    library_write: number;
    failed_logins: number;
    locked_until: string | null;
    last_login_at: string | null;
    created_at: string;
    updated_at: string;
}

const SELECT = `SELECT u.*, o.name AS owner_name FROM users u JOIN owners o ON o.id = u.owner_id`;

const toUser = (row: UserRow): User => ({
    id: row.id,
    username: row.username,
    role: row.role,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    disabled: row.disabled === 1,
    libraryWrite: row.library_write === 1,
    lockedUntil: row.locked_until,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const toUserWithSecret = (row: UserRow): UserWithSecret => ({
    ...toUser(row),
    passwordHash: row.password_hash,
    failedLogins: row.failed_logins,
});

export class DuplicateUserError extends Error {
    constructor(username: string) {
        super(`A user named '${username}' already exists.`);
        this.name = "DuplicateUserError";
    }
}

/** The chosen owner already has an account. */
export class OwnerTakenError extends Error {
    constructor(ownerId: number) {
        super(`Owner ${ownerId} is already linked to an account.`);
        this.name = "OwnerTakenError";
    }
}

const isUniqueViolation = (err: unknown, index: string): boolean =>
    err instanceof Error && /UNIQUE constraint failed/i.test(err.message) && err.message.includes(index);

const now = (): string => new Date().toISOString();

export interface CreateUserInput {
    username: string;
    passwordHash: string;
    role: Role;
    /** Existing owner; if omitted, one is created with the username. */
    ownerId?: number;
    libraryWrite?: boolean;
}

export interface UpdateUserInput {
    /** New login name; the owner with the same name is renamed too (see update). */
    username?: string;
    role?: Role;
    disabled?: boolean;
    libraryWrite?: boolean;
    passwordHash?: string;
    /** true resets failed attempts and the lock. */
    unlock?: boolean;
}

export const usersRepo = {
    list(db: Database = getDb()): User[] {
        const rows = db.query(`${SELECT} ORDER BY u.username COLLATE NOCASE`).all() as UserRow[];
        return rows.map(toUser);
    },

    get(id: number, db: Database = getDb()): User | null {
        const row = db.query(`${SELECT} WHERE u.id = ?`).get(id) as UserRow | null;
        return row === null ? null : toUser(row);
    },

    getWithSecret(id: number, db: Database = getDb()): UserWithSecret | null {
        const row = db.query(`${SELECT} WHERE u.id = ?`).get(id) as UserRow | null;
        return row === null ? null : toUserWithSecret(row);
    },

    findByUsername(username: string, db: Database = getDb()): UserWithSecret | null {
        const row = db
            .query(`${SELECT} WHERE u.username = ? COLLATE NOCASE`)
            .get(username) as UserRow | null;
        return row === null ? null : toUserWithSecret(row);
    },

    findByOwner(ownerId: number, db: Database = getDb()): User | null {
        const row = db.query(`${SELECT} WHERE u.owner_id = ?`).get(ownerId) as UserRow | null;
        return row === null ? null : toUser(row);
    },

    countActiveAdmins(db: Database = getDb()): number {
        const row = db
            .query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0")
            .get() as { n: number };
        return row.n;
    },

    /**
     * Creates an account, with an owner if needed - in one transaction.
     *
     * @throws DuplicateUserError on a name collision (case-insensitive).
     * @throws OwnerTakenError if the owner already has an account.
     */
    create(input: CreateUserInput, db: Database = getDb()): User {
        const stamp = now();
        const run = db.transaction((): number => {
            let ownerId = input.ownerId;
            if (ownerId === undefined) {
                // Reason: if an owner with the same name and no account already
                // exists (from the v2 era), it is reused instead of duplicated -
                // so its tonies automatically end up with the new account.
                const existing = db
                    .query(
                        `SELECT o.id FROM owners o LEFT JOIN users u ON u.owner_id = o.id
                         WHERE o.name = ? COLLATE NOCASE AND u.id IS NULL`
                    )
                    .get(input.username) as { id: number } | null;
                ownerId =
                    existing?.id ??
                    (
                        db
                            .query("INSERT INTO owners (name, color, created_at) VALUES (?, NULL, ?) RETURNING id")
                            .get(input.username, stamp) as { id: number }
                    ).id;
            }
            const row = db
                .query(
                    `INSERT INTO users (username, password_hash, role, owner_id, library_write,
                                        password_changed_at, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
                )
                .get(
                    input.username,
                    input.passwordHash,
                    input.role,
                    ownerId,
                    input.libraryWrite ? 1 : 0,
                    stamp,
                    stamp,
                    stamp
                ) as { id: number };
            return row.id;
        });

        try {
            const id = run();
            return this.get(id, db) as User;
        } catch (err) {
            if (isUniqueViolation(err, "users.username")) throw new DuplicateUserError(input.username);
            if (isUniqueViolation(err, "users.owner_id")) throw new OwnerTakenError(input.ownerId ?? 0);
            if (isUniqueViolation(err, "owners.name")) throw new DuplicateUserError(input.username);
            throw err;
        }
    },

    /**
     * @returns The changed account, or null if it does not exist.
     * @throws DuplicateUserError if the new name is already taken (case-insensitive).
     */
    update(id: number, patch: UpdateUserInput, db: Database = getDb()): User | null {
        const sets: string[] = [];
        const values: (string | number | null)[] = [];
        if (patch.username !== undefined) {
            sets.push("username = ?");
            values.push(patch.username);
        }
        if (patch.role !== undefined) {
            sets.push("role = ?");
            values.push(patch.role);
        }
        if (patch.disabled !== undefined) {
            sets.push("disabled = ?");
            values.push(patch.disabled ? 1 : 0);
        }
        if (patch.libraryWrite !== undefined) {
            sets.push("library_write = ?");
            values.push(patch.libraryWrite ? 1 : 0);
        }
        if (patch.passwordHash !== undefined) {
            sets.push("password_hash = ?", "password_changed_at = ?");
            values.push(patch.passwordHash, now());
        }
        if (patch.unlock) {
            sets.push("failed_logins = 0", "locked_until = NULL");
        }
        sets.push("updated_at = ?");
        values.push(now(), id);

        const run = db.transaction((): boolean => {
            const before = this.get(id, db);
            if (before === null) return false;
            db.query(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...values);
            // Reason: on creation the owner is named like the account. If it still
            // has the old name, it follows the rename - otherwise tonie lists and
            // filters would keep showing the old name. A manually chosen owner name
            // is kept, as is the case when another owner already has the new name.
            if (
                patch.username !== undefined &&
                before.ownerName.toLowerCase() === before.username.toLowerCase()
            ) {
                const clash = db
                    .query("SELECT id FROM owners WHERE name = ? COLLATE NOCASE AND id <> ?")
                    .get(patch.username, before.ownerId);
                if (clash === null) {
                    db.query("UPDATE owners SET name = ? WHERE id = ?").run(patch.username, before.ownerId);
                }
            }
            return true;
        });

        try {
            return run() ? this.get(id, db) : null;
        } catch (err) {
            if (patch.username !== undefined && isUniqueViolation(err, "users.username")) {
                throw new DuplicateUserError(patch.username);
            }
            throw err;
        }
    },

    /**
     * Deletes an account. The owner remains with all its tonies and boxes.
     *
     * @returns true if an account was removed.
     */
    remove(id: number, db: Database = getDb()): boolean {
        return db.query("DELETE FROM users WHERE id = ? RETURNING id").get(id) !== null;
    },

    /** Counts a failed login; from `maxAttempts` on, the account is locked until `lockUntil`. */
    recordFailedLogin(id: number, maxAttempts: number, lockUntil: string, db: Database = getDb()): void {
        db.query(
            `UPDATE users SET failed_logins = failed_logins + 1,
                    locked_until = CASE WHEN failed_logins + 1 >= ? THEN ? ELSE locked_until END
             WHERE id = ?`
        ).run(maxAttempts, lockUntil, id);
    },

    recordSuccessfulLogin(id: number, db: Database = getDb()): void {
        db.query("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?").run(
            now(),
            id
        );
    },
};
