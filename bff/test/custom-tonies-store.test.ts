/**
 * The ownership store is where guardrails 1, 3, 4 and 5 come together. So the
 * tests cover not just happy-path CRUD but above all what happens when the
 * reload trigger does not come through.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { customToniesStore, DuplicateModelError, UnknownModelError, CorruptFileError } from "../src/lib/custom-tonies-store.ts";
import { CoreError } from "../src/lib/core-client.ts";
import { customTonieSchema } from "../src/lib/custom-tonies-schema.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";

let dir: string;
let core: FakeCore;

const entry = (model: string, extra: Record<string, unknown> = {}) =>
    customTonieSchema.parse({ model, ...extra });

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
    test("creates, writes the file and triggers exactly one reload", async () => {
        const created = await customToniesStore.create(entry("CUSTOM-1", { title: "Test title" }));

        expect(created["model"]).toBe("CUSTOM-1");
        expect(await fileContent()).toEqual([created]);
        expect(core.reloadCount).toBe(1);
    });

    test("appends to existing entries instead of replacing them", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.create(entry("CUSTOM-2"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["CUSTOM-1", "CUSTOM-2"]);
    });

    test("rejects a duplicate model key without writing", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        const reloadsBefore = core.reloadCount;

        await expect(customToniesStore.create(entry("CUSTOM-1"))).rejects.toThrow(DuplicateModelError);
        expect(core.reloadCount).toBe(reloadsBefore);
        expect((await fileContent()) as unknown[]).toHaveLength(1);
    });

    test("leaves hand-maintained entries alone", async () => {
        await writeFile(
            customToniesStore.path(),
            JSON.stringify([{ model: "BY-HAND", title: "old", customField: "stays" }])
        );

        await customToniesStore.create(entry("CUSTOM-1"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content[0]?.["customField"]).toBe("stays");
        expect(content).toHaveLength(2);
    });
});

describe("updating and deleting", () => {
    test("changes individual fields and keeps the rest", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "old", series: "Series" }));
        const updated = await customToniesStore.update("CUSTOM-1", { title: "new" });

        expect(updated["title"]).toBe("new");
        expect(updated["series"]).toBe("Series");
    });

    test("keeps unknown fields when updating", async () => {
        await writeFile(customToniesStore.path(), JSON.stringify([{ model: "BY-HAND", customField: 42 }]));
        const updated = await customToniesStore.update("BY-HAND", { title: "now with a title" });

        expect(updated["customField"]).toBe(42);
        expect(updated["title"]).toBe("now with a title");
    });

    test("reports an unknown model when updating", async () => {
        await expect(customToniesStore.update("DOES-NOT-EXIST", { title: "x" })).rejects.toThrow(UnknownModelError);
    });

    test("deletes and triggers a reload", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.create(entry("CUSTOM-2"));
        const reloadsBefore = core.reloadCount;

        await customToniesStore.remove("CUSTOM-1");

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["CUSTOM-2"]);
        expect(core.reloadCount).toBe(reloadsBefore + 1);
    });

    test("reports an unknown model when deleting", async () => {
        await expect(customToniesStore.remove("DOES-NOT-EXIST")).rejects.toThrow(UnknownModelError);
    });
});

describe("reload trigger as part of write success (guardrail 4)", () => {
    test("rolls back a create when the reload fails", async () => {
        core.failReload = true;

        await expect(customToniesStore.create(entry("CUSTOM-1"))).rejects.toThrow(CoreError);

        // The file did not exist before, so it must not exist afterwards either.
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("rolls back an update when the reload fails", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "original" }));
        const before = await fileContent();

        core.failReload = true;
        await expect(customToniesStore.update("CUSTOM-1", { title: "botched" })).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(before);
    });

    test("rolls back a delete when the reload fails", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        const before = await fileContent();

        core.failReload = true;
        await expect(customToniesStore.remove("CUSTOM-1")).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(before);
    });

    test("reports an unreachable core as an error and rolls back", async () => {
        await customToniesStore.create(entry("CUSTOM-1", { title: "original" }));
        const before = await fileContent();

        core.stop();
        await expect(customToniesStore.update("CUSTOM-1", { title: "new" })).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(before);
    });

    test("leaves no backups behind after a successful write", async () => {
        await customToniesStore.create(entry("CUSTOM-1"));
        await customToniesStore.update("CUSTOM-1", { title: "x" });

        const backups = await readdir(join(dir, "bffdata", "backups")).catch(() => []);
        expect(backups).toEqual([]);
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
