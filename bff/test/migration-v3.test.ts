/**
 * Migration v2 -> v3: rein additiv, keine Besitzer-Zuordnung geht verloren.
 */

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../src/db/database.ts";
import { migrations } from "../src/db/migrations.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { usersRepo } from "../src/db/users-repo.ts";

/** Datenbank auf genau Stand v2, wie sie in Produktion lag. */
const v2Database = (): Database => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    for (const migration of migrations.filter((m) => m.version <= 2)) {
        db.run(migration.up);
        db.run(`PRAGMA user_version = ${migration.version}`);
    }
    return db;
};

describe("Migration v3", () => {
    test("v2-Daten bleiben vollstaendig erhalten", () => {
        const db = v2Database();
        const alice = ownersRepo.create("Alice", "#ff0000", db);
        const papa = ownersRepo.create("Papa", null, db);
        ownersRepo.setForTonie("e0040350c0ffee01", alice.id, db);
        ownersRepo.setForTonie("e0040351c0ffee02", papa.id, db);
        db.run(
            "INSERT INTO notes (tonie_uid, body, created_at, updated_at) VALUES ('e0040350c0ffee01', 'x', 'a', 'a')"
        );

        expect(migrate(db)).toBe(6);

        expect(ownersRepo.list(db).map((o) => o.name)).toEqual(["Alice", "Papa"]);
        expect(ownersRepo.listAssignments(db)).toEqual([
            { tonieUid: "e0040350c0ffee01", ownerId: alice.id, ownerName: "Alice", color: "#ff0000", sharedWith: [] },
            { tonieUid: "e0040351c0ffee02", ownerId: papa.id, ownerName: "Papa", color: null, sharedWith: [] },
        ]);
        expect((db.query("SELECT COUNT(*) AS n FROM notes").get() as { n: number }).n).toBe(1);
    });

    test("ein neues Konto uebernimmt den gleichnamigen v2-Besitzer samt Tonies", () => {
        const db = v2Database();
        const alice = ownersRepo.create("Alice", null, db);
        ownersRepo.setForTonie("e0040350c0ffee01", alice.id, db);
        migrate(db);

        const user = usersRepo.create({ username: "alice", passwordHash: "h", role: "user" }, db);

        expect(user.ownerId).toBe(alice.id);
        expect(ownersRepo.listToniesForOwner(user.ownerId, db)).toEqual(["e0040350c0ffee01"]);
        expect(ownersRepo.list(db)).toHaveLength(1);
    });

    test("Migration ist idempotent", () => {
        const db = v2Database();
        migrate(db);
        expect(migrate(db)).toBe(6);
    });

    test("unbekannte Ereignisart wird von der CHECK-Constraint abgewiesen", () => {
        const db = v2Database();
        migrate(db);
        expect(() =>
            db.run(
                "INSERT INTO ownership_events (kind, tonie_uid, first_at, last_at) VALUES ('quatsch', 'x', 'a', 'a')"
            )
        ).toThrow(/CHECK/);
    });
});
