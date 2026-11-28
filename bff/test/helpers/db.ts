/**
 * Fresh in-memory database per test, so repo tests run without a stack and
 * without ordering dependencies.
 */

import { Database } from "bun:sqlite";
import { migrate, setDbForTests } from "../../src/db/database.ts";

export const freshDb = (): Database => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    migrate(db);
    // Reason: the repos use getDb() by default, so the route tests need the
    // same instance as the module default.
    setDbForTests(db);
    return db;
};
