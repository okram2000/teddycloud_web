/**
 * SQLite-Anbindung (bun:sqlite).
 *
 * Die Datenbank liegt in data/bff/bff.db - dem einzigen Verzeichnis, das dem BFF
 * allein gehoert (ADR 0001, Leitplanke 1). Der C-Core weiss davon nichts.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import { migrations, latestVersion } from "./migrations.ts";

let db: Database | null = null;

/**
 * Fuehrt alle noch fehlenden Migrationen aus.
 *
 * @param database Offene Datenbank.
 * @returns Die Schemaversion nach der Migration.
 */
export const migrate = (database: Database): number => {
    const current = (database.query("PRAGMA user_version").get() as { user_version: number }).user_version;

    for (const migration of migrations) {
        if (migration.version <= current) continue;
        // Reason: DDL und user_version in einer Transaktion, damit ein Abbruch
        // keine halb migrierte Datenbank hinterlaesst.
        database.transaction(() => {
            database.run(migration.up);
            database.run(`PRAGMA user_version = ${migration.version}`);
        })();
        // Reason: in Tests laeuft die Migration je Testfall einmal - das wuerde
        // die Ausgabe zumuellen und echte Meldungen verstecken.
        if (Bun.env.NODE_ENV !== "test") {
            console.log(`[bff] Migration ${migration.version} (${migration.name}) angewendet`);
        }
    }

    return (database.query("PRAGMA user_version").get() as { user_version: number }).user_version;
};

/**
 * Oeffnet (einmalig) die Datenbank und migriert sie auf den aktuellen Stand.
 *
 * @param path Abweichender Pfad, z. B. ":memory:" in Tests.
 */
export const initDb = (path?: string): Database => {
    if (db !== null) return db;

    const file = path ?? join(config.paths.dataDir, "bff.db");
    if (file !== ":memory:") {
        mkdirSync(config.paths.dataDir, { recursive: true });
    }

    const database = new Database(file, { create: true });
    // WAL: gleichzeitige Leser blockieren den Schreiber nicht.
    database.run("PRAGMA journal_mode = WAL");
    database.run("PRAGMA foreign_keys = ON");
    // Reason: ohne busy_timeout wirft SQLite bei parallelen Writes sofort SQLITE_BUSY.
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

/** Nur fuer Tests: verbindet das Modul mit einer frischen In-Memory-Datenbank. */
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
