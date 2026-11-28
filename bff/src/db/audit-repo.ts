/**
 * Audit log: who did something consequential, and when (deletes, uploads, assignments).
 *
 * Append only, never modify. The username is stored as well so the entry stays
 * readable after the account has been deleted.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";
import type { User } from "./users-repo.ts";

export interface AuditEntry {
    id: number;
    userId: number | null;
    username: string;
    action: string;
    subject: string;
    detail: unknown;
    createdAt: string;
}

interface AuditRow {
    id: number;
    user_id: number | null;
    username: string;
    action: string;
    subject: string;
    detail: string | null;
    created_at: string;
}

export const auditRepo = {
    log(user: User | null, action: string, subject: string, detail?: unknown, db: Database = getDb()): void {
        db.query(
            "INSERT INTO audit_log (user_id, username, action, subject, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(
            user?.id ?? null,
            user?.username ?? "-",
            action,
            subject,
            detail === undefined ? null : JSON.stringify(detail),
            new Date().toISOString()
        );
    },

    /** Newest first. */
    list(limit = 100, db: Database = getDb()): AuditEntry[] {
        const rows = db.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(limit) as AuditRow[];
        return rows.map((row) => ({
            id: row.id,
            userId: row.user_id,
            username: row.username,
            action: row.action,
            subject: row.subject,
            detail: row.detail === null ? null : (JSON.parse(row.detail) as unknown),
            createdAt: row.created_at,
        }));
    },
};
