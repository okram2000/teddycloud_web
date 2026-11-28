/**
 * Repos for accounts, sessions, boxes and events (schema v3).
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
    test("creates an account together with its owner", () => {
        const user = usersRepo.create({ username: "Anna", passwordHash: "h", role: "user" }, db);
        expect(user.ownerName).toBe("Anna");
        expect(user.role).toBe("user");
        expect(user.disabled).toBe(false);
        expect(ownersRepo.list(db)[0]?.username).toBe("Anna");
    });

    test("username is unique case-insensitively", () => {
        usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        expect(() => usersRepo.create({ username: "ANNA", passwordHash: "h", role: "user" }, db)).toThrow(
            DuplicateUserError
        );
    });

    test("an owner can have only one account", () => {
        const owner = ownersRepo.create("Grandma", null, db);
        usersRepo.create({ username: "grandma", passwordHash: "h", role: "user", ownerId: owner.id }, db);
        expect(() =>
            usersRepo.create({ username: "grandma2", passwordHash: "h", role: "user", ownerId: owner.id }, db)
        ).toThrow(OwnerTakenError);
    });

    test("deleting the account keeps owner and tonies", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        ownersRepo.setForTonie("e0040350c0ffee01", user.ownerId, db);
        expect(usersRepo.remove(user.id, db)).toBe(true);
        expect(ownersRepo.getForTonie("e0040350c0ffee01", db)?.name).toBe("ben");
    });

    test("an owner with an account cannot be deleted", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        expect(() => ownersRepo.remove(user.ownerId, db)).toThrow(OwnerHasAccountError);
    });

    test("failed attempts lock from the threshold on", () => {
        const user = usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        const until = new Date(Date.now() + 60_000).toISOString();
        for (let i = 0; i < 4; i++) usersRepo.recordFailedLogin(user.id, 5, until, db);
        expect(usersRepo.get(user.id, db)?.lockedUntil).toBeNull();
        usersRepo.recordFailedLogin(user.id, 5, until, db);
        expect(usersRepo.get(user.id, db)?.lockedUntil).toBe(until);

        usersRepo.update(user.id, { unlock: true }, db);
        expect(usersRepo.getWithSecret(user.id, db)?.failedLogins).toBe(0);
    });

    test("counts only active admins", () => {
        const a = usersRepo.create({ username: "a", passwordHash: "h", role: "admin" }, db);
        usersRepo.create({ username: "b", passwordHash: "h", role: "admin" }, db);
        usersRepo.update(a.id, { disabled: true }, db);
        expect(usersRepo.countActiveAdmins(db)).toBe(1);
    });

    test("renaming takes the owner of the same name along", () => {
        const anna = usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        const renamed = usersRepo.update(anna.id, { username: "Anna-Lena" }, db);
        expect(renamed?.username).toBe("Anna-Lena");
        expect(renamed?.ownerName).toBe("Anna-Lena");
        expect(renamed?.ownerId).toBe(anna.ownerId);
        expect(usersRepo.findByUsername("anna", db)).toBeNull();
    });

    test("renaming keeps a differing owner name", () => {
        const grandma = ownersRepo.create("Grandma", null, db);
        const user = usersRepo.create({ username: "helga", passwordHash: "h", role: "user", ownerId: grandma.id }, db);
        expect(usersRepo.update(user.id, { username: "helga2" }, db)?.ownerName).toBe("Grandma");
    });

    test("renaming: a taken account name throws, a taken owner name is kept", () => {
        usersRepo.create({ username: "ben", passwordHash: "h", role: "user" }, db);
        const anna = usersRepo.create({ username: "anna", passwordHash: "h", role: "user" }, db);
        expect(() => usersRepo.update(anna.id, { username: "BEN" }, db)).toThrow(DuplicateUserError);
        expect(usersRepo.get(anna.id, db)?.username).toBe("anna");

        ownersRepo.create("Grandma", null, db);
        const renamed = usersRepo.update(anna.id, { username: "grandma" }, db);
        expect(renamed?.username).toBe("grandma");
        expect(renamed?.ownerName).toBe("anna");
    });

    test("update on an unknown account returns null", () => {
        expect(usersRepo.update(999, { role: "admin" }, db)).toBeNull();
    });
});

describe("passwords", () => {
    test("argon2id hash is verified, a wrong password is not", async () => {
        const hash = await hashPassword("correct-horse");
        expect(hash.startsWith("$argon2id$")).toBe(true);
        expect(await verifyPassword("correct-horse", hash)).toBe(true);
        expect(await verifyPassword("wrong-wrong", hash)).toBe(false);
    });

    test("a broken hash does not throw", async () => {
        expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    });

    test("policy: minimum length", () => {
        expect(passwordPolicyError("short")).not.toBeNull();
        expect(passwordPolicyError("long-enough-1")).toBeNull();
    });
});

describe("sessionsRepo", () => {
    test("stores only the hash and finds valid sessions", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, 60_000, {}, db);

        const stored = db.query("SELECT token_hash FROM sessions").get() as { token_hash: string };
        expect(stored.token_hash).toBe(hashToken(token));
        expect(stored.token_hash).not.toContain(token);
        expect(sessionsRepo.findValid(token, db)?.userId).toBe(user.id);
    });

    test("an expired session is not valid", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, -1, {}, db);
        expect(sessionsRepo.findValid(token, db)).toBeNull();
        expect(sessionsRepo.purgeExpired(db)).toBe(1);
    });

    test("removeForUser spares the excluded session", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const keep = newToken();
        sessionsRepo.create(keep, user.id, 60_000, {}, db);
        sessionsRepo.create(newToken(), user.id, 60_000, {}, db);
        expect(sessionsRepo.removeForUser(user.id, hashToken(keep), db)).toBe(1);
        expect(sessionsRepo.findValid(keep, db)).not.toBeNull();
    });

    test("deleting the account deletes its sessions too", () => {
        const user = usersRepo.create({ username: "c", passwordHash: "h", role: "user" }, db);
        const token = newToken();
        sessionsRepo.create(token, user.id, 60_000, {}, db);
        usersRepo.remove(user.id, db);
        expect(sessionsRepo.findValid(token, db)).toBeNull();
    });
});

describe("boxesRepo", () => {
    test("set, replace, clear owner", () => {
        const a = ownersRepo.create("A", null, db);
        const b = ownersRepo.create("B", null, db);
        expect(boxesRepo.setOwner("AABBCC", a.id, db)?.ownerName).toBe("A");
        expect(boxesRepo.setOwner("AABBCC", b.id, db)?.ownerName).toBe("B");
        expect(boxesRepo.setOwner("AABBCC", null, db)).toBeNull();
        expect(boxesRepo.listOwners(db)).toEqual([]);
    });

    test("deleting the owner clears the box assignment", () => {
        const a = ownersRepo.create("A", null, db);
        boxesRepo.setOwner("AABBCC", a.id, db);
        ownersRepo.remove(a.id, db);
        expect(boxesRepo.getOwner("AABBCC", db)).toBeNull();
    });

    test("box state is saved and overwritten", () => {
        boxesRepo.saveState({ boxId: "X", lastRuid: "a", lastRuidTime: 1 }, db);
        boxesRepo.saveState({ boxId: "X", lastRuid: "b", lastRuidTime: 2 }, db);
        expect(boxesRepo.getState("X", db)).toEqual({ boxId: "X", lastRuid: "b", lastRuidTime: 2 });
    });
});

describe("eventsRepo", () => {
    test("foreign tonie on the same box increments instead of adding rows", () => {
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

    test("owner filter applies to both the tonie and the box side", () => {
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
