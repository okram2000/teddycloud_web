/**
 * SQLite access (bun:sqlite).
 *
 * The database lives in data/bff/bff.db - the only directory owned by the BFF
 * alone (ADR 0001, guardrail 1). The C core knows nothing about it.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import { migrations, latestVersion } from "./migrations.ts";

let db: Database | null = null;

/**
 * Runs all pending migrations.
 *
 * @param database Open database.
 * @returns The schema version after migrating.
 */
export const migrate = (database: Database): number => {
    const current = (database.query("PRAGMA user_version").get() as { user_version: number }).user_version;

    for (const migration of migrations) {
        if (migration.version <= current) continue;
        // Reason: DDL and user_version in one transaction so that an abort does
        // not leave a half-migrated database behind.
        database.transaction(() => {
            database.run(migration.up);
            database.run(`PRAGMA user_version = ${migration.version}`);
        })();
        // Reason: in tests the migration runs once per test case - that would
        // clutter the output and hide real messages.
        if (Bun.env.NODE_ENV !== "test") {
            console.log(`[bff] Migration ${migration.version} (${migration.name}) applied`);
        }
    }

    return (database.query("PRAGMA user_version").get() as { user_version: number }).user_version;
};

/**
 * Opens the database (once) and migrates it to the current version.
 *
 * @param path Alternative path, e.g. ":memory:" in tests.
 */
export const initDb = (path?: string): Database => {
    if (db !== null) return db;

    const file = path ?? join(config.paths.dataDir, "bff.db");
    if (file !== ":memory:") {
        mkdirSync(config.paths.dataDir, { recursive: true });
    }

    const database = new Database(file, { create: true });
    // WAL: concurrent readers do not block the writer.
    database.run("PRAGMA journal_mode = WAL");
    database.run("PRAGMA foreign_keys = ON");
    // Reason: without busy_timeout SQLite throws SQLITE_BUSY immediately on parallel writes.
    database.run("PRAGMA busy_timeout = 5000");

    migrate(database);
    db = database;
    return db;
};

export const getDb = (): Database => {
    if (db === null) {
        return initDb();
    }
    return db;
};

/** For tests only: connects the module to a fresh in-memory database. */
export const setDbForTests = (database: Database): void => {
    db = database;
};

export const closeDb = (): void => {
    db?.close();
    db = null;
};

export const schemaVersion = (): number => {
    try {
        return (getDb().query("PRAGMA user_version").get() as { user_version: number }).user_version;
    } catch {
        return -1;
    }
};

export const expectedSchemaVersion = latestVersion;
