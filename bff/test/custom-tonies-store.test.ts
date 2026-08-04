/**
 * Der Ownership-Store ist die Stelle, an der die Leitplanken 1, 3, 4 und 5
 * zusammenkommen. Getestet wird deshalb nicht nur das Happy-Path-CRUD, sondern
 * vor allem: was passiert, wenn der Reload-Trigger nicht kommt.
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

describe("Lesen", () => {
    test("eine fehlende Datei ist eine leere Liste", async () => {
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("eine leere Datei ist eine leere Liste", async () => {
        await writeFile(customToniesStore.path(), "");
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("'[]' ist eine leere Liste - so legt der Core die Datei an", async () => {
        await writeFile(customToniesStore.path(), "[]");
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("kaputtes JSON wird gemeldet, nicht ueberschrieben", async () => {
        await writeFile(customToniesStore.path(), "[{kaputt");
        await expect(customToniesStore.list()).rejects.toThrow(CorruptFileError);
        // Reason: der Inhalt muss unangetastet bleiben - vielleicht hat ihn
        // jemand von Hand gepflegt und nur einen Tippfehler drin.
        expect(await readFile(customToniesStore.path(), "utf8")).toBe("[{kaputt");
    });

    test("ein JSON-Objekt statt eines Arrays wird gemeldet", async () => {
        await writeFile(customToniesStore.path(), '{"model":"X"}');
        await expect(customToniesStore.list()).rejects.toThrow(CorruptFileError);
    });
});

describe("Anlegen", () => {
    test("legt an, schreibt die Datei und triggert genau einen Reload", async () => {
        const created = await customToniesStore.create(entry("EIGEN-1", { title: "Testtitel" }));

        expect(created["model"]).toBe("EIGEN-1");
        expect(await fileContent()).toEqual([created]);
        expect(core.reloadCount).toBe(1);
    });

    test("haengt an bestehende Eintraege an, statt sie zu ersetzen", async () => {
        await customToniesStore.create(entry("EIGEN-1"));
        await customToniesStore.create(entry("EIGEN-2"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["EIGEN-1", "EIGEN-2"]);
    });

    test("weist einen doppelten Modellschluessel ab, ohne zu schreiben", async () => {
        await customToniesStore.create(entry("EIGEN-1"));
        const reloadsVorher = core.reloadCount;

        await expect(customToniesStore.create(entry("EIGEN-1"))).rejects.toThrow(DuplicateModelError);
        expect(core.reloadCount).toBe(reloadsVorher);
        expect((await fileContent()) as unknown[]).toHaveLength(1);
    });

    test("laesst von Hand gepflegte Eintraege in Ruhe", async () => {
        await writeFile(
            customToniesStore.path(),
            JSON.stringify([{ model: "VON-HAND", title: "alt", eigenesFeld: "bleibt" }])
        );

        await customToniesStore.create(entry("EIGEN-1"));

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content[0]?.["eigenesFeld"]).toBe("bleibt");
        expect(content).toHaveLength(2);
    });
});

describe("Aendern und Loeschen", () => {
    test("aendert einzelne Felder und laesst den Rest stehen", async () => {
        await customToniesStore.create(entry("EIGEN-1", { title: "alt", series: "Serie" }));
        const updated = await customToniesStore.update("EIGEN-1", { title: "neu" });

        expect(updated["title"]).toBe("neu");
        expect(updated["series"]).toBe("Serie");
    });

    test("behaelt unbekannte Felder beim Aendern", async () => {
        await writeFile(customToniesStore.path(), JSON.stringify([{ model: "VON-HAND", eigenesFeld: 42 }]));
        const updated = await customToniesStore.update("VON-HAND", { title: "jetzt mit Titel" });

        expect(updated["eigenesFeld"]).toBe(42);
        expect(updated["title"]).toBe("jetzt mit Titel");
    });

    test("meldet ein unbekanntes Modell beim Aendern", async () => {
        await expect(customToniesStore.update("GIBTSNICHT", { title: "x" })).rejects.toThrow(UnknownModelError);
    });

    test("loescht und triggert einen Reload", async () => {
        await customToniesStore.create(entry("EIGEN-1"));
        await customToniesStore.create(entry("EIGEN-2"));
        const reloadsVorher = core.reloadCount;

        await customToniesStore.remove("EIGEN-1");

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"])).toEqual(["EIGEN-2"]);
        expect(core.reloadCount).toBe(reloadsVorher + 1);
    });

    test("meldet ein unbekanntes Modell beim Loeschen", async () => {
        await expect(customToniesStore.remove("GIBTSNICHT")).rejects.toThrow(UnknownModelError);
    });
});

describe("Reload-Trigger als Teil des Write-Erfolgs (Leitplanke 4)", () => {
    test("nimmt das Anlegen zurueck, wenn der Reload scheitert", async () => {
        core.failReload = true;

        await expect(customToniesStore.create(entry("EIGEN-1"))).rejects.toThrow(CoreError);

        // Die Datei gab es vorher nicht - sie darf danach auch nicht existieren.
        expect(await customToniesStore.list()).toEqual([]);
    });

    test("nimmt eine Aenderung zurueck, wenn der Reload scheitert", async () => {
        await customToniesStore.create(entry("EIGEN-1", { title: "original" }));
        const vorher = await fileContent();

        core.failReload = true;
        await expect(customToniesStore.update("EIGEN-1", { title: "verpfuscht" })).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(vorher);
    });

    test("nimmt ein Loeschen zurueck, wenn der Reload scheitert", async () => {
        await customToniesStore.create(entry("EIGEN-1"));
        const vorher = await fileContent();

        core.failReload = true;
        await expect(customToniesStore.remove("EIGEN-1")).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(vorher);
    });

    test("meldet einen nicht erreichbaren Core als Fehler und rollt zurueck", async () => {
        await customToniesStore.create(entry("EIGEN-1", { title: "original" }));
        const vorher = await fileContent();

        core.stop();
        await expect(customToniesStore.update("EIGEN-1", { title: "neu" })).rejects.toThrow(CoreError);

        expect(await fileContent()).toEqual(vorher);
    });

    test("laesst nach erfolgreichem Write keine Backups liegen", async () => {
        await customToniesStore.create(entry("EIGEN-1"));
        await customToniesStore.update("EIGEN-1", { title: "x" });

        const backups = await readdir(join(dir, "bffdata", "backups")).catch(() => []);
        expect(backups).toEqual([]);
    });
});

describe("Nebenlaeufigkeit (Leitplanke 5)", () => {
    test("parallele Anlage-Requests verlieren keinen Eintrag", async () => {
        const models = Array.from({ length: 12 }, (_, i) => `PARALLEL-${i}`);

        await Promise.all(models.map((model) => customToniesStore.create(entry(model))));

        const content = (await fileContent()) as Record<string, unknown>[];
        // Reason: ohne Lock wuerde jeder Request denselben Ausgangsstand lesen
        // und die Datei am Ende nur einen Eintrag enthalten (lost update).
        expect(content).toHaveLength(12);
        expect(new Set(content.map((e) => e["model"])).size).toBe(12);
    });

    test("paralleles Anlegen und Loeschen fuehrt zu einem konsistenten Endstand", async () => {
        await customToniesStore.create(entry("BLEIBT"));

        await Promise.all([
            customToniesStore.create(entry("NEU-1")),
            customToniesStore.create(entry("NEU-2")),
            customToniesStore.remove("BLEIBT"),
        ]);

        const content = (await fileContent()) as Record<string, unknown>[];
        expect(content.map((e) => e["model"]).sort()).toEqual(["NEU-1", "NEU-2"]);
    });

    test("die Datei ist zu jedem Zeitpunkt gueltiges JSON", async () => {
        const writes = Array.from({ length: 15 }, (_, i) => customToniesStore.create(entry(`RACE-${i}`)));

        // Waehrend geschrieben wird, immer wieder lesen - so wie es der Core tut.
        const reads = Array.from({ length: 40 }, async () => {
            await Bun.sleep(1);
            return customToniesStore.list();
        });

        const results = await Promise.all([...writes, ...reads]);
        expect(results.every((result) => result !== undefined)).toBe(true);
    });
});
