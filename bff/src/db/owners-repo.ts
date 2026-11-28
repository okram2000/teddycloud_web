/**
 * Repository for owners and their assignment to figures.
 *
 * Originally "multi-user light" (schema v2): free-form names without login.
 * Since schema v3 (ADR 0002) an owner can be linked to a user account
 * (users.owner_id) - the assignment itself stays here unchanged.
 *
 * Currently **one owner per figure** applies (n:1). The underlying table,
 * however, is already n:m (see migration 2): the only difference is the UNIQUE
 * index on tonie_uid. That is why everything here goes through the assignment
 * table and not through a column on `tonies` - enabling shared figures later
 * is then a migration without restructuring data.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Owner {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Number of assigned figures. Only filled by list(). */
    tonieCount?: number;
    /** Linked account (ADR 0002); null = owner without login. Only filled by list(). */
    userId?: number | null;
    username?: string | null;
}

/** A figure with its owner - for the overview, which needs everything at once. */
export interface OwnerAssignment {
    tonieUid: string;
    ownerId: number;
    ownerName: string;
    color: string | null;
    /** Names of the co-owners (shared tonies), empty if not shared. */
    sharedWith: string[];
}

interface OwnerRow {
    id: number;
    name: string;
    color: string | null;
    created_at: string;
    tonie_count?: number;
    user_id?: number | null;
    username?: string | null;
}

const toOwner = (row: OwnerRow): Owner => ({
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
    ...(row.tonie_count === undefined ? {} : { tonieCount: row.tonie_count }),
    ...(row.user_id === undefined ? {} : { userId: row.user_id, username: row.username ?? null }),
});

/** SQLite reports violations of the UNIQUE index as SQLITE_CONSTRAINT_UNIQUE. */
export class DuplicateOwnerError extends Error {
    constructor(name: string) {
        super(`An owner named '${name}' already exists.`);
        this.name = "DuplicateOwnerError";
    }
}

/** The owner is linked to an account and may only be removed after that account is deleted. */
export class OwnerHasAccountError extends Error {
    constructor(id: number) {
        super(`Owner ${id} is linked to a user account - delete the account first.`);
        this.name = "OwnerHasAccountError";
    }
}

const isUniqueViolation = (err: unknown): boolean =>
    err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

export const ownersRepo = {
    /** All owners alphabetically, each with the number of assigned figures. */
    list(db: Database = getDb()): Owner[] {
        const rows = db
            .query(
                `SELECT o.*, COUNT(t.tonie_uid) AS tonie_count, u.id AS user_id, u.username
                 FROM owners o
                 LEFT JOIN tonie_owners t ON t.owner_id = o.id
                 LEFT JOIN users u ON u.owner_id = o.id
                 GROUP BY o.id
                 ORDER BY o.name COLLATE NOCASE ASC`
            )
            .all() as OwnerRow[];
        return rows.map(toOwner);
    },

    get(id: number, db: Database = getDb()): Owner | null {
        const row = db.query("SELECT * FROM owners WHERE id = ?").get(id) as OwnerRow | null;
        return row === null ? null : toOwner(row);
    },

    /**
     * Creates an owner.
     *
     * @throws DuplicateOwnerError if the name (case-insensitive) already exists.
     */
    create(name: string, color: string | null, db: Database = getDb()): Owner {
        try {
            const row = db
                .query("INSERT INTO owners (name, color, created_at) VALUES (?, ?, ?) RETURNING *")
                .get(name, color, new Date().toISOString()) as OwnerRow;
            return toOwner(row);
        } catch (err) {
            if (isUniqueViolation(err)) throw new DuplicateOwnerError(name);
            throw err;
        }
    },

    /**
     * Renames and/or recolors an owner.
     *
     * @returns The changed owner, or null if it does not exist.
     * @throws DuplicateOwnerError on a name collision.
     */
    update(id: number, patch: { name?: string; color?: string | null }, db: Database = getDb()): Owner | null {
        const existing = this.get(id, db);
        if (existing === null) return null;

        const name = patch.name ?? existing.name;
        const color = patch.color === undefined ? existing.color : patch.color;

        try {
            const row = db
                .query("UPDATE owners SET name = ?, color = ? WHERE id = ? RETURNING *")
                .get(name, color, id) as OwnerRow | null;
            return row === null ? null : toOwner(row);
        } catch (err) {
            if (isUniqueViolation(err)) throw new DuplicateOwnerError(name);
            throw err;
        }
    },

    /**
     * Deletes an owner. Assignments are removed via ON DELETE CASCADE - the
     * figures remain, they just have no owner afterwards.
     *
     * @returns true if a row was actually removed.
     */
    remove(id: number, db: Database = getDb()): boolean {
        if (db.query("SELECT 1 FROM users WHERE owner_id = ?").get(id) !== null) {
            throw new OwnerHasAccountError(id);
        }
        const row = db.query("DELETE FROM owners WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /**
     * Owner of a figure.
     *
     * @returns The owner, or null if the figure is not assigned to anyone.
     */
    getForTonie(tonieUid: string, db: Database = getDb()): Owner | null {
        const row = db
            .query(
                `SELECT o.* FROM owners o
                 JOIN tonie_owners t ON t.owner_id = o.id
                 WHERE t.tonie_uid = ?
                 ORDER BY t.role ASC, o.name COLLATE NOCASE ASC
                 LIMIT 1`
            )
            .get(tonieUid) as OwnerRow | null;
        return row === null ? null : toOwner(row);
    },

    /** Everyone who owns the figure: primary owner and co-owners (shared tonies). */
    ownerIdsForTonie(tonieUid: string, db: Database = getDb()): number[] {
        const rows = db.query("SELECT owner_id FROM tonie_owners WHERE tonie_uid = ?").all(tonieUid) as { owner_id: number }[];
        return rows.map((row) => row.owner_id);
    },

    /** Co-owners of a figure (excluding the primary owner). */
    listSharesForTonie(tonieUid: string, db: Database = getDb()): Owner[] {
        const rows = db
            .query(
                `SELECT o.* FROM owners o JOIN tonie_owners t ON t.owner_id = o.id
                 WHERE t.tonie_uid = ? AND t.role = 'shared' ORDER BY o.name COLLATE NOCASE`
            )
            .all(tonieUid) as OwnerRow[];
        return rows.map(toOwner);
    },

    /**
     * Sets the co-owners of a figure (replaces the previous ones).
     *
     * @throws Error if the figure has no primary owner - only what belongs to
     *         someone can be shared. The primary owner itself is ignored.
     */
    setSharesForTonie(tonieUid: string, ownerIds: number[], db: Database = getDb()): Owner[] {
        db.transaction(() => {
            const primary = db
                .query("SELECT owner_id FROM tonie_owners WHERE tonie_uid = ? AND role = 'primary'")
                .get(tonieUid) as { owner_id: number } | null;
            if (primary === null && ownerIds.length > 0) throw new Error("A figure without an owner cannot be shared.");
            db.query("DELETE FROM tonie_owners WHERE tonie_uid = ? AND role = 'shared'").run(tonieUid);
            const now = new Date().toISOString();
            for (const id of new Set(ownerIds)) {
                if (id === primary?.owner_id) continue;
                db.query("INSERT INTO tonie_owners (tonie_uid, owner_id, role, created_at) VALUES (?, ?, 'shared', ?)").run(
                    tonieUid,
                    id,
                    now
                );
            }
        })();
        return this.listSharesForTonie(tonieUid, db);
    },

    /** Figures of an owner (RUIDs only - the frontend fetches the details from the core). */
    listToniesForOwner(ownerId: number, db: Database = getDb()): string[] {
        const rows = db
            .query("SELECT tonie_uid FROM tonie_owners WHERE owner_id = ? ORDER BY tonie_uid")
            .all(ownerId) as { tonie_uid: string }[];
        return rows.map((row) => row.tonie_uid);
    },

    /**
     * All assignments at once.
     *
     * Reason: the overview shows the owner on every card. One call per figure
     * would mean 50 requests for 50 figures - hence one for all.
     */
    listAssignments(db: Database = getDb(), ownerId?: number): OwnerAssignment[] {
        // Reason: one row per figure with the primary owner - the card shows it;
        // co-owners are added as a list. A user sees figures they own or that
        // are shared with them.
        const rows = db
            .query(
                `SELECT t.tonie_uid, o.id AS owner_id, o.name AS owner_name, o.color,
                        (SELECT json_group_array(so.name) FROM tonie_owners s JOIN owners so ON so.id = s.owner_id
                          WHERE s.tonie_uid = t.tonie_uid AND s.role = 'shared') AS shared_with
                 FROM tonie_owners t
                 JOIN owners o ON o.id = t.owner_id
                 WHERE t.role = 'primary'
                   AND (?1 IS NULL OR EXISTS (SELECT 1 FROM tonie_owners x WHERE x.tonie_uid = t.tonie_uid AND x.owner_id = ?1))
                 ORDER BY t.tonie_uid`
            )
            .all(ownerId ?? null) as {
            tonie_uid: string;
            owner_id: number;
            owner_name: string;
            color: string | null;
            shared_with: string;
        }[];
        return rows.map((row) => ({
            tonieUid: row.tonie_uid,
            ownerId: row.owner_id,
            ownerName: row.owner_name,
            color: row.color,
            sharedWith: JSON.parse(row.shared_with) as string[],
        }));
    },

    /**
     * Sets the owner of a figure.
     *
     * @param ownerId New owner, or null to remove the assignment.
     * @returns The owner after the change (null = none).
     */
    setForTonie(tonieUid: string, ownerId: number | null, db: Database = getDb()): Owner | null {
        db.transaction(() => {
            // Reason: "set" replaces the primary owner; co-owners stay. If the new
            // one already was a co-owner, they are promoted. "Nobody" detaches the
            // figure completely - only what belongs to someone can be shared.
            if (ownerId === null) {
                db.query("DELETE FROM tonie_owners WHERE tonie_uid = ?").run(tonieUid);
            } else {
                db.query("DELETE FROM tonie_owners WHERE tonie_uid = ? AND (role = 'primary' OR owner_id = ?)").run(
                    tonieUid,
                    ownerId
                );
                db.query(
                    "INSERT INTO tonie_owners (tonie_uid, owner_id, role, created_at) VALUES (?, ?, 'primary', ?)"
                ).run(tonieUid, ownerId, new Date().toISOString());
            }
        })();
        return this.getForTonie(tonieUid, db);
    },

    /**
     * Removes the assignment of a figure.
     *
     * @returns true if there was an assignment.
     */
    clearForTonie(tonieUid: string, db: Database = getDb()): boolean {
        const row = db
            .query("DELETE FROM tonie_owners WHERE tonie_uid = ? RETURNING tonie_uid")
            .get(tonieUid) as { tonie_uid: string } | null;
        return row !== null;
    },
};
