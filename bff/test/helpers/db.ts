/**
 * Frische In-Memory-Datenbank je Test - so laufen Repo-Tests ohne Stack und
 * ohne Reihenfolgeabhaengigkeit.
 */

import { Database } from "bun:sqlite";
import { migrate, setDbForTests } from "../../src/db/database.ts";

export const freshDb = (): Database => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    migrate(db);
    // Reason: die Repos greifen per Default auf getDb() zu; die Routen-Tests
    // brauchen deshalb dieselbe Instanz als Modul-Default.
    setDbForTests(db);
    return db;
};
