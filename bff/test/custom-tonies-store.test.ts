/**
 * The store reads tonies.custom.json and hands every change to the core
 * (single writer, toniesCustomJsonUpsert/Delete). The tests cover CRUD, what
 * exactly is sent, what happens when the core refuses or fails, and the lock.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { customToniesStore, DuplicateModelError, UnknownModelError, CorruptFileError } from "../src/lib/custom-tonies-store.ts";
import { CoreError, CoreRejectedError } from "../src/lib/core-client.ts";
import { customTonieSchema } from "../src/lib/custom-tonies-schema.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";

let dir: string;
let core: FakeCore;

const entry = (model: string, extra: Record<string, unknown> = {}) =>
    customTonieSchema.parse({ model, series: "Series", ...extra });

const fileContent = async (): Promise<unknown> => JSON.parse(await readFile(customToniesStore.path(), "utf8"));

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-store-"));
    core = startFakeCore();
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORE_URL = core.url;
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("reading", () => {
    test("a missing file is an empty list", async () => {
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("an empty file is an empty list", async () => {
        await writeFile(customToniesStore.path(), "");
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("'[]' is an empty list, which is how the core creates the file", async () => {
        await writeFile(customToniesStore.path(), "[]");
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("broken JSON is reported, not overwritten", async () => {
        await writeFile(customToniesStore.path(), "[{broken");
        await expect(customToniesStore.list()).rejects.toThrow(CorruptFileError);
        // Reason: the content must stay untouched; maybe someone maintains it
        // by hand and just has a typo in it.
        expect(await readFile(customToniesStore.path(), "utf8")).toBe("[{broken");
    });

    test("a JSON object instead of an array is reported", async () => {
        await writeFile(customToniesStore.path(), '{"model":"X"}');
        await expect(customToniesStore.list()).rejects.toThrow(CorruptFileError);
    });
});

describe("creating", () => {
    test("creates through exactly one core upsert and never writes or reloads itself", async () => {
        const created = await customToniesStore.create(entry("CUSTOM-1", { title: "Test title" }));

        expect(created["model"]).toBe("CUSTOM-1");
        expect(await fileContent()).toEqual([created]);
        expect(core.customJsonWrites).toBe(1);
        expect(core.customJsonRequests).toEqual([{ path: "/api/toniesCustomJsonUpsert", body: [created] }]);
        // Reason: the core reloads its catalog itself after the upsert.
        expect(core.reloadTriggers).toBe(0);
    });

    test("appends to existing entries instead of replacing them", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.create(entry("CUSTOM-2"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["CUSTOM-1", "CUSTOM-2"]);
    });

    test("rejects a duplicate model key without writing", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        const writesBefore = core.customJsonWrites;

        await expect(customToniesStore.create(entry("CUSTOM-1"))).rejects.toThrow(DuplicateModelError);
        expect(core.customJsonWrites).toBe(writesBefore);
        expect((await fileContent()) as unknown[]).toHaveLength(1);
    });

    test("a model differing only in case is a duplicate too (the core upserts case-insensitively)", async () => {
        await customToniesStore.create(entry("custom-1"));
        await expect(customToniesStore.create(entry("CUSTOM-1"))).rejects.toThrow(DuplicateModelError);
        expect(((await fileContent()) as unknown[]).length).toBe(1);
    });

    test("leaves hand-maintained entries alone and does not send them", async () => {
        await writeFile(
            customToniesStore.path(),
            JSON.stringify([{ model: "BY-HAND", series: "Hand", title: "old", customField: "stays" }])
        );

        await customToniesStore.create(entry("CUSTOM-1"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content[0]?.["customField"]).toBe("stays");
        expect(content).toHaveLength(2);
        const sent = core.customJsonRequests[0]?.body as Record<string, unknown>[];
        expect(sent.map((e) => e["model"])).toEqual(["CUSTOM-1"]);
    });

    test("an invalid hand-maintained entry makes the core refuse - reported, file untouched", async () => {
        // Reason: the core validates the whole file on every write; an entry
        // without series blocks all writes until someone fixes it.
        const raw = JSON.stringify([{ model: "BY-HAND", title: "no series" }]);
        await writeFile(customToniesStore.path(), raw);

        const error = await customToniesStore.create(entry("CUSTOM-1")).catch((err: unknown) => err);
        expect(error).toBeInstanceOf(CoreRejectedError);
        expect((error as Error).message).toContain("'series' is required");
        expect(await readFile(customToniesStore.path(), "utf8")).toBe(raw);
    });

    test("a pair already used by another entry is refused by the core", async () => {
        const hash = "0123456789abcdef0123456789abcdef01234567";
        await customToniesStore.create(entry("A", { audio_id: ["1"], hash: [hash] }));
        await expect(customToniesStore.create(entry("B", { audio_id: ["1"], hash: [hash] }))).rejects.toThrow(
            CoreRejectedError
        );
    });
});

describe("updating and deleting", () => {
    test("changes individual fields and keeps the rest", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "old", series: "Series" }));
        const updated = await customToniesStore.update("CUSTOM-1", { title: "new" });

        expect(updated["title"]).toBe("new");
        expect(updated["series"]).toBe("Series");
    });

    test("keeps unknown fields when updating - in the answer and in the file the core wrote", async () => {
        await writeFile(customToniesStore.path(), JSON.stringify([{ model: "BY-HAND", series: "Hand", customField: 42 }]));
        const updated = await customToniesStore.update("BY-HAND", { title: "now with a title" });

        expect(updated["customField"]).toBe(42);
        expect(updated["title"]).toBe("now with a title");
        const [stored] = (await fileContent()) as Record<string, unknown>[];
        expect(stored?.["customField"]).toBe(42);
        expect(stored?.["title"]).toBe("now with a title");
    });

    test("a patch that leaves audio_id and hash with different lengths is refused before sending", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        const sentBefore = core.customJsonRequests.length;
        await expect(customToniesStore.update("CUSTOM-1", { audio_id: ["1"] })).rejects.toThrow(CoreRejectedError);
        expect(core.customJsonRequests.length).toBe(sentBefore);
    });

    test("reports an unknown model when updating", async () => {
        await expect(customToniesStore.update("DOES-NOT-EXIST", { title: "x" })).rejects.toThrow(UnknownModelError);
    });

    test("deletes through the core's delete endpoint", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.create(entry("CUSTOM-2"));
        const writesBefore = core.customJsonWrites;

        await customToniesStore.remove("CUSTOM-1");

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["CUSTOM-2"]);
        expect(core.customJsonWrites).toBe(writesBefore + 1);
        expect(core.customJsonRequests.at(-1)).toEqual({ path: "/api/toniesCustomJsonDelete", body: { models: ["CUSTOM-1"] } });
    });

    test("reports an unknown model when deleting", async () => {
        await expect(customToniesStore.remove("DOES-NOT-EXIST")).rejects.toThrow(UnknownModelError);
    });
});

describe("core as the single writer", () => {
    test("a failing core write leaves the file as it was", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "original" }));
        const before = await fileContent();

        core.failCustomJsonWrites = true;
        await expect(customToniesStore.update("CUSTOM-1", { title: "botched" })).rejects.toThrow(CoreError);
        await expect(customToniesStore.remove("CUSTOM-1")).rejects.toThrow(CoreError);
        await expect(customToniesStore.create(entry("CUSTOM-2"))).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(before);
    });

    test("an unreachable core is an error and nothing changes", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "original" }));
        const before = await fileContent();

        core.stop();
        await expect(customToniesStore.update("CUSTOM-1", { title: "new" })).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(before);
    });

    test("the BFF writes no backups of its own (the core keeps timestamped ones)", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.update("CUSTOM-1", { title: "x" });

        const backups = await readdir(join(dir, "bffdata", "backups")).catch(() => []);
        expect(backups).toEqual([]);
    });

    test("a batch is one upsert; unchanged entries are not sent", async () => {
        await customToniesStore.create(entry("KEEP"));
        const result = await customToniesStore.createMany([entry("NEW-1"), entry("NEW-2")]);

        expect(result).toEqual({ created: 2, updated: 0 });
        const last = core.customJsonRequests.at(-1);
        expect(last?.path).toBe("/api/toniesCustomJsonUpsert");
        expect((last?.body as Record<string, unknown>[]).map((e) => e["model"])).toEqual(["NEW-1", "NEW-2"]);
    });

    test("a batch larger than the core accepts (1 MiB) is refused before sending", async () => {
        const big = Array.from({ length: 300 }, (_, i) => entry(`BIG-${i}`, { tracks: Array(255).fill("x".repeat(20)) }));
        await expect(customToniesStore.createMany(big)).rejects.toThrow(CoreRejectedError);
        expect(core.customJsonRequests).toEqual([]);
    });

    test("a broken file is reported; the core refuses to write over it as well", async () => {
        await writeFile(customToniesStore.path(), "[{broken");
        await expect(customToniesStore.create(entry("CUSTOM-1"))).rejects.toThrow(CorruptFileError);
        expect(await readFile(customToniesStore.path(), "utf8")).toBe("[{broken");
    });
});

describe("concurrency (guardrail 5)", () => {
    test("parallel create requests lose no entry", async () => {
        const models = Array.from({ length: 12 }, (_, i) => `PARALLEL-${i}`);

        await Promise.all(models.map((model) => customToniesStore.create(entry(model))));

        const content = (await fileContent()) as Record<string, unknown>[];
        // Reason: without the lock every request would read the same initial state
        // and the file would end up with only one entry (lost update).
        expect(content).toHaveLength(12);
        expect(new Set(content.map((e) => e["model"])).size).toBe(12);
    });

    test("parallel create and delete lead to a consistent final state", async () => {
        await customToniesStore.create(entry("KEEP"));

        await Promise.all([
            customToniesStore.create(entry("NEW-1")),
            customToniesStore.create(entry("NEW-2")),
            customToniesStore.remove("KEEP"),
        ]);

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"]).sort()).toEqual(["NEW-1", "NEW-2"]);
    });

    test("the file is valid JSON at all times", async () => {
        const writes = Array.from({ length: 15 }, (_, i) => customToniesStore.create(entry(`RACE-${i}`)));

        // Keep reading while writes happen, just like the core does.
        const reads = Array.from({ length: 40 }, async () => {
            await Bun.sleep(1);
            return customToniesStore.list();
        });

        const results = await Promise.all([...writes, ...reads]);
        expect(results.every((result) => result !== undefined)).toBe(true);
    });
});
