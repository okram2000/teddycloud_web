/**
 * API tests against the Hono app (no real listener, with a stand-in core).
 * Covers status codes, validation and the coupling to the core.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";
import { expectedSchemaVersion } from "../src/db/database.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";

const RUID = "e0040350c0ffee01";
const UNKNOWN = "e0040350deadbeef";
/** PNG signature plus IHDR with 64x64 pixels - enough for type and dimension checks. */
const PNG = (() => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, 64);
    new DataView(bytes.buffer).setUint32(20, 64);
    return bytes;
})();

// Reason: since ADR 0002 every /api/v2 route requires a login. This file
// checks the functional flows as admin; permissions live in auth-api.test.ts.
let app: RequestTarget;
let core: FakeCore;
let dir: string;

const json = async (response: Response): Promise<any> => response.json();

const post = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const patch = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const put = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const del = (path: string): Request => new Request(`http://bff${path}`, { method: "DELETE" });

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-api-"));
    core = startFakeCore();
    core.tags = [{ ruid: RUID, uid: "01:EE:FF:C0:50:03:04:E0" }];

    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "custom_img");
    Bun.env.BFF_CORE_URL = core.url;

    freshDb();
    const raw = createApp();
    const admin = await createAccount(raw, "admin", "admin");
    app = asAccount(raw, admin.cookie);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("meta", () => {
    test("/health reports ok with schema version and core status", async () => {
        const response = await app.request("/health");
        expect(response.status).toBe(200);

        const body = await json(response);
        expect(body.status).toBe("ok");
        expect(body.schemaVersion).toBe(expectedSchemaVersion());
        expect(body.core.reachable).toBe(true);
        expect(body.db.ok).toBe(true);
        // Reason: /health is public; the internal core URL is nobody's business.
        expect(body.core.url).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain(core.url);
    });

    test("/health stays ok when the core is gone", async () => {
        core.stop();
        const body = await json(await app.request("/health"));

        // Reason: notes and categories keep working without the core;
        // only writes to tonies.custom.json deliberately fail then.
        expect(body.status).toBe("ok");
        expect(body.core.reachable).toBe(false);
    });

    test("/api/info lists the capabilities for feature discovery", async () => {
        const body = await json(await app.request("/api/info"));
        expect(body.basePath).toBe("/api/v2");
        expect(body.features).toEqual({
            notes: true,
            categories: true,
            owners: true,
            customTonies: true,
            customImages: true,
            auth: true,
            boxes: true,
            catalog: true,
            tonieNames: true,
            boxSettings: true,
            libraryOwnership: true,
        });
        // The core is the single writer of the catalog file and the images.
        expect(body.ownership).toEqual(["bff.db"]);
        expect(body.writesThroughCore).toEqual(["tonies.custom.json", "custom_img/**"]);
        expect(JSON.stringify(body)).not.toContain("tonieboxes.custom.json");
    });

    test("unknown paths return 404 in the BFF error format", async () => {
        const response = await app.request("/does-not-exist");
        expect(response.status).toBe(404);
        expect((await json(response)).error).toBe("not_found");
    });
});

describe("notes", () => {
    test("full cycle create, read, update, delete", async () => {
        const created = await json(await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "First note" })));
        expect(created.id).toBeGreaterThan(0);

        const list = await json(await app.request(`/api/v2/tonies/${RUID}/notes`));
        expect(list.notes).toHaveLength(1);

        const updated = await json(
            await app.request(patch(`/api/v2/tonies/${RUID}/notes/${created.id}`, { body: "Corrected" }))
        );
        expect(updated.body).toBe("Corrected");

        expect((await app.request(del(`/api/v2/tonies/${RUID}/notes/${created.id}`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/notes`))).notes).toEqual([]);
    });

    test("rejects a figure the core does not know", async () => {
        const response = await app.request(post(`/api/v2/tonies/${UNKNOWN}/notes`, { body: "x" }));
        expect(response.status).toBe(404);
    });

    test("rejects an invalid RUID with 400", async () => {
        const response = await app.request(post("/api/v2/tonies/not-a-ruid/notes", { body: "x" }));
        expect(response.status).toBe(400);
    });

    test("rejects an empty note with 422", async () => {
        const response = await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "   " }));
        expect(response.status).toBe(422);

        const body = await json(response);
        expect(body.error).toBe("validation_failed");
        expect(body.details[0].path).toBe("body");
    });

    test("rejects broken JSON with 400", async () => {
        const response = await app.request(
            new Request(`http://bff/api/v2/tonies/${RUID}/notes`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{broken",
            })
        );
        expect(response.status).toBe(400);
    });

    test("does not change a note of another figure", async () => {
        const created = await json(await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "mine" })));
        const response = await app.request(patch(`/api/v2/tonies/${UNKNOWN}/notes/${created.id}`, { body: "foreign" }));
        expect(response.status).toBe(404);
    });

    test("reports 502 when the core is unreachable during create", async () => {
        core.stop();
        const response = await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "x" }));
        expect(response.status).toBe(502);
    });
});

describe("categories", () => {
    test("full cycle create, rename, delete", async () => {
        const created = await json(await app.request(post("/api/v2/categories", { name: "Bedtime", color: "#3366ff" })));
        expect(created.name).toBe("Bedtime");

        const renamed = await json(await app.request(patch(`/api/v2/categories/${created.id}`, { name: "Good night" })));
        expect(renamed.name).toBe("Good night");
        expect(renamed.color).toBe("#3366ff");

        expect((await app.request(del(`/api/v2/categories/${created.id}`))).status).toBe(204);
        expect((await json(await app.request("/api/v2/categories"))).categories).toEqual([]);
    });

    test("rejects a duplicate name with 409", async () => {
        await app.request(post("/api/v2/categories", { name: "Music" }));
        const response = await app.request(post("/api/v2/categories", { name: "music" }));

        expect(response.status).toBe(409);
        expect((await json(response)).error).toBe("conflict");
    });

    test("rejects an invalid color with 422", async () => {
        const response = await app.request(post("/api/v2/categories", { name: "Colorful", color: "red" }));
        expect(response.status).toBe(422);
    });

    test("rejects an empty PATCH with 422", async () => {
        const created = await json(await app.request(post("/api/v2/categories", { name: "Here" })));
        expect((await app.request(patch(`/api/v2/categories/${created.id}`, {}))).status).toBe(422);
    });

    test("returns 404 for an unknown category", async () => {
        expect((await app.request(del("/api/v2/categories/999"))).status).toBe(404);
        expect((await app.request("/api/v2/categories/999/tonies")).status).toBe(404);
    });

    test("rejects a nonsensical category id with 400", async () => {
        expect((await app.request(del("/api/v2/categories/abc"))).status).toBe(400);
    });
});

describe("assigning figures to categories", () => {
    const create = async (name: string): Promise<number> =>
        (await json(await app.request(post("/api/v2/categories", { name })))).id;

    test("assigns, lists and removes again", async () => {
        const id = await create("Music");

        const assigned = await json(await app.request(post(`/api/v2/tonies/${RUID}/categories/${id}`, {})));
        expect(assigned.categories).toHaveLength(1);

        const list = await json(await app.request(`/api/v2/tonies/${RUID}/categories`));
        expect(list.categories[0].name).toBe("Music");

        expect((await app.request(del(`/api/v2/tonies/${RUID}/categories/${id}`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/categories`))).categories).toEqual([]);
    });

    test("PUT sets the complete state", async () => {
        const a = await create("A");
        const b = await create("B");

        const replaced = await json(await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [a, b] })));
        expect(replaced.categories.map((k: { name: string }) => k.name)).toEqual(["A", "B"]);

        const reduced = await json(await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [b] })));
        expect(reduced.categories.map((k: { name: string }) => k.name)).toEqual(["B"]);
    });

    test("PUT reports unknown category ids as 400", async () => {
        const response = await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [4711] }));
        expect(response.status).toBe(400);
        expect((await json(response)).message).toContain("4711");
    });

    test("filter returns the figures of a category", async () => {
        const id = await create("Filter");
        await app.request(post(`/api/v2/tonies/${RUID}/categories/${id}`, {}));

        const body = await json(await app.request(`/api/v2/categories/${id}/tonies`));
        expect(body.tonieUids).toEqual([RUID]);
    });

    test("assignment to an unknown figure is rejected", async () => {
        const id = await create("Music");
        expect((await app.request(post(`/api/v2/tonies/${UNKNOWN}/categories/${id}`, {}))).status).toBe(404);
    });
});

describe("custom tonies", () => {
    const example = { model: "CUSTOM-1", title: "Homemade", series: "House", language: "de-de" };

    test("full cycle create, read, update, delete", async () => {
        const created = await json(await app.request(post("/api/v2/custom-tonies", example)));
        expect(created.model).toBe("CUSTOM-1");
        expect(created.pic).toBe("");

        const list = await json(await app.request("/api/v2/custom-tonies"));
        expect(list.entries).toHaveLength(1);

        const updated = await json(await app.request(patch("/api/v2/custom-tonies/CUSTOM-1", { title: "New title" })));
        expect(updated.title).toBe("New title");
        expect(updated.series).toBe("House");

        expect((await app.request(del("/api/v2/custom-tonies/CUSTOM-1"))).status).toBe(204);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });

    test("rejects a duplicate model with 409", async () => {
        await app.request(post("/api/v2/custom-tonies", example));
        expect((await app.request(post("/api/v2/custom-tonies", example))).status).toBe(409);
    });

    test("rejects an invalid hash with 422", async () => {
        const response = await app.request(post("/api/v2/custom-tonies", { model: "X", hash: ["too-short"] }));
        expect(response.status).toBe(422);
        expect((await json(response)).details[0].path).toBe("hash.0");
    });

    test("rejects a model key containing a path", async () => {
        expect((await app.request(post("/api/v2/custom-tonies", { model: "../../evil" }))).status).toBe(422);
        expect((await app.request("/api/v2/custom-tonies/..%2F..%2Fevil")).status).toBe(400);
    });

    test("returns 404 for an unknown model", async () => {
        expect((await app.request("/api/v2/custom-tonies/DOES-NOT-EXIST")).status).toBe(404);
        expect((await app.request(del("/api/v2/custom-tonies/DOES-NOT-EXIST"))).status).toBe(404);
    });

    test("reports 502 when the core fails to write, nothing is left over", async () => {
        core.failCustomJsonWrites = true;

        const response = await app.request(post("/api/v2/custom-tonies", example));
        expect(response.status).toBe(502);
        expect((await json(response)).error).toBe("core_unavailable");

        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });

    test("an entry without series is rejected with 422 before it reaches the core", async () => {
        const response = await app.request(post("/api/v2/custom-tonies", { model: "NO-SERIES" }));
        expect(response.status).toBe(422);
        expect((await json(response)).details[0].path).toBe("series");
        expect(core.customJsonRequests).toEqual([]);
    });

    test("audio_id and hash of different length: 422", async () => {
        const response = await app.request(
            post("/api/v2/custom-tonies", { ...example, audio_id: ["1", "2"], hash: ["0123456789abcdef0123456789abcdef01234567"] })
        );
        expect(response.status).toBe(422);
    });

    test("content the core refuses comes back as 422 rejected_by_core with its message", async () => {
        await writeFile(join(dir, "tonies.custom.json"), JSON.stringify([{ model: "BY-HAND" }]));
        const response = await app.request(post("/api/v2/custom-tonies", example));
        expect(response.status).toBe(422);
        const body = await json(response);
        expect(body.error).toBe("rejected_by_core");
        expect(body.message).toContain("'series' is required");
    });

    test("core-view confirms visibility in the core", async () => {
        await app.request(post("/api/v2/custom-tonies", example));
        const body = await json(await app.request("/api/v2/custom-tonies/CUSTOM-1/core-view"));
        expect(body.visibleInCore).toBe(true);
    });
});

describe("batch endpoint custom-tonies:batch (#9)", () => {
    const BATCH = "/api/v2/custom-tonies:batch";
    const many = (n: number, prefix = "BATCH") =>
        Array.from({ length: n }, (_, i) => ({ model: `${prefix}-${i + 1}`, series: `Series ${i + 1}` }));

    test("n entries, one core upsert (one write, one reload in the core)", async () => {
        const before = core.customJsonWrites;
        const response = await app.request(post(BATCH, { entries: many(50) }));
        expect(response.status).toBe(201);
        expect(await json(response)).toEqual({ created: 50, updated: 0 });
        expect(core.customJsonWrites - before).toBe(1);
        expect(core.reloadTriggers).toBe(0);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toHaveLength(50);
    });

    test("existing model: 409 and nothing written; with upsert replaced (known fields entirely, like a new entry)", async () => {
        await app.request(post("/api/v2/custom-tonies", { model: "BATCH-2", series: "old", title: "stays" }));
        expect((await app.request(post(BATCH, { entries: many(3) }))).status).toBe(409);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toHaveLength(1);

        const response = await app.request(post(BATCH, { entries: many(3), upsert: true }));
        expect(await json(response)).toEqual({ created: 2, updated: 1 });
        const entry = await json(await app.request("/api/v2/custom-tonies/BATCH-2"));
        expect(entry).toMatchObject({ series: "Series 2", title: "" });
    });

    test("duplicate model in the batch, empty and oversized batch: 422", async () => {
        const duplicate = await app.request(post(BATCH, { entries: [...many(2), { model: "BATCH-1", series: "x" }] }));
        expect(duplicate.status).toBe(422);
        expect((await json(duplicate)).details[0].path).toBe("entries.2.model");
        expect((await app.request(post(BATCH, { entries: [] }))).status).toBe(422);
        expect((await app.request(post(BATCH, { entries: many(501) }))).status).toBe(422);
        expect((await app.request(post(BATCH, { entries: [{ model: "X", hash: ["short"] }] }))).status).toBe(422);
    });

    test("core write fails: 502, file unchanged", async () => {
        core.failCustomJsonWrites = true;
        expect((await app.request(post(BATCH, { entries: many(5) }))).status).toBe(502);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });
});

describe("images", () => {
    const upload = (name: string, bytes: Uint8Array): Request => {
        const form = new FormData();
        form.append("file", new File([bytes.slice().buffer as ArrayBuffer], name));
        return new Request("http://bff/api/v2/custom-images", { method: "POST", body: form });
    };

    test("uploads a PNG and returns the core path", async () => {
        const response = await app.request(upload("example.png", PNG));
        expect(response.status).toBe(201);

        const body = await json(response);
        expect(body.url).toBe("/custom_img/example.png");

        const list = await json(await app.request("/api/v2/custom-images"));
        expect(list.images).toHaveLength(1);
    });

    test("the image reaches custom_img through the core's file API", async () => {
        await app.request(upload("example.png", PNG));
        expect(new Uint8Array(await readFile(join(dir, "custom_img", "example.png")))).toEqual(PNG);
    });

    test("gallery uploads get the same pixel limits as catalog images", async () => {
        const tiny = PNG.slice();
        new DataView(tiny.buffer).setUint32(16, 8);
        const tooSmall = await app.request(upload("tiny.png", tiny));
        expect(tooSmall.status).toBe(400);
        expect((await json(tooSmall)).message).toContain("8x64");
        const huge = PNG.slice();
        new DataView(huge.buffer).setUint32(20, 30000);
        expect((await app.request(upload("huge.png", huge))).status).toBe(400);
        expect((await json(await app.request("/api/v2/custom-images"))).images).toEqual([]);
    });

    test("rejects a disguised file with 400", async () => {
        const html = new TextEncoder().encode("<html>");
        expect((await app.request(upload("evil.png", html))).status).toBe(400);
    });

    test("rejects a disallowed extension with 400", async () => {
        expect((await app.request(upload("script.sh", PNG))).status).toBe(400);
    });

    test("rejects a request without a file with 400", async () => {
        const form = new FormData();
        form.append("name", "no file");
        const response = await app.request(
            new Request("http://bff/api/v2/custom-images", { method: "POST", body: form })
        );
        expect(response.status).toBe(400);
    });

    test("image in use: list names the model, delete 409 until it is free", async () => {
        await app.request(upload("figure.png", PNG));
        await app.request(post("/api/v2/custom-tonies", { model: "IMAGE-1", series: "x", pic: "/custom_img/figure.png" }));
        const list = await json(await app.request("/api/v2/custom-images"));
        expect(list.images.find((image: any) => image.name === "figure.png").usedBy).toEqual(["IMAGE-1"]);
        expect((await app.request(del("/api/v2/custom-images/figure.png"))).status).toBe(409);

        await app.request(del("/api/v2/custom-tonies/IMAGE-1"));
        expect((await app.request(del("/api/v2/custom-images/figure.png"))).status).toBe(204);
    });

    test("deletes an image and reports 404 afterwards", async () => {
        await app.request(upload("gone.png", PNG));
        expect((await app.request(del("/api/v2/custom-images/gone.png"))).status).toBe(204);
        expect((await app.request(del("/api/v2/custom-images/gone.png"))).status).toBe(404);
    });
});

describe("owners", () => {
    test("full cycle create, rename, delete", async () => {
        const created = await json(await app.request(post("/api/v2/owners", { name: "Alicia", color: "#f5222d" })));
        expect(created.name).toBe("Alicia");

        const renamed = await json(await app.request(patch(`/api/v2/owners/${created.id}`, { name: "Alice" })));
        expect(renamed.name).toBe("Alice");
        expect(renamed.color).toBe("#f5222d");

        expect((await app.request(del(`/api/v2/owners/${created.id}`))).status).toBe(204);
        // Only the owner of the admin account running the test is left.
        const rest = (await json(await app.request("/api/v2/owners"))).owners;
        expect(rest.map((owner: { name: string }) => owner.name)).toEqual(["admin"]);
    });

    test("rejects a duplicate name with 409", async () => {
        await app.request(post("/api/v2/owners", { name: "Dad" }));
        const response = await app.request(post("/api/v2/owners", { name: "dad" }));

        expect(response.status).toBe(409);
        expect((await json(response)).error).toBe("conflict");
    });

    test("rejects an invalid color with 422", async () => {
        expect((await app.request(post("/api/v2/owners", { name: "Colorful", color: "red" }))).status).toBe(422);
    });

    test("rejects an empty PATCH with 422", async () => {
        const created = await json(await app.request(post("/api/v2/owners", { name: "Here" })));
        expect((await app.request(patch(`/api/v2/owners/${created.id}`, {}))).status).toBe(422);
    });

    test("returns 404 for an unknown owner", async () => {
        expect((await app.request(del("/api/v2/owners/999"))).status).toBe(404);
        expect((await app.request("/api/v2/owners/999/tonies")).status).toBe(404);
    });

    test("rejects a nonsensical owner id with 400", async () => {
        expect((await app.request(del("/api/v2/owners/abc"))).status).toBe(400);
    });

    test("/api/info reports the feature", async () => {
        expect((await json(await app.request("/api/info"))).features.owners).toBe(true);
    });
});

describe("assigning figures to owners", () => {
    const create = async (name: string): Promise<number> =>
        (await json(await app.request(post("/api/v2/owners", { name })))).id;

    test("assigns, reads and clears again", async () => {
        const id = await create("Alice");

        const assigned = await json(await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id })));
        expect(assigned.owner.name).toBe("Alice");

        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner.id).toBe(id);

        expect((await app.request(del(`/api/v2/tonies/${RUID}/owner`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner).toBeNull();
        expect((await app.request(del(`/api/v2/tonies/${RUID}/owner`))).status).toBe(404);
    });

    test("a second owner replaces the first", async () => {
        const alice = await create("Alice");
        const dad = await create("Dad");

        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: alice }));
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: dad }));

        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner.name).toBe("Dad");
        expect((await json(await app.request(`/api/v2/owners/${alice}/tonies`))).tonieUids).toEqual([]);
    });

    test("ownerId null clears the assignment", async () => {
        const id = await create("Grandma");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        const cleared = await json(await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: null })));
        expect(cleared.owner).toBeNull();
    });

    test("reports an unknown owner as 404", async () => {
        expect((await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: 4711 }))).status).toBe(404);
    });

    test("rejects a missing ownerId field with 422", async () => {
        expect((await app.request(put(`/api/v2/tonies/${RUID}/owner`, {}))).status).toBe(422);
    });

    test("assignment to an unknown figure is rejected", async () => {
        const id = await create("Alice");
        expect((await app.request(put(`/api/v2/tonies/${UNKNOWN}/owner`, { ownerId: id }))).status).toBe(404);
    });

    test("filter returns the figures of an owner", async () => {
        const id = await create("Alice");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        expect((await json(await app.request(`/api/v2/owners/${id}/tonies`))).tonieUids).toEqual([RUID]);
    });

    test("assignments returns all assignments at once", async () => {
        const id = await create("Alice");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        const body = await json(await app.request("/api/v2/owners/assignments"));
        expect(body.assignments).toEqual([{ tonieUid: RUID, ownerId: id, ownerName: "Alice", color: null, sharedWith: [] }]);
    });
});
