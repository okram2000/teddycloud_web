import { describe, expect, test, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { freshDb } from "./helpers/db.ts";
import { ownersRepo, DuplicateOwnerError } from "../src/db/owners-repo.ts";

const RUID_A = "e0040350c0ffee01";
const RUID_B = "e0040350c0ffee02";

let db: Database;

beforeEach(() => {
    db = freshDb();
});

describe("ownersRepo - management", () => {
    test("creates an owner", () => {
        const created = ownersRepo.create("Alice", "#f5222d", db);
        expect(created.name).toBe("Alice");
        expect(created.color).toBe("#f5222d");
        expect(ownersRepo.list(db)).toHaveLength(1);
    });

    test("rejects duplicate names, even with different casing", () => {
        ownersRepo.create("Dad", null, db);
        expect(() => ownersRepo.create("dad", null, db)).toThrow(DuplicateOwnerError);
    });

    test("sorts alphabetically and counts assignments", () => {
        const alice = ownersRepo.create("Alice", null, db);
        ownersRepo.create("Grandma", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_B, alice.id, db);

        const list = ownersRepo.list(db);
        expect(list.map((owner) => owner.name)).toEqual(["Alice", "Grandma"]);
        expect(list.find((owner) => owner.name === "Alice")?.tonieCount).toBe(2);
        expect(list.find((owner) => owner.name === "Grandma")?.tonieCount).toBe(0);
    });

    test("renames and keeps the color when none is given", () => {
        const created = ownersRepo.create("Daddy", "#123456", db);
        const updated = ownersRepo.update(created.id, { name: "Dad" }, db);

        expect(updated?.name).toBe("Dad");
        expect(updated?.color).toBe("#123456");
    });

    test("returns null when updating an unknown owner", () => {
        expect(ownersRepo.update(4711, { name: "Nobody" }, db)).toBeNull();
    });

    test("deletes and takes the assignments along; the figure is left without owner", () => {
        const grandma = ownersRepo.create("Grandma", null, db);
        ownersRepo.setForTonie(RUID_A, grandma.id, db);

        expect(ownersRepo.remove(grandma.id, db)).toBe(true);
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
        expect(ownersRepo.remove(grandma.id, db)).toBe(false);
    });
});

describe("ownersRepo - assignment", () => {
    test("sets, reads and clears the owner of a figure", () => {
        const alice = ownersRepo.create("Alice", null, db);

        expect(ownersRepo.setForTonie(RUID_A, alice.id, db)?.name).toBe("Alice");
        expect(ownersRepo.getForTonie(RUID_A, db)?.id).toBe(alice.id);

        expect(ownersRepo.clearForTonie(RUID_A, db)).toBe(true);
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
        expect(ownersRepo.clearForTonie(RUID_A, db)).toBe(false);
    });

    test("replaces the previous owner instead of adding a second one", () => {
        const alice = ownersRepo.create("Alice", null, db);
        const dad = ownersRepo.create("Dad", null, db);

        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_A, dad.id, db);

        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Dad");
        expect(ownersRepo.listToniesForOwner(alice.id, db)).toEqual([]);
        expect(ownersRepo.listToniesForOwner(dad.id, db)).toEqual([RUID_A]);
    });

    test("null as owner clears the assignment", () => {
        const grandma = ownersRepo.create("Grandma", null, db);
        ownersRepo.setForTonie(RUID_A, grandma.id, db);

        expect(ownersRepo.setForTonie(RUID_A, null, db)).toBeNull();
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
    });

    test("returns all assignments for the overview in one go", () => {
        const alice = ownersRepo.create("Alice", "#f5222d", db);
        const dad = ownersRepo.create("Dad", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_B, dad.id, db);

        expect(ownersRepo.listAssignments(db)).toEqual([
            { tonieUid: RUID_A, ownerId: alice.id, ownerName: "Alice", color: "#f5222d", sharedWith: [] },
            { tonieUid: RUID_B, ownerId: dad.id, ownerName: "Dad", color: null, sharedWith: [] },
        ]);
    });

    test("shared tonies: one primary owner, any number of co-owners (schema v6)", () => {
        const alice = ownersRepo.create("Alice", null, db);
        const dad = ownersRepo.create("Dad", null, db);
        const grandma = ownersRepo.create("Grandma", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);

        expect(ownersRepo.setSharesForTonie(RUID_A, [dad.id, grandma.id, alice.id], db).map((o) => o.name)).toEqual(["Dad", "Grandma"]);
        expect(ownersRepo.ownerIdsForTonie(RUID_A, db).sort()).toEqual([alice.id, dad.id, grandma.id].sort());
        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Alice");
        expect(ownersRepo.listToniesForOwner(dad.id, db)).toEqual([RUID_A]);

        // Overview: one row per figure with primary owner; Dad sees it too.
        const [row, ...rest] = ownersRepo.listAssignments(db, dad.id);
        expect(rest).toEqual([]);
        expect({ ...row, sharedWith: [...(row?.sharedWith ?? [])].sort() }).toEqual({
            tonieUid: RUID_A,
            ownerId: alice.id,
            ownerName: "Alice",
            color: null,
            sharedWith: ["Dad", "Grandma"],
        });

        // A second primary owner is ruled out.
        expect(() =>
            db
                .query("INSERT INTO tonie_owners (tonie_uid, owner_id, role, created_at) VALUES (?, ?, 'primary', ?)")
                .run(RUID_A, grandma.id, new Date().toISOString())
        ).toThrow();

        // New primary owner from the co-owners: promoted, the others' shares remain.
        ownersRepo.setForTonie(RUID_A, dad.id, db);
        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Dad");
        expect(ownersRepo.listSharesForTonie(RUID_A, db).map((o) => o.name)).toEqual(["Grandma"]);

        // "Nobody" clears everything; without an owner nothing is shared.
        ownersRepo.setForTonie(RUID_A, null, db);
        expect(ownersRepo.ownerIdsForTonie(RUID_A, db)).toEqual([]);
        expect(() => ownersRepo.setSharesForTonie(RUID_A, [grandma.id], db)).toThrow();
    });
});
