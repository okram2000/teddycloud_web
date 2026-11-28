import { describe, expect, test, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { freshDb } from "./helpers/db.ts";
import { notesRepo } from "../src/db/notes-repo.ts";

const RUID_A = "e0040350c0ffee01";
const RUID_B = "e0040350c0ffee02";

let db: Database;

beforeEach(() => {
    db = freshDb();
});

describe("notesRepo", () => {
    test("legt eine Notiz an und liest sie zurueck", () => {
        const created = notesRepo.create(RUID_A, "Lieblingstonie von Mia", db);

        expect(created.id).toBeGreaterThan(0);
        expect(created.tonieUid).toBe(RUID_A);
        expect(created.body).toBe("Lieblingstonie von Mia");
        expect(created.createdAt).toBe(created.updatedAt);

        expect(notesRepo.listByTonie(RUID_A, db)).toHaveLength(1);
    });

    test("trennt Notizen verschiedener Figuren", () => {
        notesRepo.create(RUID_A, "A1", db);
        notesRepo.create(RUID_A, "A2", db);
        notesRepo.create(RUID_B, "B1", db);

        expect(notesRepo.listByTonie(RUID_A, db).map((n) => n.body)).toEqual(["A1", "A2"]);
        expect(notesRepo.listByTonie(RUID_B, db).map((n) => n.body)).toEqual(["B1"]);
    });

    test("liefert eine leere Liste fuer eine unbekannte Figur", () => {
        expect(notesRepo.listByTonie("ffffffffffffffff", db)).toEqual([]);
    });

    test("aktualisiert Text und updated_at", async () => {
        const created = notesRepo.create(RUID_A, "alt", db);
        // Reason: ISO-Zeitstempel haben Millisekundenaufloesung - ohne kurze
        // Pause waeren created_at und updated_at identisch und der Test blind.
        await new Promise((resolve) => setTimeout(resolve, 5));

        const updated = notesRepo.update(created.id, "neu", db);

        expect(updated?.body).toBe("neu");
        expect(updated?.createdAt).toBe(created.createdAt);
        expect(updated?.updatedAt).not.toBe(created.updatedAt);
    });

    test("update auf eine unbekannte id liefert null", () => {
        expect(notesRepo.update(4711, "egal", db)).toBeNull();
    });

    test("loescht eine Notiz und meldet es nur beim ersten Mal", () => {
        const created = notesRepo.create(RUID_A, "weg damit", db);

        expect(notesRepo.remove(created.id, db)).toBe(true);
        expect(notesRepo.remove(created.id, db)).toBe(false);
        expect(notesRepo.listByTonie(RUID_A, db)).toEqual([]);
    });

    test("removeByTonie raeumt alle Notizen einer Figur ab", () => {
        notesRepo.create(RUID_A, "1", db);
        notesRepo.create(RUID_A, "2", db);
        notesRepo.create(RUID_B, "bleibt", db);

        expect(notesRepo.removeByTonie(RUID_A, db)).toBe(2);
        expect(notesRepo.listByTonie(RUID_B, db)).toHaveLength(1);
    });
});
