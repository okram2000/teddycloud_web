/**
 * Automatische Zuordnung "Tonie auf Box" (ADR 0002, Entscheidung 3):
 * Regel, Poller gegen einen simulierten Core und die Box-/Hinweis-Routen.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { boxesRepo } from "../src/db/boxes-repo.ts";
import { eventsRepo } from "../src/db/events-repo.ts";
import { handlePlacement } from "../src/lib/auto-assign.ts";
import { pollOnce } from "../src/lib/box-watcher.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget, type TestAccount } from "./helpers/auth.ts";

const NEW_TONIE = "e0040350c0ffee01";
const BENS_TONIE = "e0040351c0ffee02";

let core: FakeCore;
let dir: string;
let app: Hono<any>;
let anna: TestAccount;
let ben: TestAccount;
let admin: RequestTarget;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-auto-"));
    core = startFakeCore();
    core.tags = [NEW_TONIE, BENS_TONIE].map((ruid) => ({ ruid, uid: ruid }));
    core.boxes = [
        { ID: "AA11", commonName: "aa11", boxName: "Annas Box", boxModel: "1" },
        { ID: "BB22", commonName: "bb22", boxName: "Bens Box", boxModel: "1" },
        { ID: "CC33", commonName: "cc33", boxName: "Gaestebox", boxModel: "1" },
    ];
    for (const box of core.boxes) {
        core.settings.set(`internal.last_ruid|${box.ID}`, "ffffffffffffffff");
        core.settings.set(`internal.last_ruid_time|${box.ID}`, "0");
    }
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    app = createApp();
    admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
    anna = await createAccount(app, "anna");
    ben = await createAccount(app, "ben");
    boxesRepo.setOwner("AA11", anna.user.ownerId);
    boxesRepo.setOwner("BB22", ben.user.ownerId);
    ownersRepo.setForTonie(BENS_TONIE, ben.user.ownerId);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("Regel handlePlacement", () => {
    test("neuer Tonie bekommt den Besitzer der Box", () => {
        const outcome = handlePlacement("AA11", NEW_TONIE);
        expect(outcome.action).toBe("assigned");
        expect(ownersRepo.getForTonie(NEW_TONIE)?.id).toBe(anna.user.ownerId);
    });

    test("fremder Tonie wird nicht umgehaengt, nur protokolliert", () => {
        const outcome = handlePlacement("AA11", BENS_TONIE);
        expect(outcome.action).toBe("foreign");
        expect(ownersRepo.getForTonie(BENS_TONIE)?.id).toBe(ben.user.ownerId);
        if (outcome.action === "foreign") {
            expect(outcome.event.tonieOwnerName).toBe("ben");
            expect(outcome.event.boxOwnerName).toBe("anna");
        }
    });

    test("eigener Tonie: nichts passiert", () => {
        expect(handlePlacement("BB22", BENS_TONIE).action).toBe("already_own");
        expect(eventsRepo.list()).toEqual([]);
    });

    test("Box ohne Besitzer: Tonie bleibt ohne Besitzer", () => {
        expect(handlePlacement("CC33", NEW_TONIE).action).toBe("box_unowned");
        expect(ownersRepo.getForTonie(NEW_TONIE)).toBeNull();
    });
});

describe("Poller gegen simulierten Core", () => {
    test("simuliertes 'Tonie auf Box' ordnet zu, Wiederholung ohne Aenderung tut nichts", async () => {
        core.placeTonie("AA11", NEW_TONIE);
        const first = await pollOnce();
        expect(first).toHaveLength(1);
        expect(first[0]?.outcome.action).toBe("assigned");
        expect(ownersRepo.getForTonie(NEW_TONIE)?.name).toBe("anna");

        expect(await pollOnce()).toEqual([]);
    });

    test("erneutes Auflegen (neuer Zeitstempel) zaehlt fremde Vorkommen hoch", async () => {
        core.placeTonie("AA11", BENS_TONIE);
        await pollOnce();
        core.placeTonie("AA11", BENS_TONIE);
        await pollOnce();
        const events = eventsRepo.list({ openOnly: true });
        expect(events).toHaveLength(1);
        expect(events[0]?.occurrences).toBe(2);
    });

    test("Grossbuchstaben vom Core werden normalisiert", async () => {
        core.placeTonie("AA11", NEW_TONIE.toUpperCase());
        await pollOnce();
        expect(ownersRepo.getForTonie(NEW_TONIE)?.name).toBe("anna");
    });

    test("leerer Wert (ffff...) und Unsinn werden ignoriert", async () => {
        core.placeTonie("AA11", "ffffffffffffffff");
        core.placeTonie("BB22", "kein-ruid");
        expect(await pollOnce()).toEqual([]);
    });

    test("kaputtes Overlay einer Box blockiert die anderen nicht", async () => {
        core.settings.delete("internal.last_ruid|CC33");
        core.placeTonie("AA11", NEW_TONIE);
        const results = await pollOnce();
        expect(results.map((r) => r.boxId)).toEqual(["AA11"]);
    });

    test("parallele Aufrufe verarbeiten ein Ereignis nur einmal", async () => {
        core.placeTonie("AA11", BENS_TONIE);
        const [a, b] = await Promise.all([pollOnce(), pollOnce()]);
        expect(a).toBe(b);
        expect(eventsRepo.list()[0]?.occurrences).toBe(1);
    });

    test("Core weg: Poll wirft, Zustand bleibt unveraendert", async () => {
        core.stop();
        expect(pollOnce()).rejects.toThrow();
    });
});

describe("Box- und Hinweis-Routen", () => {
    const putOwner = (boxId: string, ownerId: number | null) =>
        new Request(`http://bff/api/v2/boxes/${boxId}/owner`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ownerId }),
        });

    test("Admin setzt Box-Besitzer, unbekannte Box 404, Benutzer 403", async () => {
        const set = await admin.request(putOwner("CC33", anna.user.ownerId));
        expect(set.status).toBe(200);
        expect(((await set.json()) as any).owner.name).toBe("anna");
        expect((await admin.request(putOwner("ZZ99", anna.user.ownerId))).status).toBe(404);
        expect((await admin.request(putOwner("CC33", 999))).status).toBe(404);
        expect((await asAccount(app, anna.cookie).request(putOwner("CC33", null))).status).toBe(403);
    });

    test("GET /boxes: Admin alle, Benutzer nur eigene, anonym 401", async () => {
        const all = (await (await admin.request("/api/v2/boxes")).json()) as any;
        expect(all.boxes.map((b: { id: string }) => b.id)).toEqual(["AA11", "BB22", "CC33"]);
        const own = (await (await asAccount(app, anna.cookie).request("/api/v2/boxes")).json()) as any;
        expect(own.boxes.map((b: { id: string }) => b.id)).toEqual(["AA11"]);
        expect((await asAccount(app, null).request("/api/v2/boxes")).status).toBe(401);
    });

    test("POST /boxes/poll: Admin loest Abfrage aus, Benutzer nicht", async () => {
        core.placeTonie("AA11", NEW_TONIE);
        const annaPoll = await asAccount(app, anna.cookie).request(
            new Request("http://bff/api/v2/boxes/poll", { method: "POST" })
        );
        expect(annaPoll.status).toBe(403);
        const poll = (await (await admin.request(new Request("http://bff/api/v2/boxes/poll", { method: "POST" }))).json()) as any;
        expect(poll.results[0].outcome.action).toBe("assigned");
    });

    test("Hinweise: beide Beteiligten sehen sie, Dritte nicht; Bestaetigen", async () => {
        handlePlacement("AA11", BENS_TONIE);
        const carl = await createAccount(app, "carl");
        const list = async (cookie: string) =>
            ((await (await asAccount(app, cookie).request("/api/v2/ownership-events?open=1")).json()) as any).events;

        expect(await list(anna.cookie)).toHaveLength(1);
        expect(await list(ben.cookie)).toHaveLength(1);
        expect(await list(carl.cookie)).toHaveLength(0);

        const id = (await list(anna.cookie))[0].id;
        const ack = (cookie: string) =>
            asAccount(app, cookie).request(new Request(`http://bff/api/v2/ownership-events/${id}/ack`, { method: "POST" }));
        expect((await ack(carl.cookie)).status).toBe(403);
        expect((await ack(ben.cookie)).status).toBe(200);
        expect(await list(anna.cookie)).toHaveLength(0);
        expect((await asAccount(app, anna.cookie).request("/api/v2/ownership-events/999/ack", { method: "POST" })).status).toBe(404);
    });
});
