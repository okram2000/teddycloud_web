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

describe("categoriesRepo - Verwaltung", () => {
    test("legt eine Kategorie an", () => {
        const created = categoriesRepo.create("Einschlafen", "#3366ff", db);
        expect(created.name).toBe("Einschlafen");
        expect(created.color).toBe("#3366ff");
        expect(categoriesRepo.list(db)).toHaveLength(1);
    });

    test("weist doppelte Namen ab - auch bei anderer Schreibweise", () => {
        categoriesRepo.create("Hoerspiel", null, db);
        expect(() => categoriesRepo.create("hoerspiel", null, db)).toThrow(DuplicateCategoryError);
    });

    test("sortiert alphabetisch und zaehlt Zuordnungen", () => {
        const musik = categoriesRepo.create("Musik", null, db);
        categoriesRepo.create("Abenteuer", null, db);
        categoriesRepo.assign(RUID_A, musik.id, db);
        categoriesRepo.assign(RUID_B, musik.id, db);

        const list = categoriesRepo.list(db);
        expect(list.map((c) => c.name)).toEqual(["Abenteuer", "Musik"]);
        expect(list.find((c) => c.name === "Musik")?.tonieCount).toBe(2);
        expect(list.find((c) => c.name === "Abenteuer")?.tonieCount).toBe(0);
    });

    test("benennt um und behaelt die Farbe, wenn sie nicht mitgegeben wird", () => {
        const created = categoriesRepo.create("Alt", "#112233", db);
        const updated = categoriesRepo.update(created.id, { name: "Neu" }, db);

        expect(updated?.name).toBe("Neu");
        expect(updated?.color).toBe("#112233");
    });

    test("setzt die Farbe auf null zurueck, wenn null uebergeben wird", () => {
        const created = categoriesRepo.create("Farbig", "#112233", db);
        expect(categoriesRepo.update(created.id, { color: null }, db)?.color).toBeNull();
    });

    test("update auf eine unbekannte id liefert null", () => {
        expect(categoriesRepo.update(999, { name: "x" }, db)).toBeNull();
    });

    test("weist Umbenennen auf einen belegten Namen ab", () => {
        categoriesRepo.create("Belegt", null, db);
        const andere = categoriesRepo.create("Frei", null, db);
        expect(() => categoriesRepo.update(andere.id, { name: "Belegt" }, db)).toThrow(DuplicateCategoryError);
    });
});

describe("categoriesRepo - Zuordnung", () => {
    test("ordnet zu und meldet die Doppelzuordnung als 'nicht neu'", () => {
        const kategorie = categoriesRepo.create("Musik", null, db);

        expect(categoriesRepo.assign(RUID_A, kategorie.id, db)).toBe(true);
        expect(categoriesRepo.assign(RUID_A, kategorie.id, db)).toBe(false);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toHaveLength(1);
    });

    test("loest eine Zuordnung", () => {
        const kategorie = categoriesRepo.create("Musik", null, db);
        categoriesRepo.assign(RUID_A, kategorie.id, db);

        expect(categoriesRepo.unassign(RUID_A, kategorie.id, db)).toBe(true);
        expect(categoriesRepo.unassign(RUID_A, kategorie.id, db)).toBe(false);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toEqual([]);
    });

    test("loescht die Zuordnungen mit der Kategorie (ON DELETE CASCADE)", () => {
        const kategorie = categoriesRepo.create("Weg", null, db);
        categoriesRepo.assign(RUID_A, kategorie.id, db);

        expect(categoriesRepo.remove(kategorie.id, db)).toBe(true);
        expect(categoriesRepo.listForTonie(RUID_A, db)).toEqual([]);
    });

    test("setForTonie ersetzt den kompletten Zustand", () => {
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

    test("setForTonie mit unbekannter Kategorie-ID scheitert am Fremdschluessel", () => {
        expect(() => categoriesRepo.setForTonie(RUID_A, [12345], db)).toThrow();
    });

    test("listToniesForCategory liefert die Figuren einer Kategorie", () => {
        const kategorie = categoriesRepo.create("Filter", null, db);
        categoriesRepo.assign(RUID_B, kategorie.id, db);
        categoriesRepo.assign(RUID_A, kategorie.id, db);

        expect(categoriesRepo.listToniesForCategory(kategorie.id, db)).toEqual([RUID_A, RUID_B]);
    });
});
