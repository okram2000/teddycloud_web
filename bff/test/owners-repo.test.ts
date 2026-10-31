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

describe("ownersRepo - Verwaltung", () => {
    test("legt einen Besitzer an", () => {
        const created = ownersRepo.create("Alice", "#f5222d", db);
        expect(created.name).toBe("Alice");
        expect(created.color).toBe("#f5222d");
        expect(ownersRepo.list(db)).toHaveLength(1);
    });

    test("weist doppelte Namen ab - auch bei anderer Schreibweise", () => {
        ownersRepo.create("Papa", null, db);
        expect(() => ownersRepo.create("papa", null, db)).toThrow(DuplicateOwnerError);
    });

    test("sortiert alphabetisch und zaehlt Zuordnungen", () => {
        const alice = ownersRepo.create("Alice", null, db);
        ownersRepo.create("Oma", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_B, alice.id, db);

        const list = ownersRepo.list(db);
        expect(list.map((owner) => owner.name)).toEqual(["Alice", "Oma"]);
        expect(list.find((owner) => owner.name === "Alice")?.tonieCount).toBe(2);
        expect(list.find((owner) => owner.name === "Oma")?.tonieCount).toBe(0);
    });

    test("benennt um und behaelt die Farbe, wenn sie nicht mitgegeben wird", () => {
        const created = ownersRepo.create("Papi", "#123456", db);
        const updated = ownersRepo.update(created.id, { name: "Papa" }, db);

        expect(updated?.name).toBe("Papa");
        expect(updated?.color).toBe("#123456");
    });

    test("meldet null beim Aendern eines unbekannten Besitzers", () => {
        expect(ownersRepo.update(4711, { name: "Niemand" }, db)).toBeNull();
    });

    test("loescht und nimmt die Zuordnungen mit - die Figur bleibt besitzerlos", () => {
        const oma = ownersRepo.create("Oma", null, db);
        ownersRepo.setForTonie(RUID_A, oma.id, db);

        expect(ownersRepo.remove(oma.id, db)).toBe(true);
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
        expect(ownersRepo.remove(oma.id, db)).toBe(false);
    });
});

describe("ownersRepo - Zuordnung", () => {
    test("setzt, liest und loest den Besitzer einer Figur", () => {
        const alice = ownersRepo.create("Alice", null, db);

        expect(ownersRepo.setForTonie(RUID_A, alice.id, db)?.name).toBe("Alice");
        expect(ownersRepo.getForTonie(RUID_A, db)?.id).toBe(alice.id);

        expect(ownersRepo.clearForTonie(RUID_A, db)).toBe(true);
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
        expect(ownersRepo.clearForTonie(RUID_A, db)).toBe(false);
    });

    test("ersetzt den bisherigen Besitzer, statt einen zweiten anzuhaengen", () => {
        const alice = ownersRepo.create("Alice", null, db);
        const papa = ownersRepo.create("Papa", null, db);

        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_A, papa.id, db);

        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Papa");
        expect(ownersRepo.listToniesForOwner(alice.id, db)).toEqual([]);
        expect(ownersRepo.listToniesForOwner(papa.id, db)).toEqual([RUID_A]);
    });

    test("null als Besitzer loest die Zuordnung", () => {
        const oma = ownersRepo.create("Oma", null, db);
        ownersRepo.setForTonie(RUID_A, oma.id, db);

        expect(ownersRepo.setForTonie(RUID_A, null, db)).toBeNull();
        expect(ownersRepo.getForTonie(RUID_A, db)).toBeNull();
    });

    test("liefert alle Zuordnungen fuer die Uebersicht in einem Rutsch", () => {
        const alice = ownersRepo.create("Alice", "#f5222d", db);
        const papa = ownersRepo.create("Papa", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);
        ownersRepo.setForTonie(RUID_B, papa.id, db);

        expect(ownersRepo.listAssignments(db)).toEqual([
            { tonieUid: RUID_A, ownerId: alice.id, ownerName: "Alice", color: "#f5222d", sharedWith: [] },
            { tonieUid: RUID_B, ownerId: papa.id, ownerName: "Papa", color: null, sharedWith: [] },
        ]);
    });

    test("geteilte Tonies: ein Hauptbesitzer, beliebig viele Mitbesitzer (Schema v6)", () => {
        const alice = ownersRepo.create("Alice", null, db);
        const papa = ownersRepo.create("Papa", null, db);
        const oma = ownersRepo.create("Oma", null, db);
        ownersRepo.setForTonie(RUID_A, alice.id, db);

        expect(ownersRepo.setSharesForTonie(RUID_A, [papa.id, oma.id, alice.id], db).map((o) => o.name)).toEqual(["Oma", "Papa"]);
        expect(ownersRepo.ownerIdsForTonie(RUID_A, db).sort()).toEqual([alice.id, papa.id, oma.id].sort());
        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Alice");
        expect(ownersRepo.listToniesForOwner(papa.id, db)).toEqual([RUID_A]);

        // Uebersicht: eine Zeile je Figur mit Hauptbesitzer; Papa sieht sie auch.
        const [row, ...rest] = ownersRepo.listAssignments(db, papa.id);
        expect(rest).toEqual([]);
        expect({ ...row, sharedWith: [...(row?.sharedWith ?? [])].sort() }).toEqual({
            tonieUid: RUID_A,
            ownerId: alice.id,
            ownerName: "Alice",
            color: null,
            sharedWith: ["Oma", "Papa"],
        });

        // Ein zweiter Hauptbesitzer ist ausgeschlossen.
        expect(() =>
            db
                .query("INSERT INTO tonie_owners (tonie_uid, owner_id, role, created_at) VALUES (?, ?, 'primary', ?)")
                .run(RUID_A, oma.id, new Date().toISOString())
        ).toThrow();

        // Neuer Hauptbesitzer aus den Mitbesitzern: befoerdert, Freigaben der anderen bleiben.
        ownersRepo.setForTonie(RUID_A, papa.id, db);
        expect(ownersRepo.getForTonie(RUID_A, db)?.name).toBe("Papa");
        expect(ownersRepo.listSharesForTonie(RUID_A, db).map((o) => o.name)).toEqual(["Oma"]);

        // "Niemand" loest alles; ohne Besitzer wird nicht geteilt.
        ownersRepo.setForTonie(RUID_A, null, db);
        expect(ownersRepo.ownerIdsForTonie(RUID_A, db)).toEqual([]);
        expect(() => ownersRepo.setSharesForTonie(RUID_A, [oma.id], db)).toThrow();
    });
});
