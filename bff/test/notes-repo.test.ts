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
    test("creates a note and reads it back", () => {
        const created = notesRepo.create(RUID_A, "Mia's favorite tonie", db);

        expect(created.id).toBeGreaterThan(0);
        expect(created.tonieUid).toBe(RUID_A);
        expect(created.body).toBe("Mia's favorite tonie");
        expect(created.createdAt).toBe(created.updatedAt);

        expect(notesRepo.listByTonie(RUID_A, db)).toHaveLength(1);
    });

    test("keeps notes of different figures separate", () => {
        notesRepo.create(RUID_A, "A1", db);
        notesRepo.create(RUID_A, "A2", db);
        notesRepo.create(RUID_B, "B1", db);

        expect(notesRepo.listByTonie(RUID_A, db).map((n) => n.body)).toEqual(["A1", "A2"]);
        expect(notesRepo.listByTonie(RUID_B, db).map((n) => n.body)).toEqual(["B1"]);
    });

    test("returns an empty list for an unknown figure", () => {
        expect(notesRepo.listByTonie("ffffffffffffffff", db)).toEqual([]);
    });

    test("updates text and updated_at", async () => {
        const created = notesRepo.create(RUID_A, "old", db);
        // Reason: ISO timestamps have millisecond resolution; without a short
        // pause created_at and updated_at would be identical and the test blind.
        await new Promise((resolve) => setTimeout(resolve, 5));

        const updated = notesRepo.update(created.id, "new", db);

        expect(updated?.body).toBe("new");
        expect(updated?.createdAt).toBe(created.createdAt);
        expect(updated?.updatedAt).not.toBe(created.updatedAt);
    });

    test("update on an unknown id returns null", () => {
        expect(notesRepo.update(4711, "whatever", db)).toBeNull();
    });

    test("deletes a note and reports it only the first time", () => {
        const created = notesRepo.create(RUID_A, "get rid of it", db);

        expect(notesRepo.remove(created.id, db)).toBe(true);
        expect(notesRepo.remove(created.id, db)).toBe(false);
        expect(notesRepo.listByTonie(RUID_A, db)).toEqual([]);
    });

    test("removeByTonie clears all notes of a figure", () => {
        notesRepo.create(RUID_A, "1", db);
        notesRepo.create(RUID_A, "2", db);
        notesRepo.create(RUID_B, "stays", db);

        expect(notesRepo.removeByTonie(RUID_A, db)).toBe(2);
        expect(notesRepo.listByTonie(RUID_B, db)).toHaveLength(1);
    });
});
