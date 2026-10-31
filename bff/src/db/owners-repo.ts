/**
 * Repository fuer Besitzer und ihre Zuordnung zu Figuren.
 *
 * Urspruenglich "Multi-User light" (Schema v2): freie Namen ohne Login. Seit
 * Schema v3 (ADR 0002) kann ein Besitzer mit einem Benutzerkonto verknuepft
 * sein (users.owner_id) - die Zuordnung selbst bleibt unveraendert hier.
 *
 * Aktuell gilt **ein Besitzer je Figur** (n:1). Die Tabelle darunter ist aber
 * schon n:m (siehe Migration 2): der Unterschied ist allein der UNIQUE-Index auf
 * tonie_uid. Deshalb wird hier ueberall ueber die Zuordnungstabelle gearbeitet
 * und nicht ueber eine Spalte an `tonies` - eine spaetere Freigabe fuer geteilte
 * Figuren ist dann eine Migration ohne Datenumbau.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Owner {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Anzahl zugeordneter Figuren. Nur bei list() gefuellt. */
    tonieCount?: number;
    /** Verknuepftes Konto (ADR 0002); null = Besitzer ohne Login. Nur bei list() gefuellt. */
    userId?: number | null;
    username?: string | null;
}

/** Eine Figur mit ihrem Besitzer - fuer die Uebersicht, die alles auf einmal braucht. */
export interface OwnerAssignment {
    tonieUid: string;
    ownerId: number;
    ownerName: string;
    color: string | null;
    /** Namen der Mitbesitzer (geteilte Tonies), leer wenn nicht geteilt. */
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

/** SQLite meldet Verstoesse gegen den UNIQUE-Index als SQLITE_CONSTRAINT_UNIQUE. */
export class DuplicateOwnerError extends Error {
    constructor(name: string) {
        super(`Es gibt bereits einen Besitzer namens '${name}'.`);
        this.name = "DuplicateOwnerError";
    }
}

/** Der Besitzer haengt an einem Konto und darf erst nach dessen Loeschung weg. */
export class OwnerHasAccountError extends Error {
    constructor(id: number) {
        super(`Besitzer ${id} ist mit einem Benutzerkonto verknuepft - erst das Konto loeschen.`);
        this.name = "OwnerHasAccountError";
    }
}

const isUniqueViolation = (err: unknown): boolean =>
    err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

export const ownersRepo = {
    /** Alle Besitzer alphabetisch, jeweils mit Anzahl zugeordneter Figuren. */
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
     * Legt einen Besitzer an.
     *
     * @throws DuplicateOwnerError wenn der Name (case-insensitiv) schon existiert.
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
     * Benennt einen Besitzer um bzw. faerbt ihn neu.
     *
     * @returns Der geaenderte Besitzer, oder null wenn es ihn nicht gibt.
     * @throws DuplicateOwnerError bei Namenskollision.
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
     * Loescht einen Besitzer. Zuordnungen verschwinden per ON DELETE CASCADE mit -
     * die Figuren bleiben, sie haben danach nur keinen Besitzer mehr.
     *
     * @returns true, wenn tatsaechlich eine Zeile entfernt wurde.
     */
    remove(id: number, db: Database = getDb()): boolean {
        if (db.query("SELECT 1 FROM users WHERE owner_id = ?").get(id) !== null) {
            throw new OwnerHasAccountError(id);
        }
        const row = db.query("DELETE FROM owners WHERE id = ? RETURNING id").get(id) as { id: number } | null;
        return row !== null;
    },

    /**
     * Besitzer einer Figur.
     *
     * @returns Der Besitzer, oder null wenn die Figur keinem zugeordnet ist.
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

    /** Alle, denen die Figur gehoert: Hauptbesitzer und Mitbesitzer (geteilte Tonies). */
    ownerIdsForTonie(tonieUid: string, db: Database = getDb()): number[] {
        const rows = db.query("SELECT owner_id FROM tonie_owners WHERE tonie_uid = ?").all(tonieUid) as { owner_id: number }[];
        return rows.map((row) => row.owner_id);
    },

    /** Mitbesitzer einer Figur (ohne den Hauptbesitzer). */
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
     * Setzt die Mitbesitzer einer Figur (ersetzt die bisherigen).
     *
     * @throws Error wenn die Figur keinen Hauptbesitzer hat - geteilt wird nur,
     *         was jemandem gehoert. Der Hauptbesitzer selbst wird ignoriert.
     */
    setSharesForTonie(tonieUid: string, ownerIds: number[], db: Database = getDb()): Owner[] {
        db.transaction(() => {
            const primary = db
                .query("SELECT owner_id FROM tonie_owners WHERE tonie_uid = ? AND role = 'primary'")
                .get(tonieUid) as { owner_id: number } | null;
            if (primary === null && ownerIds.length > 0) throw new Error("Figur ohne Besitzer laesst sich nicht teilen.");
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

    /** Figuren eines Besitzers (nur die RUIDs - die Details holt das Frontend vom Core). */
    listToniesForOwner(ownerId: number, db: Database = getDb()): string[] {
        const rows = db
            .query("SELECT tonie_uid FROM tonie_owners WHERE owner_id = ? ORDER BY tonie_uid")
            .all(ownerId) as { tonie_uid: string }[];
        return rows.map((row) => row.tonie_uid);
    },

    /**
     * Alle Zuordnungen auf einmal.
     *
     * Reason: die Uebersicht zeigt an jeder Karte den Besitzer. Ein Aufruf je
     * Figur waere bei 50 Figuren 50 Requests - deshalb einer fuer alle.
     */
    listAssignments(db: Database = getDb(), ownerId?: number): OwnerAssignment[] {
        // Reason: je Figur eine Zeile mit dem Hauptbesitzer - die Karte zeigt ihn;
        // Mitbesitzer kommen als Liste dazu. Ein Benutzer sieht Figuren, die ihm
        // gehoeren oder mit ihm geteilt sind.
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
     * Setzt den Besitzer einer Figur.
     *
     * @param ownerId Neuer Besitzer, oder null um die Zuordnung zu loesen.
     * @returns Der Besitzer nach der Aenderung (null = keiner).
     */
    setForTonie(tonieUid: string, ownerId: number | null, db: Database = getDb()): Owner | null {
        db.transaction(() => {
            // Reason: "setzen" ersetzt den Hauptbesitzer; Mitbesitzer bleiben. War
            // der neue schon Mitbesitzer, wird er dafuer befoerdert. "Niemand"
            // loest die Figur ganz - geteilt wird nur, was jemandem gehoert.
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
     * Loest die Zuordnung einer Figur.
     *
     * @returns true, wenn es eine Zuordnung gab.
     */
    clearForTonie(tonieUid: string, db: Database = getDb()): boolean {
        const row = db
            .query("DELETE FROM tonie_owners WHERE tonie_uid = ? RETURNING tonie_uid")
            .get(tonieUid) as { tonie_uid: string } | null;
        return row !== null;
    },
};
