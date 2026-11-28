import { describe, expect, test, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { freshDb } from "./helpers/db.ts";
import { categoriesRepo, DuplicateCategoryError } from "../src/db/categories-repo.ts";

const RUID_A = "e0040350c0ffee01";
const RUID_B = "e0040350c0ffee02";

let db: Database;

beforeEach(() => {
    db = freshDb();
});

describe("categoriesRepo - management", () => {
    test("creates a category", () => {
        const created = categoriesRepo.create("Bedtime", "#3366ff", db);
        expect(created.name).toBe("Bedtime");
        expect(created.color).toBe("#3366ff");
        expect(categoriesRepo.list(db)).toHaveLength(1);
    });

    test("rejects duplicate names, even with different casing", () => {
        categoriesRepo.create("Audio play", null, db);
        expect(() => categoriesRepo.create("audio play", null, db)).toThrow(DuplicateCategoryError);
    });

    test("sorts alphabetically and counts assignments", () => {
        const music = categoriesRepo.create("Music", null, db);
        categoriesRepo.create("Adventure", null, db);
        categoriesRepo.assign(RUID_A, music.id, db);
        categoriesRepo.assign(RUID_B, music.id, db);

        const list = categoriesRepo.list(db);
        expect(list.map((c) => c.name)).toEqual(["Adventure", "Music"]);
        expect(list.find((c) => c.name === "Music")?.tonieCount).toBe(2);
        expect(list.find((c) => c.name === "Adventure")?.tonieCount).toBe(0);
    });

    test("renames and keeps the color when none is given", () => {
        const created = categoriesRepo.create("Old", "#112233", db);
        const updated = categoriesRepo.update(created.id, { name: "New" }, db);

        expect(updated?.name).toBe("New");
        expect(updated?.color).toBe("#112233");
    });

    test("resets the color to null when null is passed", () => {
        const created = categoriesRepo.create("Colorful", "#112233", db);
        expect(categoriesRepo.update(created.id, { color: null }, db)?.color).toBeNull();
    });

    test("update on an unknown id returns null", () => {
        expect(categoriesRepo.update(999, { name: "x" }, db)).toBeNull();
    });

    test("rejects renaming to a name already taken", () => {
        categoriesRepo.create("Taken", null, db);
        const other = categoriesRepo.create("Free", null, db);
        expect(() => categoriesRepo.update(other.id, { name: "Taken" }, db)).toThrow(DuplicateCategoryError);
    });
});

describe("categoriesRepo - assignment", () => {
    test("assigns and reports a duplicate assignment as 'not new'", () => {
        const category = categoriesRepo.create("Music", null, db);

        expect(categoriesRepo.assign(RUID_A, category.id, db)).toBe(true);
        expect(categoriesRepo.assign(RUID_A, category.id, db)).toBe(false);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toHaveLength(1);
    });

    test("removes an assignment", () => {
        const category = categoriesRepo.create("Music", null, db);
        categoriesRepo.assign(RUID_A, category.id, db);

        expect(categoriesRepo.unassign(RUID_A, category.id, db)).toBe(true);
        expect(categoriesRepo.unassign(RUID_A, category.id, db)).toBe(false);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toEqual([]);
    });

    test("deletes the assignments along with the category (ON DELETE CASCADE)", () => {
        const category = categoriesRepo.create("Gone", null, db);
        categoriesRepo.assign(RUID_A, category.id, db);

        expect(categoriesRepo.remove(category.id, db)).toBe(true);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toEqual([]);
    });

    test("setForTonie replaces the complete state", () => {
        const a = categoriesRepo.create("A", null, db);
        const b = categoriesRepo.create("B", null, db);
        const c = categoriesRepo.create("C", null, db);

        categoriesRepo.setForTonie(RUID_A, [a.id, b.id], db);
        expect(categoriesRepo.listForTonie(RUID_A, db).map((k) => k.name)).toEqual(["A", "B"]);

        categoriesRepo.setForTonie(RUID_A, [c.id], db);
        expect(categoriesRepo.listForTonie(RUID_A, db).map((k) => k.name)).toEqual(["C"]);

        categoriesRepo.setForTonie(RUID_A, [], db);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toEqual([]);
    });

    test("setForTonie with an unknown category id fails on the foreign key", () => {
        expect(() => categoriesRepo.setForTonie(RUID_A, [12345], db)).toThrow();
    });

    test("listToniesForCategory returns the figures of a category", () => {
        const category = categoriesRepo.create("Filter", null, db);
        categoriesRepo.assign(RUID_B, category.id, db);
        categoriesRepo.assign(RUID_A, category.id, db);

        expect(categoriesRepo.listToniesForCategory(category.id, db)).toEqual([RUID_A, RUID_B]);
    });
});
