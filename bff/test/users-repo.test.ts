/**
 * Repos fuer Konten, Sessions, Boxen und Ereignisse (Schema v3).
 */

import { describe, expect, test, beforeEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { freshDb } from "./helpers/db.ts";
import { usersRepo, DuplicateUserError, OwnerTakenError } from "../src/db/users-repo.ts";
import { ownersRepo, OwnerHasAccountError } from "../src/db/owners-repo.ts";
import { sessionsRepo, newToken, hashToken } from "../src/db/sessions-repo.ts";
import { boxesRepo } from "../src/db/boxes-repo.ts";
import { eventsRepo } from "../src/db/events-repo.ts";
import { hashPassword, verifyPassword, passwordPolicyError } from "../src/lib/passwords.ts";

let db: Database;

beforeEach(() => {
    db = freshDb();
});

describe("usersRepo", () => {
    test("legt Konto samt Besitzer an", () => {
        const user = usersRepo.create({ username: "Anna", passwordHash: "h", role: "user" }, db);
        expect(user.ownerName).toBe("Anna");
        expect(user.role).toBe("user");
        expect(user.disabled).toBe(false);
        expect(ownersRepo.list(db)[0]?.username).toBe("Anna");
    });

    test("Benutzername ist case-insensitiv eindeutig", () => {
        usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        expect(() => usersRepo.create({ username: "ANNA", passwordHash: "h", role: "user" }, db)).toThrow(
            DuplicateUserError
        );
    });

    test("ein Besitzer kann nur ein Konto haben", () => {
        const owner = ownersRepo.create("Oma", null, db);
        usersRepo.create({ username: "oma", passwordHash: "h", role: "user", ownerId: owner.id }, db);
        expect(() =>
            usersRepo.create({ username: "oma2", passwordHash: "h", role: "user", ownerId: owner.id }, db)
        ).toThrow(OwnerTakenError);
    });

    test("Loeschen des Kontos laesst Besitzer und Tonies stehen", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        ownersRepo.setForTonie("e0040350c0ffee01", user.ownerId, db);
        expect(usersRepo.remove(user.id, db)).toBe(true);
        expect(ownersRepo.getForTonie("e0040350c0ffee01", db)?.name).toBe("ben");
    });

    test("Besitzer mit Konto laesst sich nicht loeschen", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        expect(() => ownersRepo.remove(user.ownerId, db)).toThrow(OwnerHasAccountError);
    });

    test("Fehlversuche sperren ab der Schwelle", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        const until = new Date(Date.now() + 60_000).toISOString();
        for (let i = 0; i < 4; i++) usersRepo.recordFailedLogin(user.id, 5, until, db);
        expect(usersRepo.get(user.id, db)?.lockedUntil).toBeNull();
        usersRepo.recordFailedLogin(user.id, 5, until, db);
        expect(usersRepo.get(user.id, db)?.lockedUntil).toBe(until);

        usersRepo.update(user.id, { unlock: true }, db);
        expect(usersRepo.getWithSecret(user.id, db)?.failedLogins).toBe(0);
    });

    test("zaehlt nur aktive Admins", () => {
        const a = usersRepo.create({ username: "a", passwordHash: "h", role: "admin" }, db);
        usersRepo.create({ username: "b", passwordHash: "h", role: "admin" }, db);
        usersRepo.update(a.id, { disabled: true }, db);
        expect(usersRepo.countActiveAdmins(db)).toBe(1);
    });

    test("Umbenennen nimmt den gleichnamigen Besitzer mit", () => {
        const anna = usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        const renamed = usersRepo.update(anna.id, { username: "Anna-Lena" }, db);
        expect(renamed?.username).toBe("Anna-Lena");
        expect(renamed?.ownerName).toBe("Anna-Lena");
        expect(renamed?.ownerId).toBe(anna.ownerId);
        expect(usersRepo.findByUsername("anna", db)).toBeNull();
    });

    test("Umbenennen laesst einen abweichenden Besitzernamen stehen", () => {
        const oma = ownersRepo.create("Oma", null, db);
        const user = usersRepo.create({ username: "helga", passwordHash: "h", role: "user", ownerId: oma.id }, db);
        expect(usersRepo.update(user.id, { username: "helga2" }, db)?.ownerName).toBe("Oma");
    });

    test("Umbenennen: belegter Kontoname wirft, belegter Besitzername bleibt", () => {
        usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        const anna = usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        expect(() => usersRepo.update(anna.id, { username: "BEN" }, db)).toThrow(DuplicateUserError);
        expect(usersRepo.get(anna.id, db)?.username).toBe("anna");

        ownersRepo.create("Oma", null, db);
        const renamed = usersRepo.update(anna.id, { username: "oma" }, db);
        expect(renamed?.username).toBe("oma");
        expect(renamed?.ownerName).toBe("anna");
    });

    test("update auf unbekanntes Konto liefert null", () => {
        expect(usersRepo.update(999, { role: "admin" }, db)).toBeNull();
    });
});

describe("Passwoerter", () => {
    test("argon2id-Hash wird verifiziert, falsches Passwort nicht", async () => {
        const hash = await hashPassword("korrektes-pferd");
        expect(hash.startsWith("$argon2id$")).toBe(true);
        expect(await verifyPassword("korrektes-pferd", hash)).toBe(true);
        expect(await verifyPassword("falsch-falsch", hash)).toBe(false);
    });

    test("kaputter Hash wirft nicht", async () => {
        expect(await verifyPassword("x", "kein-hash")).toBe(false);
    });

    test("Richtlinie: Mindestlaenge", () => {
        expect(passwordPolicyError("kurz")).not.toBeNull();
        expect(passwordPolicyError("lang-genug-1")).toBeNull();
    });
});

describe("sessionsRepo", () => {
    test("speichert nur den Hash und findet gueltige Sessions", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, 60_000, {}, db);

        const stored = db.query("SELECT token_hash FROM sessions").get() as { token_hash: string };
        expect(stored.token_hash).toBe(hashToken(token));
        expect(stored.token_hash).not.toContain(token);
        expect(sessionsRepo.findValid(token, db)?.userId).toBe(user.id);
    });

    test("abgelaufene Session gilt nicht", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, -1, {}, db);
        expect(sessionsRepo.findValid(token, db)).toBeNull();
        expect(sessionsRepo.purgeExpired(db)).toBe(1);
    });

    test("removeForUser schont die ausgenommene Session", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const keep = newToken();
        sessionsRepo.create(keep, user.id, 60_000, {}, db);
        sessionsRepo.create(newToken(), user.id, 60_000, {}, db);
        expect(sessionsRepo.removeForUser(user.id, hashToken(keep), db)).toBe(1);
        expect(sessionsRepo.findValid(keep, db)).not.toBeNull();
    });

    test("Konto loeschen loescht Sessions mit", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, 60_000, {}, db);
        usersRepo.remove(user.id, db);
        expect(sessionsRepo.findValid(token, db)).toBeNull();
    });
});

describe("boxesRepo", () => {
    test("Besitzer setzen, ersetzen, loesen", () => {
        const a = ownersRepo.create("A", null, db);
        const b = ownersRepo.create("B", null, db);
        expect(boxesRepo.setOwner("AABBCC", a.id, db)?.ownerName).toBe("A");
        expect(boxesRepo.setOwner("AABBCC", b.id, db)?.ownerName).toBe("B");
        expect(boxesRepo.setOwner("AABBCC", null, db)).toBeNull();
        expect(boxesRepo.listOwners(db)).toEqual([]);
    });

    test("Besitzer loeschen loest Box-Zuordnung", () => {
        const a = ownersRepo.create("A", null, db);
        boxesRepo.setOwner("AABBCC", a.id, db);
        ownersRepo.remove(a.id, db);
        expect(boxesRepo.getOwner("AABBCC", db)).toBeNull();
    });

    test("Box-Zustand wird gespeichert und ueberschrieben", () => {
        boxesRepo.saveState({ boxId: "X", lastRuid: "a", lastRuidTime: 1 }, db);
        boxesRepo.saveState({ boxId: "X", lastRuid: "b", lastRuidTime: 2 }, db);
        expect(boxesRepo.getState("X", db)).toEqual({ boxId: "X", lastRuid: "b", lastRuidTime: 2 });
    });
});

describe("eventsRepo", () => {
    test("fremder Tonie auf derselben Box zaehlt hoch statt neue Zeilen", () => {
        const a = ownersRepo.create("A", null, db);
        const input = {
            kind: "foreign_tonie" as const,
            tonieUid: "e0040350c0ffee01",
            boxId: "BOX",
            tonieOwner: a,
        };
        eventsRepo.record(input, db);
        const second = eventsRepo.record(input, db);
        expect(second.occurrences).toBe(2);
        expect(eventsRepo.list({}, db)).toHaveLength(1);

        eventsRepo.acknowledge(second.id, db);
        expect(eventsRepo.record(input, db).occurrences).toBe(1);
        expect(eventsRepo.list({ openOnly: true }, db)).toHaveLength(1);
    });

    test("Filter nach Besitzer greift fuer Tonie- und Box-Seite", () => {
        const a = ownersRepo.create("A", null, db);
        const b = ownersRepo.create("B", null, db);
        const c = ownersRepo.create("C", null, db);
        eventsRepo.record(
            { kind: "foreign_tonie", tonieUid: "x", boxId: "1", tonieOwner: a, boxOwner: b },
            db
        );
        expect(eventsRepo.list({ ownerId: a.id }, db)).toHaveLength(1);
        expect(eventsRepo.list({ ownerId: b.id }, db)).toHaveLength(1);
        expect(eventsRepo.list({ ownerId: c.id }, db)).toHaveLength(0);
    });
});
