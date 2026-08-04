/**
 * Der Lock ist die einzige Absicherung gegen zwei gleichzeitige read-modify-write
 * Zyklen auf derselben Datei (ADR 0001, Leitplanke 5). Entsprechend genau getestet.
 */

import { describe, expect, test } from "bun:test";
import { withLock, activeLockCount } from "../src/lib/locks.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("withLock", () => {
    test("serialisiert Zugriffe auf denselben Key", async () => {
        const events: string[] = [];

        const task = (name: string, delay: number) =>
            withLock("datei-a", async () => {
                events.push(`${name}:start`);
                await sleep(delay);
                events.push(`${name}:ende`);
            });

        await Promise.all([task("erst", 30), task("dann", 5)]);

        // Ohne Lock waere die Reihenfolge erst:start, dann:start, dann:ende, erst:ende.
        expect(events).toEqual(["erst:start", "erst:ende", "dann:start", "dann:ende"]);
    });

    test("laesst verschiedene Keys parallel laufen", async () => {
        const events: string[] = [];

        await Promise.all([
            withLock("datei-a", async () => {
                events.push("a:start");
                await sleep(20);
                events.push("a:ende");
            }),
            withLock("datei-b", async () => {
                events.push("b:start");
                await sleep(5);
                events.push("b:ende");
            }),
        ]);

        expect(events).toEqual(["a:start", "b:start", "b:ende", "a:ende"]);
    });

    test("gibt den Lock auch frei, wenn der Abschnitt wirft", async () => {
        await expect(
            withLock("datei-c", async () => {
                throw new Error("kaputt");
            })
        ).rejects.toThrow("kaputt");

        // Der naechste Zugriff darf nicht haengen bleiben.
        const result = await withLock("datei-c", async () => "geht wieder");
        expect(result).toBe("geht wieder");
    });

    test("raeumt die Lock-Tabelle auf, wenn niemand mehr wartet", async () => {
        const before = activeLockCount();
        await withLock("datei-d", async () => sleep(1));
        expect(activeLockCount()).toBe(before);
    });

    test("haelt die Reihenfolge auch bei vielen Wartenden", async () => {
        const order: number[] = [];
        await Promise.all(
            Array.from({ length: 25 }, (_, index) =>
                withLock("datei-e", async () => {
                    order.push(index);
                    await sleep(1);
                })
            )
        );
        expect(order).toEqual(Array.from({ length: 25 }, (_, index) => index));
    });
});
