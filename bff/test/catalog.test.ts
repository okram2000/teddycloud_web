/**
 * Song metadata and images as catalog overrides: create, update,
 * reset exactly, image validation, permissions.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { catalogRepo } from "../src/db/catalog-repo.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { imageDimensions } from "../src/lib/image-dimensions.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";

const HASH = "0123456789abcdef0123456789abcdef01234567";
const AUDIO = "1700000123";
const SONG = `/api/v2/catalog/songs/${AUDIO}/${HASH}`;
const RUID = "e0040d01dddd0001";
const TONIE = `/api/v2/catalog/tonies/${RUID}`;

let core: FakeCore;
let dir: string;
let app: Hono<any>;
let admin: RequestTarget;

const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
});
const customFile = async (): Promise<Record<string, unknown>[]> => {
    try {
        return JSON.parse(await readFile(join(dir, "tonies.custom.json"), "utf8"));
    } catch {
        return [];
    }
};

/** Minimal PNG header with IHDR; the check reads nothing more. */
const png = (width: number, height: number): Uint8Array => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, width);
    new DataView(b.buffer).setUint32(20, height);
    return b;
};
const upload = (target: RequestTarget, bytes: Uint8Array, name = "image.png", forTarget = `song-${HASH.slice(0, 16)}`) => {
    const form = new FormData();
    form.set("file", new File([bytes], name));
    form.set("for", forTarget);
    return target.request(new Request("http://bff/api/v2/catalog/images", { method: "POST", body: form }));
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-catalog-"));
    core = startFakeCore();
    core.tags = [{ ruid: RUID, uid: RUID }];
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "img");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    app = createApp();
    admin = asAccount(app, (await createAccount(app, "boss", "admin")).cookie);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("song metadata", () => {
    test("create, update, reset without a previous entry", async () => {
        const first = await admin.request(SONG, json("PUT", { series: "Example artist", title: "Christmas Songs", episodes: "Song 1", tracks: ["A", "B"] }));
        expect(first.status).toBe(200);
        const entry = (await first.json()) as any;
        expect(entry.audio_id).toEqual([AUDIO]);
        expect(entry.hash).toEqual([HASH]);
        expect(entry.series).toBe("Example artist");
        expect(core.customJsonWrites).toBe(1);
        expect(core.reloadTriggers).toBe(0);
        expect(catalogRepo.get("song", `${AUDIO}:${HASH}`)?.originalEntry).toBeNull();

        await admin.request(SONG, json("PUT", { episodes: "Song 2" }));
        const file = await customFile();
        expect(file).toHaveLength(1);
        expect(file[0]).toMatchObject({ series: "Example artist", episodes: "Song 2", tracks: ["A", "B"] });
        // The backup stays the one from the first time.
        expect(catalogRepo.get("song", `${AUDIO}:${HASH}`)?.originalEntry).toBeNull();

        expect((await admin.request(SONG, { method: "DELETE" })).status).toBe(204);
        expect(await customFile()).toEqual([]);
        expect(catalogRepo.list()).toEqual([]);
        expect((await admin.request(SONG, { method: "DELETE" })).status).toBe(404);
    });

    test("an existing entry with this hash is edited and restored exactly", async () => {
        const handmade = { no: "7", model: "custom", audio_id: [AUDIO], hash: [HASH.toUpperCase()], series: "Old", pic: "/custom_img/old.png", extra: 1 };
        await writeFile(join(dir, "tonies.custom.json"), JSON.stringify([handmade]));

        await admin.request(SONG, json("PUT", { series: "New", pic: "/custom_img/new.png" }));
        let file = await customFile();
        expect(file).toHaveLength(1);
        expect(file[0]).toMatchObject({ model: "custom", series: "New", pic: "/custom_img/new.png", extra: 1 });

        await admin.request(SONG, { method: "DELETE" });
        file = await customFile();
        // Restored exactly - plus the empty standard fields the core adds when
        // it normalizes an entry it writes.
        expect(file).toEqual([{ ...handmade, title: "", episodes: "", release: "", language: "", category: "", tracks: [] }]);
    });

    test("a song edited only by title gets a series - the core refuses entries without", async () => {
        const response = await admin.request(SONG, json("PUT", { title: "Only a title" }));
        expect(response.status).toBe(200);
        expect((await customFile())[0]).toMatchObject({ title: "Only a title", series: "Only a title" });
    });

    test("invalid keys and fields", async () => {
        expect((await admin.request(`/api/v2/catalog/songs/abc/${HASH}`, json("PUT", { series: "x" }))).status).toBe(400);
        expect((await admin.request(`/api/v2/catalog/songs/${AUDIO}/1234`, json("PUT", { series: "x" }))).status).toBe(400);
        expect((await admin.request(SONG, json("PUT", { series: "x".repeat(300) }))).status).toBe(422);
    });

    test("core write fails: file unchanged, no backup left behind", async () => {
        core.failCustomJsonWrites = true;
        const response = await admin.request(SONG, json("PUT", { series: "x" }));
        expect(response.status).toBe(502);
        expect(await customFile()).toEqual([]);
        expect(catalogRepo.list()).toEqual([]);
    });
});

describe("tonie image", () => {
    test("official figure: replacing the image keeps the names, resetting removes the override", async () => {
        core.tonieModels.set(RUID, "10000123");
        core.catalog.set("10000123", { model: "10000123", series: "Benjamin", episode: "Zoo", picture: "https://x/orig.png", language: "de-de", tracks: ["T1"] });

        const saved = (await (await admin.request(TONIE, json("PUT", { pic: "/custom_img/tonie-new.png" }))).json()) as any;
        expect(saved).toMatchObject({ model: "10000123", series: "Benjamin", episodes: "Zoo", tracks: ["T1"], pic: "/custom_img/tonie-new.png" });

        const view = (await (await admin.request(TONIE)).json()) as any;
        expect(view.model).toBe("10000123");
        expect(view.override.originalEntry).toBeNull();

        expect((await admin.request(TONIE, { method: "DELETE" })).status).toBe(204);
        expect(await customFile()).toEqual([]);
        expect(core.tonieModels.get(RUID)).toBe("10000123");
    });

    test("a figure without an official match and without series still gets one", async () => {
        core.tonieModels.set(RUID, "unknown-model");
        const response = await admin.request(TONIE, json("PUT", { pic: "/custom_img/a.png" }));
        expect(response.status).toBe(200);
        expect((await customFile())[0]).toMatchObject({ model: "unknown-model", series: "unknown-model" });
    });

    test("a tag without a model gets its own key, resetting restores the empty one", async () => {
        await admin.request(TONIE, json("PUT", { pic: "/custom_img/a.png", series: "Self-recorded" }));
        expect(core.tonieModels.get(RUID)).toBe(`bff-tonie-${RUID}`);
        expect((await customFile())[0]).toMatchObject({ model: `bff-tonie-${RUID}`, pic: "/custom_img/a.png" });

        // Second change: model stays, backup stays.
        await admin.request(TONIE, json("PUT", { pic: "/custom_img/b.png" }));
        expect(await customFile()).toHaveLength(1);
        expect(catalogRepo.get("tonie", `bff-tonie-${RUID}`)?.originalTonieModel).toBe("");

        await admin.request(TONIE, { method: "DELETE" });
        expect(core.tonieModels.get(RUID)).toBe("");
        expect(await customFile()).toEqual([]);
    });
});

describe("image upload", () => {
    test("a valid PNG gets a unique name and never overwrites", async () => {
        const a = (await (await upload(admin, png(256, 256))).json()) as any;
        const b = (await (await upload(admin, png(256, 256))).json()) as any;
        expect(a.url).toMatch(/^\/custom_img\/song-0123456789abcdef-\d{8}T\d{6}-[0-9a-f]{8}\.png$/);
        expect(a.name).not.toBe(b.name);
        expect(await readdir(join(dir, "img"))).toHaveLength(2);
    });

    test("wrong type, wrong content, too large, too small, wrong target", async () => {
        expect((await upload(admin, png(64, 64), "x.svg")).status).toBe(400);
        expect((await upload(admin, new TextEncoder().encode("<html>"), "x.png")).status).toBe(400);
        expect((await upload(admin, png(5000, 100))).status).toBe(400);
        expect((await upload(admin, png(8, 8))).status).toBe(400);
        expect((await upload(admin, png(64, 64), "x.png", "../etc")).status).toBe(400);
        Bun.env.BFF_MAX_IMAGE_BYTES = "10";
        try {
            expect((await upload(admin, png(64, 64))).status).toBe(400);
        } finally {
            delete Bun.env.BFF_MAX_IMAGE_BYTES;
        }
    });
});

describe("permissions", () => {
    test("user 403, anonymous 401", async () => {
        const anna = asAccount(app, (await createAccount(app, "anna")).cookie);
        expect((await anna.request(SONG, json("PUT", { series: "x" }))).status).toBe(403);
        expect((await anna.request("/api/v2/catalog/overrides")).status).toBe(403);
        expect((await upload(anna, png(64, 64))).status).toBe(403);
        expect((await asAccount(app, null).request(TONIE)).status).toBe(401);
    });
});

describe("owner changes the image of their figure", () => {
    const OTHER = "e0040d02dddd0002";
    let anna: RequestTarget;
    let ben: RequestTarget;

    beforeEach(async () => {
        core.tags = [
            { ruid: RUID, uid: RUID },
            { ruid: OTHER, uid: OTHER },
        ];
        core.tonieModels.set(RUID, "10000123");
        core.tonieModels.set(OTHER, "10000123");
        core.catalog.set("10000123", { model: "10000123", series: "Benjamin", episode: "Zoo", picture: "https://x/orig.png", language: "de-de", tracks: ["T1"] });
        const a = await createAccount(app, "anna");
        const b = await createAccount(app, "ben");
        ownersRepo.setForTonie(RUID, a.user.ownerId);
        ownersRepo.setForTonie(OTHER, b.user.ownerId);
        anna = asAccount(app, a.cookie);
        ben = asAccount(app, b.cookie);
    });

    test("only this tag gets the image, Ben's identical figure stays", async () => {
        const saved = (await (await anna.request(TONIE, json("PUT", { pic: "/custom_img/tonie-anna.png" }))).json()) as any;
        expect(saved).toMatchObject({ model: `bff-tonie-${RUID}`, series: "Benjamin", episodes: "Zoo", pic: "/custom_img/tonie-anna.png" });
        expect(core.tonieModels.get(RUID)).toBe(`bff-tonie-${RUID}`);
        expect(core.tonieModels.get(OTHER)).toBe("10000123");
        expect((await customFile()).map((entry) => entry.model)).toEqual([`bff-tonie-${RUID}`]);

        // Reset: own model gone, old model back on the tag.
        expect((await anna.request(TONIE, { method: "DELETE" })).status).toBe(204);
        expect(core.tonieModels.get(RUID)).toBe("10000123");
        expect(await customFile()).toEqual([]);
    });

    test("foreign figure: read, update, reset 403", async () => {
        const foreign = `/api/v2/catalog/tonies/${OTHER}`;
        expect((await anna.request(foreign)).status).toBe(403);
        expect((await anna.request(foreign, json("PUT", { pic: "/custom_img/x.png" }))).status).toBe(403);
        expect((await anna.request(foreign, { method: "DELETE" })).status).toBe(403);
        expect(core.tonieModels.get(OTHER)).toBe("10000123");
    });

    test("the owner cannot reset the admin's model-wide change", async () => {
        await admin.request(TONIE, json("PUT", { pic: "/custom_img/admin.png" }));
        expect((await anna.request(TONIE, { method: "DELETE" })).status).toBe(403);
        expect(catalogRepo.get("tonie", "10000123")).not.toBeNull();
    });

    test("upload only for one's own figure, songs and overview remain admin-only", async () => {
        expect((await upload(anna, png(64, 64), "a.png", `tonie-${RUID}`)).status).toBe(201);
        expect((await upload(anna, png(64, 64), "a.png", `tonie-${OTHER}`)).status).toBe(403);
        expect((await upload(anna, png(64, 64), "a.png", "song-0123456789abcdef")).status).toBe(403);
        expect((await anna.request(SONG, json("PUT", { series: "x" }))).status).toBe(403);
        expect((await anna.request("/api/v2/catalog/overrides")).status).toBe(403);
        expect((await ben.request(TONIE)).status).toBe(403);
    });
});

describe("YAML for tonies-json (#7)", () => {
    const body = { article: "10000123", audioId: "1700000123", hash: HASH.toUpperCase(), size: 40086699, tracks: 3 };
    const yaml = async (input: unknown, target: RequestTarget = admin) =>
        target.request("/api/v2/catalog/contrib-yaml", json("POST", input));

    test("official article: data prefilled, ids entry like upstream, valid YAML", async () => {
        core.catalog.set("10000123", { model: "10000123", series: "Example series", episode: "Example episode", picture: "https://x/p.png", language: "de-de", tracks: ["Example episode", "true", "Part: 2"] });
        const response = await yaml(body);
        expect(response.status).toBe(200);
        const out = (await response.json()) as { fileName: string; yaml: string };
        expect(out.fileName).toBe("10000123.yaml");
        const doc = Bun.YAML.parse(out.yaml) as any;
        // Like upstream (yaml/00000000.yaml): numeric articles as strings.
        expect(doc.article).toBe("10000123");
        expect(doc["lock-data"]).toBe(false);
        expect(doc.data[0]).toMatchObject({ series: "Example series", episode: "Example episode", origin: "stock", image: "https://x/p.png" });
        // "true" and "Part: 2" stay strings.
        expect(doc.data[0]["track-desc"]).toEqual(["Example episode", "true", "Part: 2"]);
        expect(doc.data[0].ids).toEqual([{ "audio-id": 1700000123, hash: HASH, size: 40086699, tracks: 3, confidence: 0 }]);
    });

    test("no official match: custom entry, origin custom", async () => {
        await writeFile(join(dir, "tonies.custom.json"), JSON.stringify([{ model: "custom-1", series: "Grandma reads", episodes: "Part 1", tracks: [], pic: "/custom_img/x.png" }]));
        const doc = Bun.YAML.parse(((await (await yaml({ ...body, article: "custom-1" })).json()) as any).yaml) as any;
        expect(doc.article).toBe("custom-1");
        expect(doc.data[0]).toMatchObject({ series: "Grandma reads", episode: "Part 1", origin: "custom", image: null, "track-desc": [] });
    });

    test("invalid input 422, user 403", async () => {
        expect((await yaml({ ...body, hash: "abc" })).status).toBe(422);
        expect((await yaml({ ...body, article: "a/b" })).status).toBe(422);
        expect((await yaml({ ...body, tracks: 0 })).status).toBe(422);
        const anna = asAccount(app, (await createAccount(app, "anna")).cookie);
        expect((await yaml(body, anna)).status).toBe(403);
    });
});

describe("image dimensions", () => {
    test("PNG, GIF, JPEG, WebP; nonsense yields null", () => {
        expect(imageDimensions(png(300, 200), ".png")).toEqual({ width: 300, height: 200 });
        const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x2c, 0x01, 0xc8, 0x00]);
        expect(imageDimensions(gif, ".gif")).toEqual({ width: 300, height: 200 });
        // SOI, APP0 (length 4), SOF0 with height 200 / width 300.
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, 0, 0, 0]);
        expect(imageDimensions(jpeg, ".jpg")).toEqual({ width: 300, height: 200 });
        const webp = new Uint8Array(30);
        webp.set(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8X"));
        webp.set([0x2b, 0x01, 0x00, 0xc7, 0x00, 0x00], 24);
        expect(imageDimensions(webp, ".webp")).toEqual({ width: 300, height: 200 });
        expect(imageDimensions(new Uint8Array(4), ".jpg")).toBeNull();
    });
});
