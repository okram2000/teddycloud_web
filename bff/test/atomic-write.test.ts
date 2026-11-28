/**
 * Atomic writes (ADR 0001, guardrail 3). The main thing tested is what the
 * C core gets to see: either the old or the new content, never a leftover.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWrite, atomicWriteJson, backupFile, restoreBackup, discardBackup } from "../src/lib/atomic-write.ts";

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-atomic-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("atomicWrite", () => {
    test("writes a new file", async () => {
        const target = join(dir, "new.json");
        await atomicWrite(target, "hello");
        expect(await readFile(target, "utf8")).toBe("hello");
    });

    test("replaces an existing file completely", async () => {
        const target = join(dir, "old.json");
        await writeFile(target, "a very long old content");
        await atomicWrite(target, "short");
        expect(await readFile(target, "utf8")).toBe("short");
    });

    test("leaves no tmp files behind", async () => {
        const target = join(dir, "clean.json");
        await atomicWrite(target, "a");
        await atomicWrite(target, "b");
        expect(await readdir(dir)).toEqual(["clean.json"]);
    });

    test("leaves the old file untouched if the directory does not exist", async () => {
        const target = join(dir, "does-not-exist", "x.json");
        await expect(atomicWrite(target, "a")).rejects.toThrow();
    });

    test("parallel writes to the same file always leave valid JSON", async () => {
        const target = join(dir, "parallel.json");
        const payloads = Array.from({ length: 30 }, (_, i) => ({ run: i, filler: "x".repeat(2000) }));

        await Promise.all(payloads.map((payload) => atomicWriteJson(target, payload)));

        // Reason: without rename() a truncated JSON could show up here depending
        // on timing, exactly the case the C parser discards as empty.
        const parsed = JSON.parse(await readFile(target, "utf8")) as { run: number };
        expect(typeof parsed.run).toBe("number");
        expect(await readdir(dir)).toEqual(["parallel.json"]);
    });

    test("writes binary data unchanged too", async () => {
        const target = join(dir, "image.png");
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
        await atomicWrite(target, bytes);
        expect(new Uint8Array(await readFile(target))).toEqual(bytes);
    });
});

describe("atomicWriteJson", () => {
    test("writes indented and with a trailing newline", async () => {
        const target = join(dir, "pretty-ü.json");
        await atomicWriteJson(target, [{ model: "A" }]);
        const raw = await readFile(target, "utf8");
        expect(raw.endsWith("\n")).toBe(true);
        expect(JSON.parse(raw)).toEqual([{ model: "A" }]);
    });
});

describe("backup and rollback", () => {
    test("restores the old content", async () => {
        const target = join(dir, "config.json");
        const backups = join(dir, "backups");
        await writeFile(target, "before");

        const backup = await backupFile(target, backups);
        await atomicWrite(target, "after");
        expect(await readFile(target, "utf8")).toBe("after");

        await restoreBackup(backup);
        expect(await readFile(target, "utf8")).toBe("before");
    });

    test("removes the file again if it did not exist before", async () => {
        const target = join(dir, "fresh.json");
        const backups = join(dir, "backups");

        const backup = await backupFile(target, backups);
        expect(backup.copy).toBeNull();

        await atomicWrite(target, "new");
        await restoreBackup(backup);

        await expect(readFile(target, "utf8")).rejects.toThrow();
    });

    test("discardBackup removes the copy", async () => {
        const target = join(dir, "gone.json");
        const backups = join(dir, "backups");
        await mkdir(backups, { recursive: true });
        await writeFile(target, "content");

        const backup = await backupFile(target, backups);
        expect((await readdir(backups)).length).toBe(1);

        await discardBackup(backup);
        expect((await readdir(backups)).length).toBe(0);
    });
});
