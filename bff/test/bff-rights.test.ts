/**
 * Rechte-Matrix der BFF-Routen: jede Route mit Admin, Besitzer der Figur,
 * fremdem Benutzer und ohne Login (ADR 0002). Dazu die Filter, mit denen ein
 * Benutzer Listen kleiner sieht.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { categoriesRepo } from "../src/db/categories-repo.ts";
import { bffDecision } from "../src/auth/bff-policy.ts";
import { usersRepo } from "../src/db/users-repo.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";

const RUID = "e0040350c0ffee01";
const OTHER = "e0040351c0ffee02";

type Role = "admin" | "owner" | "foreign" | "anon";

interface World {
    app: Hono<any>;
    clients: Record<Role, RequestTarget>;
    annaOwnerId: number;
    categoryId: number;
}

let core: FakeCore;
let dir: string;
let world: World;

const setup = async (): Promise<World> => {
    freshDb();
    const app = createApp();
    const admin = await createAccount(app, "chef", "admin");
    const anna = await createAccount(app, "anna");
    const ben = await createAccount(app, "ben");
    ownersRepo.setForTonie(RUID, anna.user.ownerId);
    ownersRepo.setForTonie(OTHER, ben.user.ownerId);
    const category = categoriesRepo.create("Hoerspiel", null);
    categoriesRepo.setForTonie(RUID, [category.id]);
    categoriesRepo.setForTonie(OTHER, [category.id]);
    return {
        app,
        clients: {
            admin: asAccount(app, admin.cookie),
            owner: asAccount(app, anna.cookie),
            foreign: asAccount(app, ben.cookie),
            anon: asAccount(app, null),
        },
        annaOwnerId: anna.user.ownerId,
        categoryId: category.id,
    };
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-rights-"));
    core = startFakeCore();
    core.tags = [
        { ruid: RUID, uid: "01:EE:FF:C0:50:03:04:E0" },
        { ruid: OTHER, uid: "02:EE:FF:C0:51:03:04:E0" },
    ];
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "custom_img");
    Bun.env.BFF_CORS_ORIGIN = "*";
    world = await setup();
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

interface Case {
    method: string;
    path: (w: World) => string;
    body?: (w: World) => unknown;
    expect: Record<Role, number>;
}

const all = (status: number): Record<Role, number> => ({ admin: status, owner: status, foreign: status, anon: 401 });
const tonieScoped = (status: number): Record<Role, number> => ({ admin: status, owner: status, foreign: 403, anon: 401 });
const adminOnly = (status: number): Record<Role, number> => ({ admin: status, owner: 403, foreign: 403, anon: 401 });

const CASES: Case[] = [
    { method: "GET", path: () => "/api/v2/auth/me", expect: all(200) },
    { method: "GET", path: () => `/api/v2/tonies/${RUID}/notes`, expect: tonieScoped(200) },
    { method: "POST", path: () => `/api/v2/tonies/${RUID}/notes`, body: () => ({ body: "x" }), expect: tonieScoped(201) },
    { method: "GET", path: () => `/api/v2/tonies/${RUID}/categories`, expect: tonieScoped(200) },
    {
        method: "PUT",
        path: () => `/api/v2/tonies/${RUID}/categories`,
        body: (w) => ({ categoryIds: [w.categoryId] }),
        expect: tonieScoped(200),
    },
    {
        method: "POST",
        path: (w) => `/api/v2/tonies/${RUID}/categories/${w.categoryId}`,
        expect: tonieScoped(201),
    },
    { method: "GET", path: () => `/api/v2/tonies/${RUID}/owner`, expect: tonieScoped(200) },
    { method: "GET", path: () => `/api/v2/tonies/${RUID}/shares`, expect: tonieScoped(200) },
    { method: "PUT", path: () => `/api/v2/tonies/${RUID}/shares`, body: () => ({ ownerIds: [] }), expect: adminOnly(200) },
    { method: "GET", path: () => `/api/v2/tonies/${RUID}/name`, expect: tonieScoped(200) },
    { method: "PUT", path: () => `/api/v2/tonies/${RUID}/name`, body: () => ({ name: "Mein Benjamin" }), expect: tonieScoped(200) },
    { method: "GET", path: () => "/api/v2/tonie-names", expect: all(200) },
    {
        method: "PUT",
        path: () => `/api/v2/tonies/${RUID}/owner`,
        body: (w) => ({ ownerId: w.annaOwnerId }),
        expect: adminOnly(200),
    },
    { method: "DELETE", path: () => `/api/v2/tonies/${RUID}/owner`, expect: adminOnly(204) },
    { method: "GET", path: () => "/api/v2/owners", expect: all(200) },
    { method: "GET", path: () => "/api/v2/owners/assignments", expect: all(200) },
    { method: "POST", path: () => "/api/v2/owners", body: () => ({ name: "Oma" }), expect: adminOnly(201) },
    {
        method: "PATCH",
        path: (w) => `/api/v2/owners/${w.annaOwnerId}`,
        body: () => ({ color: "#000000" }),
        expect: adminOnly(200),
    },
    {
        method: "GET",
        path: (w) => `/api/v2/owners/${w.annaOwnerId}/tonies`,
        expect: { admin: 200, owner: 200, foreign: 403, anon: 401 },
    },
    { method: "GET", path: () => "/api/v2/categories", expect: all(200) },
    { method: "POST", path: () => "/api/v2/categories", body: () => ({ name: "Neu" }), expect: all(201) },
    {
        method: "PATCH",
        path: (w) => `/api/v2/categories/${w.categoryId}`,
        body: () => ({ name: "Umbenannt" }),
        expect: adminOnly(200),
    },
    { method: "DELETE", path: (w) => `/api/v2/categories/${w.categoryId}`, expect: adminOnly(204) },
    { method: "GET", path: (w) => `/api/v2/categories/${w.categoryId}/tonies`, expect: all(200) },
    { method: "GET", path: () => "/api/v2/custom-tonies", expect: all(200) },
    {
        method: "POST",
        path: () => "/api/v2/custom-tonies",
        body: () => ({ model: "RECHTE-1", title: "x" }),
        expect: adminOnly(201),
    },
    {
        method: "POST",
        path: () => "/api/v2/custom-tonies:batch",
        body: () => ({ entries: [{ model: "RECHTE-BATCH" }], upsert: true }),
        expect: adminOnly(201),
    },
    { method: "GET", path: () => "/api/v2/custom-images", expect: all(200) },
    { method: "DELETE", path: () => "/api/v2/custom-images/gibtsnicht.png", expect: adminOnly(404) },
    { method: "GET", path: () => "/api/v2/users", expect: adminOnly(200) },
    {
        method: "POST",
        path: () => "/api/v2/users",
        body: () => ({ username: "neu", password: "lang-genug-1" }),
        expect: adminOnly(201),
    },
];

const send = (client: RequestTarget, testCase: Case): Promise<Response> => {
    const body = testCase.body?.(world);
    return client.request(
        new Request(`http://bff${testCase.path(world)}`, {
            method: testCase.method,
            headers: body === undefined ? {} : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        })
    );
};

describe("Rechte-Matrix BFF", () => {
    for (const testCase of CASES) {
        for (const role of ["admin", "owner", "foreign", "anon"] as Role[]) {
            test(`${testCase.method} ${testCase.path({ annaOwnerId: 2, categoryId: 1 } as World)} als ${role} -> ${testCase.expect[role]}`, async () => {
                const response = await send(world.clients[role], testCase);
                expect(response.status).toBe(testCase.expect[role]);
            });
        }
    }
});

describe("Filter fuer Benutzer", () => {
    test("Benutzer sieht nur den eigenen Besitzer und die eigenen Zuordnungen", async () => {
        const owners = await (await world.clients.owner.request("/api/v2/owners")).json() as any;
        expect(owners.owners.map((o: { name: string }) => o.name)).toEqual(["anna"]);

        const assignments = await (await world.clients.owner.request("/api/v2/owners/assignments")).json() as any;
        expect(assignments.assignments.map((a: { tonieUid: string }) => a.tonieUid)).toEqual([RUID]);

        const adminView = await (await world.clients.admin.request("/api/v2/owners/assignments")).json() as any;
        expect(adminView.assignments).toHaveLength(2);
    });

    test("Kategorie-Filter liefert nur eigene Figuren", async () => {
        const own = await (await world.clients.owner.request(`/api/v2/categories/${world.categoryId}/tonies`)).json() as any;
        expect(own.tonieUids).toEqual([RUID]);
        const admin = await (await world.clients.admin.request(`/api/v2/categories/${world.categoryId}/tonies`)).json() as any;
        expect(admin.tonieUids).toEqual([RUID, OTHER]);
    });

    test("nicht zugeordnete Figur ist fuer Benutzer tabu", async () => {
        const free = "e0040352c0ffee03";
        const response = await world.clients.owner.request(`/api/v2/tonies/${free}/notes`);
        expect(response.status).toBe(403);
    });

    test("Tonie-Namen: Besitzer setzt und entfernt, Liste zeigt Benutzern nur eigene", async () => {
        const { owner, foreign, admin } = world.clients;
        const put = (client: RequestTarget, ruid: string, name: string) =>
            client.request(
                new Request(`http://bff/api/v2/tonies/${ruid}/name`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name }),
                })
            );
        expect(((await (await put(owner, RUID, "  Annas Benjamin ")).json()) as any).name).toBe("Annas Benjamin");
        expect((await put(admin, OTHER, "Bens Figur")).status).toBe(200);
        expect((await put(foreign, RUID, "geklaut")).status).toBe(403);
        expect((await put(owner, RUID, "x".repeat(81))).status).toBe(422);

        const names = async (client: RequestTarget) =>
            ((await (await client.request("/api/v2/tonie-names")).json()) as any).names.map((n: any) => n.name);
        expect(await names(owner)).toEqual(["Annas Benjamin"]);
        expect(await names(foreign)).toEqual(["Bens Figur"]);
        expect((await names(admin)).sort()).toEqual(["Annas Benjamin", "Bens Figur"]);

        // Leer = Name entfernen, es gilt wieder der Modellname.
        expect(((await (await put(owner, RUID, "")).json()) as any).name).toBeNull();
        expect(await names(owner)).toEqual([]);
    });

    test("geteilter Tonie: Mitbesitzer darf wie der Besitzer, sieht ihn in Listen; nur Admin teilt", async () => {
        const { owner, foreign, admin } = world.clients;
        const send = (client: RequestTarget, method: string, path: string, body?: unknown) =>
            client.request(
                new Request(`http://bff${path}`, {
                    method,
                    headers: body === undefined ? {} : { "Content-Type": "application/json" },
                    body: body === undefined ? undefined : JSON.stringify(body),
                })
            );
        const benId = usersRepo.findByUsername("ben")?.ownerId as number;
        expect((await send(foreign, "GET", `/api/v2/tonies/${RUID}/notes`)).status).toBe(403);
        // Anna (Besitzerin) darf nicht teilen - nur der Admin.
        expect((await send(owner, "PUT", `/api/v2/tonies/${RUID}/shares`, { ownerIds: [benId] })).status).toBe(403);
        const shared = await send(admin, "PUT", `/api/v2/tonies/${RUID}/shares`, { ownerIds: [benId] });
        expect(((await shared.json()) as any).shares.map((o: any) => o.name)).toEqual(["ben"]);

        expect((await send(foreign, "GET", `/api/v2/tonies/${RUID}/notes`)).status).toBe(200);
        expect((await send(foreign, "PUT", `/api/v2/tonies/${RUID}/name`, { name: "Bens Sicht" })).status).toBe(200);
        const mine = ((await (await foreign.request("/api/v2/owners/assignments")).json()) as any).assignments;
        expect(mine.map((a: any) => [a.tonieUid, a.ownerName, a.sharedWith])).toEqual([
            [RUID, "anna", ["ben"]],
            [OTHER, "ben", []],
        ]);

        // Freigabe zurueck: wieder gesperrt.
        await send(admin, "PUT", `/api/v2/tonies/${RUID}/shares`, { ownerIds: [] });
        expect((await send(foreign, "GET", `/api/v2/tonies/${RUID}/notes`)).status).toBe(403);
    });

    test("Teilen ohne Besitzer 409, unbekannter Besitzer 404", async () => {
        const { admin } = world.clients;
        const put = (body: unknown) =>
            admin.request(new Request(`http://bff/api/v2/tonies/e0040352c0ffee03/shares`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
        expect((await put({ ownerIds: [world.annaOwnerId] })).status).toBe(409);
        expect((await put({ ownerIds: [9999] })).status).toBe(404);
    });

    test("Admin-Umhaengen wird als 'reassigned' protokolliert", async () => {
        const benOwner = usersRepo.findByUsername("ben")?.ownerId;
        await world.clients.admin.request(
            new Request(`http://bff/api/v2/tonies/${RUID}/owner`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ownerId: benOwner }),
            })
        );
        const { getDb } = await import("../src/db/database.ts");
        const row = getDb().query("SELECT kind, tonie_owner_name, box_owner_name FROM ownership_events").get();
        expect(row).toEqual({ kind: "reassigned", tonie_owner_name: "ben", box_owner_name: "anna" });
    });

    test("Besitzer mit Konto laesst sich nicht loeschen (409)", async () => {
        const response = await world.clients.admin.request(
            new Request(`http://bff/api/v2/owners/${world.annaOwnerId}`, { method: "DELETE" })
        );
        expect(response.status).toBe(409);
    });
});

describe("bffDecision (rein)", () => {
    const user = { id: 5, role: "user", ownerId: 7 } as Parameters<typeof bffDecision>[2];
    const lookup = (ruid: string) => (ruid === RUID ? [7] : []);

    test("Grossschreibung und URL-Kodierung der RUID umgehen den Check nicht", () => {
        expect(bffDecision("GET", `/tonies/${RUID.toUpperCase()}/notes`, user, lookup).allow).toBe(true);
        expect(bffDecision("GET", `/tonies/%65${RUID.slice(1)}/notes`, user, lookup).allow).toBe(true);
        expect(bffDecision("GET", `/tonies/${OTHER}/notes`, user, lookup).allow).toBe(false);
    });

    test("Library-Datei loeschen: nur Eigentuemer; Pfad wird vor dem Nachschlagen normalisiert", () => {
        const files = (path: string) => (path === "/eigen/a.taf" ? 7 : path === "/fremd.taf" ? 8 : null);
        const decide = (path: string, who = user) =>
            bffDecision("DELETE", "/library/file", who, lookup, new URLSearchParams({ path }), files).allow;
        expect(decide("/eigen/a.taf")).toBe(true);
        expect(decide("eigen//a.taf")).toBe(true);
        expect(decide("/fremd.taf")).toBe(false);
        expect(decide("/bestand.taf")).toBe(false);
        expect(decide("/eigen/../fremd.taf")).toBe(false);
        expect(decide("")).toBe(false);
        expect(decide("/fremd.taf", { ...user!, role: "admin" })).toBe(true);
        // Lesen (Nutzung, Liste) darf jeder Angemeldete, zuweisen und Audit nur Admin
        expect(bffDecision("GET", "/library/file/usage", user, lookup).allow).toBe(true);
        expect(bffDecision("PUT", "/library/file/owner", user, lookup).allow).toBe(false);
        expect(bffDecision("GET", "/audit", user, lookup).allow).toBe(false);
    });

    test("OPTIONS (CORS-Preflight) ist immer frei, Login ohne Session auch", () => {
        expect(bffDecision("OPTIONS", "/users", null).allow).toBe(true);
        expect(bffDecision("POST", "/auth/login", null).allow).toBe(true);
        expect(bffDecision("GET", "/auth/login", null).allow).toBe(false);
    });
});
