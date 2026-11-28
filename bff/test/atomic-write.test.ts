/**
 * Atomare Writes (ADR 0001, Leitplanke 3). Getestet wird vor allem, was der
 * C-Core zu sehen bekommt: entweder der alte oder der neue Inhalt, nie ein Rest.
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
    test("schreibt eine neue Datei", async () => {
        const target = join(dir, "neu.json");
        await atomicWrite(target, "hallo");
        expect(await readFile(target, "utf8")).toBe("hallo");
    });

    test("ersetzt eine bestehende Datei vollstaendig", async () => {
        const target = join(dir, "alt.json");
        await writeFile(target, "ein sehr langer alter Inhalt");
        await atomicWrite(target, "kurz");
        expect(await readFile(target, "utf8")).toBe("kurz");
    });

    test("hinterlaesst keine tmp-Dateien", async () => {
        const target = join(dir, "sauber.json");
        await atomicWrite(target, "a");
        await atomicWrite(target, "b");
        expect(await readdir(dir)).toEqual(["sauber.json"]);
    });

    test("laesst die alte Datei unberuehrt, wenn das Verzeichnis nicht existiert", async () => {
        const target = join(dir, "gibtsnicht", "x.json");
        await expect(atomicWrite(target, "a")).rejects.toThrow();
    });

    test("parallele Writes auf dieselbe Datei hinterlassen immer gueltiges JSON", async () => {
        const target = join(dir, "parallel.json");
        const payloads = Array.from({ length: 30 }, (_, i) => ({ lauf: i, fuellung: "x".repeat(2000) }));

        await Promise.all(payloads.map((payload) => atomicWriteJson(target, payload)));

        // Reason: ohne rename() waere hier je nach Timing ein abgeschnittenes
        // JSON zu sehen - genau der Fall, den der C-Parser als leer verwirft.
        const parsed = JSON.parse(await readFile(target, "utf8")) as { lauf: number };
        expect(typeof parsed.lauf).toBe("number");
        expect(await readdir(dir)).toEqual(["parallel.json"]);
    });

    test("schreibt auch Binaerdaten unveraendert", async () => {
        const target = join(dir, "bild.png");
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
        await atomicWrite(target, bytes);
        expect(new Uint8Array(await readFile(target))).toEqual(bytes);
    });
});

describe("atomicWriteJson", () => {
    test("schreibt eingerueckt und mit Zeilenumbruch am Ende", async () => {
        const target = join(dir, "hübsch.json");
        await atomicWriteJson(target, [{ model: "A" }]);
        const raw = await readFile(target, "utf8");
        expect(raw.endsWith("\n")).toBe(true);
        expect(JSON.parse(raw)).toEqual([{ model: "A" }]);
    });
});

describe("Backup und Rollback", () => {
    test("stellt den alten Inhalt wieder her", async () => {
        const target = join(dir, "config.json");
        const backups = join(dir, "backups");
        await writeFile(target, "vorher");

        const backup = await backupFile(target, backups);
        await atomicWrite(target, "nachher");
        expect(await readFile(target, "utf8")).toBe("nachher");

        await restoreBackup(backup);
        expect(await readFile(target, "utf8")).toBe("vorher");
    });

    test("entfernt die Datei wieder, wenn es sie vorher nicht gab", async () => {
        const target = join(dir, "frisch.json");
        const backups = join(dir, "backups");

        const backup = await backupFile(target, backups);
        expect(backup.copy).toBeNull();

        await atomicWrite(target, "neu");
        await restoreBackup(backup);

        await expect(readFile(target, "utf8")).rejects.toThrow();
    });

    test("discardBackup raeumt die Kopie weg", async () => {
        const target = join(dir, "weg.json");
        const backups = join(dir, "backups");
        await mkdir(backups, { recursive: true });
        await writeFile(target, "inhalt");

        const backup = await backupFile(target, backups);
        expect((await readdir(backups)).length).toBe(1);

        await discardBackup(backup);
        expect((await readdir(backups)).length).toBe(0);
    });
});
