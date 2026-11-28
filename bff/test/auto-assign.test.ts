/**
 * Automatic "tonie on box" assignment (ADR 0002, decision 3):
 * rule, poller against a simulated core, and the box/notice routes.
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
        { ID: "AA11", commonName: "aa11", boxName: "Anna's box", boxModel: "1" },
        { ID: "BB22", commonName: "bb22", boxName: "Ben's box", boxModel: "1" },
        { ID: "CC33", commonName: "cc33", boxName: "Guest box", boxModel: "1" },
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
    admin = asAccount(app, (await createAccount(app, "boss", "admin")).cookie);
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

describe("handlePlacement rule", () => {
    test("a new tonie gets the owner of the box", () => {
        const outcome = handlePlacement("AA11", NEW_TONIE);
        expect(outcome.action).toBe("assigned");
        expect(ownersRepo.getForTonie(NEW_TONIE)?.id).toBe(anna.user.ownerId);
    });

    test("a foreign tonie is not reassigned, only logged", () => {
        const outcome = handlePlacement("AA11", BENS_TONIE);
        expect(outcome.action).toBe("foreign");
        expect(ownersRepo.getForTonie(BENS_TONIE)?.id).toBe(ben.user.ownerId);
        if (outcome.action === "foreign") {
            expect(outcome.event.tonieOwnerName).toBe("ben");
            expect(outcome.event.boxOwnerName).toBe("anna");
        }
    });

    test("own tonie: nothing happens", () => {
        expect(handlePlacement("BB22", BENS_TONIE).action).toBe("already_own");
        expect(eventsRepo.list()).toEqual([]);
    });

    test("shared tonie on the co-owner's box: no notice, ownership stays", () => {
        ownersRepo.setSharesForTonie(BENS_TONIE, [anna.user.ownerId]);
        expect(handlePlacement("AA11", BENS_TONIE).action).toBe("already_own");
        expect(ownersRepo.getForTonie(BENS_TONIE)?.id).toBe(ben.user.ownerId);
        expect(eventsRepo.list()).toEqual([]);
    });

    test("box without owner: tonie stays without owner", () => {
        expect(handlePlacement("CC33", NEW_TONIE).action).toBe("box_unowned");
        expect(ownersRepo.getForTonie(NEW_TONIE)).toBeNull();
    });
});

describe("poller against a simulated core", () => {
    test("simulated 'tonie on box' assigns, repeating without change does nothing", async () => {
        core.placeTonie("AA11", NEW_TONIE);
        const first = await pollOnce();
        expect(first).toHaveLength(1);
        expect(first[0]?.outcome.action).toBe("assigned");
        expect(ownersRepo.getForTonie(NEW_TONIE)?.name).toBe("anna");

        expect(await pollOnce()).toEqual([]);
    });

    test("placing again (new timestamp) increments foreign occurrences", async () => {
        core.placeTonie("AA11", BENS_TONIE);
        await pollOnce();
        core.placeTonie("AA11", BENS_TONIE);
        await pollOnce();
        const events = eventsRepo.list({ openOnly: true });
        expect(events).toHaveLength(1);
        expect(events[0]?.occurrences).toBe(2);
    });

    test("uppercase from the core is normalized", async () => {
        core.placeTonie("AA11", NEW_TONIE.toUpperCase());
        await pollOnce();
        expect(ownersRepo.getForTonie(NEW_TONIE)?.name).toBe("anna");
    });

    test("empty value (ffff...) and nonsense are ignored", async () => {
        core.placeTonie("AA11", "ffffffffffffffff");
        core.placeTonie("BB22", "not-a-ruid");
        expect(await pollOnce()).toEqual([]);
    });

    test("a broken overlay of one box does not block the others", async () => {
        core.settings.delete("internal.last_ruid|CC33");
        core.placeTonie("AA11", NEW_TONIE);
        const results = await pollOnce();
        expect(results.map((r) => r.boxId)).toEqual(["AA11"]);
    });

    test("parallel calls process an event only once", async () => {
        core.placeTonie("AA11", BENS_TONIE);
        const [a, b] = await Promise.all([pollOnce(), pollOnce()]);
        expect(a).toBe(b);
        expect(eventsRepo.list()[0]?.occurrences).toBe(1);
    });

    test("core gone: poll throws, state stays unchanged", async () => {
        core.stop();
        expect(pollOnce()).rejects.toThrow();
    });
});

describe("box and notice routes", () => {
    const putOwner = (boxId: string, ownerId: number | null) =>
        new Request(`http://bff/api/v2/boxes/${boxId}/owner`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ownerId }),
        });

    test("admin sets box owner, unknown box 404, user 403", async () => {
        const set = await admin.request(putOwner("CC33", anna.user.ownerId));
        expect(set.status).toBe(200);
        expect(((await set.json()) as any).owner.name).toBe("anna");
        expect((await admin.request(putOwner("ZZ99", anna.user.ownerId))).status).toBe(404);
        expect((await admin.request(putOwner("CC33", 999))).status).toBe(404);
        expect((await asAccount(app, anna.cookie).request(putOwner("CC33", null))).status).toBe(403);
    });

    test("GET /boxes: admin all, user only own, anonymous 401", async () => {
        const all = (await (await admin.request("/api/v2/boxes")).json()) as any;
        expect(all.boxes.map((b: { id: string }) => b.id)).toEqual(["AA11", "BB22", "CC33"]);
        const own = (await (await asAccount(app, anna.cookie).request("/api/v2/boxes")).json()) as any;
        expect(own.boxes.map((b: { id: string }) => b.id)).toEqual(["AA11"]);
        expect((await asAccount(app, null).request("/api/v2/boxes")).status).toBe(401);
    });

    test("POST /boxes/poll: admin triggers a poll, user does not", async () => {
        core.placeTonie("AA11", NEW_TONIE);
        const annaPoll = await asAccount(app, anna.cookie).request(
            new Request("http://bff/api/v2/boxes/poll", { method: "POST" })
        );
        expect(annaPoll.status).toBe(403);
        const poll = (await (await admin.request(new Request("http://bff/api/v2/boxes/poll", { method: "POST" }))).json()) as any;
        expect(poll.results[0].outcome.action).toBe("assigned");
    });

    test("notices: both parties see them, third parties do not; acknowledging", async () => {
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

describe("notice list: owner stays, change only by hand", () => {
    const events = async (target: RequestTarget) =>
        ((await (await target.request("/api/v2/ownership-events?open=1")).json()) as any).events as any[];
    const transfer = (target: RequestTarget, id: number) =>
        target.request(new Request(`http://bff/api/v2/ownership-events/${id}/transfer`, { method: "POST" }));

    test("a new tonie on Anna's box is assigned to Anna, a notice is created", async () => {
        core.placeTonie("AA11", NEW_TONIE);
        await pollOnce();
        expect(ownersRepo.getForTonie(NEW_TONIE)?.name).toBe("anna");
        const list = await events(asAccount(app, anna.cookie));
        expect(list.map((e) => [e.kind, e.tonieUid])).toEqual([["auto_assigned", NEW_TONIE]]);
    });

    test("a known tonie on a foreign box stays with its owner, notice for both", async () => {
        // Ben's tonie first on Anna's box, then on the guest box: never a change of owner.
        core.placeTonie("AA11", BENS_TONIE);
        await pollOnce();
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("ben");
        boxesRepo.setOwner("CC33", anna.user.ownerId);
        core.placeTonie("CC33", BENS_TONIE);
        await pollOnce();
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("ben");

        const forBen = await events(asAccount(app, ben.cookie));
        expect(forBen.map((e) => [e.kind, e.boxId])).toEqual([
            ["foreign_tonie", "CC33"],
            ["foreign_tonie", "AA11"],
        ]);
        expect(await events(asAccount(app, anna.cookie))).toHaveLength(2);
    });

    test("previous owner hands over: the tonie then belongs to the box owner", async () => {
        const event = handlePlacement("AA11", BENS_TONIE);
        if (event.action !== "foreign") throw new Error("expected: foreign");
        const id = event.event.id;

        // The box owner alone and uninvolved users may not.
        const carl = await createAccount(app, "carl");
        expect((await transfer(asAccount(app, anna.cookie), id)).status).toBe(403);
        expect((await transfer(asAccount(app, carl.cookie), id)).status).toBe(403);
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("ben");

        const done = await transfer(asAccount(app, ben.cookie), id);
        expect(done.status).toBe(200);
        expect(((await done.json()) as any).owner.name).toBe("anna");
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("anna");

        // Notice done, change logged with actor.
        expect(eventsRepo.get(id)?.acknowledgedAt).not.toBeNull();
        const reassigned = eventsRepo.list().find((e) => e.kind === "reassigned");
        expect(reassigned?.tonieOwnerName).toBe("anna");
        expect(reassigned?.boxOwnerName).toBe("ben");
        expect(reassigned?.actorUserId).toBe(ben.user.id);

        // Second click on the same notice: owner no longer matches -> 409.
        expect((await transfer(admin, id)).status).toBe(409);
    });

    test("admin reassigns from the notice; wrong notice kind 409, unknown 404", async () => {
        const foreign = handlePlacement("AA11", BENS_TONIE);
        const assigned = handlePlacement("BB22", NEW_TONIE);
        if (foreign.action !== "foreign" || assigned.action !== "assigned") throw new Error("precondition");

        expect((await transfer(admin, assigned.event.id)).status).toBe(409);
        expect((await transfer(admin, 999)).status).toBe(404);
        expect((await transfer(admin, foreign.event.id)).status).toBe(200);
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("anna");

        // Afterwards the new assignment applies: placing it on Anna's box again is "own tonie".
        expect(handlePlacement("AA11", BENS_TONIE).action).toBe("already_own");
        // ... and on Ben's box a new notice, without switching back.
        expect(handlePlacement("BB22", BENS_TONIE).action).toBe("foreign");
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("anna");
    });

    test("admin can reassign any tonie directly (PUT /tonies/:uid/owner)", async () => {
        const put = await admin.request(
            new Request(`http://bff/api/v2/tonies/${BENS_TONIE}/owner`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ownerId: anna.user.ownerId }),
            })
        );
        expect(put.status).toBe(200);
        expect(ownersRepo.getForTonie(BENS_TONIE)?.name).toBe("anna");
    });
});
