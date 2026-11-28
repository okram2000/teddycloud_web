/**
 * Login sessions. The database only stores the token's SHA-256 - whoever reads
 * the SQLite file cannot use it to hijack a session.
 */

import type { Database } from "bun:sqlite";
import { getDb } from "./database.ts";

export interface Session {
    tokenHash: string;
    userId: number;
    createdAt: string;
    expiresAt: string;
    lastSeenAt: string;
}

interface SessionRow {
    token_hash: string;
    user_id: number;
    created_at: string;
    expires_at: string;
    last_seen_at: string;
}

const toSession = (row: SessionRow): Session => ({
    tokenHash: row.token_hash,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
});

/** SHA-256 as hex - the key under which a session is stored. */
export const hashToken = (token: string): string => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/** 32 random bytes, base64url - what goes into the cookie. */
export const newToken = (): string => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Buffer.from(bytes).toString("base64url");
};

export const sessionsRepo = {
    create(
        token: string,
        userId: number,
        ttlMs: number,
        meta: { userAgent?: string | null; ip?: string | null } = {},
        db: Database = getDb()
    ): Session {
        const stamp = new Date();
        const row = db
            .query(
                `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent, ip)
                 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`
            )
            .get(
                hashToken(token),
                userId,
                stamp.toISOString(),
                new Date(stamp.getTime() + ttlMs).toISOString(),
                stamp.toISOString(),
                meta.userAgent?.slice(0, 200) ?? null,
                meta.ip ?? null
            ) as SessionRow;
        return toSession(row);
    },

    /** @returns The session if it exists and has not expired yet. */
    findValid(token: string, db: Database = getDb()): Session | null {
        const row = db
            .query("SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?")
            .get(hashToken(token), new Date().toISOString()) as SessionRow | null;
        return row === null ? null : toSession(row);
    },

    /**
     * Extends a session (sliding expiration).
     *
     * Reason: only if the last extension was more than a minute ago - otherwise
     * every single request (including every forward_auth check) would trigger
     * a write to SQLite.
     */
    touch(session: Session, ttlMs: number, db: Database = getDb()): void {
        const nowMs = Date.now();
        if (nowMs - Date.parse(session.lastSeenAt) < 60_000) return;
        db.query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?").run(
            new Date(nowMs).toISOString(),
            new Date(nowMs + ttlMs).toISOString(),
            session.tokenHash
        );
    },

    removeByToken(token: string, db: Database = getDb()): void {
        db.query("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    },

    /**
     * Ends all sessions of an account.
     *
     * @param exceptTokenHash This session is kept (own password change).
     */
    removeForUser(userId: number, exceptTokenHash: string | null = null, db: Database = getDb()): number {
        const result = db
            .query("DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?")
            .run(userId, exceptTokenHash);
        return result.changes;
    },

    purgeExpired(db: Database = getDb()): number {
        return db.query("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString()).changes;
    },
};
